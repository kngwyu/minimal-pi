import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface UvEnvLayout {
	root: string;
	venv: string;
	venvPython: string;
	scripts: string;
	libs: string;
	artifacts: string;
	contents: string;
}

export interface UvDetection {
	available: boolean;
	version?: string;
	error?: string;
}

export interface CommandResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

export interface VenvResult {
	ok: boolean;
	error?: string;
}

export interface SyncResult {
	installed: string[];
	errors: string[];
}

export interface GitResult {
	ok: boolean;
	created: boolean;
	error?: string;
}

export const GITIGNORE_ENTRIES = [".venv/", "__pycache__/", "*.pyc", "artifacts/"];

export const CONTENTS_HEADER = [
	"# Contents",
	"",
	"Short descriptions of the scripts and libraries in this environment.",
	"",
].join("\n");

const UV_VERSION_TIMEOUT_MS = 5000;
const UV_VENV_TIMEOUT_MS = 300_000;
const UV_PIP_TIMEOUT_MS = 600_000;
const GIT_TIMEOUT_MS = 30_000;

/** `~/.pi/pi-minimal-uv-env-dir`, derived from the agent directory's parent. */
export function defaultEnvDir(): string {
	return join(dirname(getAgentDir()), "pi-minimal-uv-env-dir");
}

export function envLayout(root: string): UvEnvLayout {
	const venv = join(root, ".venv");
	const venvPython =
		process.platform === "win32"
			? join(venv, "Scripts", "python.exe")
			: join(venv, "bin", "python");

	return {
		root,
		venv,
		venvPython,
		scripts: join(root, "scripts"),
		libs: join(root, "libs"),
		artifacts: join(root, "artifacts"),
		contents: join(root, "CONTENTS.md"),
	};
}

function run(
	command: string,
	args: string[],
	options: { timeoutMs: number },
): Promise<CommandResult> {
	return new Promise((done) => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;

		const finish = (code: number | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			done({
				code,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
			});
		};

		const timer = setTimeout(() => child.kill(), options.timeoutMs);

		child.stdout.on("data", (data: Buffer) => stdout.push(data));
		child.stderr.on("data", (data: Buffer) => stderr.push(data));
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			done({ code: null, stdout: "", stderr: error.message });
		});
		child.on("close", (code) => finish(code));
	});
}

function describeExit(result: CommandResult, fallback: string): string {
	const detail = (result.stderr || result.stdout).trim();
	if (detail) return detail;
	return result.code === null ? fallback : `${fallback} (exit code ${result.code})`;
}

export async function detectUv(): Promise<UvDetection> {
	const result = await run("uv", ["--version"], { timeoutMs: UV_VERSION_TIMEOUT_MS });
	if (result.code === 0) {
		const line = result.stdout.split("\n")[0]?.trim();
		return { available: true, version: line || undefined };
	}

	return {
		available: false,
		error: describeExit(result, "uv --version failed"),
	};
}

/** Create the scaffold: directories, `.gitignore`, and the contents index. */
export function ensureLayout(layout: UvEnvLayout): void {
	mkdirSync(layout.scripts, { recursive: true });
	mkdirSync(layout.libs, { recursive: true });
	mkdirSync(layout.artifacts, { recursive: true });
	ensureGitignore(layout);
	ensureContentsFile(layout);
}

/** Add missing ignore entries without rewriting lines the user added. */
function ensureGitignore(layout: UvEnvLayout): void {
	const path = join(layout.root, ".gitignore");
	let existing = "";

	try {
		existing = readFileSync(path, "utf8");
	} catch {
		// A new environment has no file yet; the required entries are written below.
	}

	const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
	const missing = GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
	if (missing.length === 0) return;

	const separator = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
	writeFileSync(path, `${existing}${separator}${missing.join("\n")}\n`, { encoding: "utf8" });
}

/** Seed the index the model is expected to keep up to date. */
export function ensureContentsFile(layout: UvEnvLayout): void {
	if (existsSync(layout.contents)) return;
	writeFileSync(layout.contents, CONTENTS_HEADER, { encoding: "utf8" });
}

/** Initialize a git repository at the root when one does not exist yet. */
export async function ensureGitRepo(layout: UvEnvLayout): Promise<GitResult> {
	if (existsSync(join(layout.root, ".git"))) return { ok: true, created: false };

	const result = await run("git", ["init", "-b", "main", layout.root], {
		timeoutMs: GIT_TIMEOUT_MS,
	});
	if (result.code === 0) return { ok: true, created: true };
	return { ok: false, created: false, error: describeExit(result, "git init failed") };
}

export function venvReady(layout: UvEnvLayout): boolean {
	return existsSync(layout.venvPython);
}

export type EnvState = "ready" | "existing" | "missing";

/**
 * `ready` has a virtual environment, `existing` has the directory but no
 * interpreter (for example a fresh clone, since `.venv/` is gitignored), and
 * `missing` has no directory at all.
 */
export function envState(layout: UvEnvLayout): EnvState {
	if (venvReady(layout)) return "ready";
	return existsSync(layout.root) ? "existing" : "missing";
}

/** True when the directory carries any sign of being an environment root. */
export function looksLikeEnvDir(layout: UvEnvLayout): boolean {
	return [
		layout.contents,
		layout.scripts,
		layout.libs,
		join(layout.root, ".git"),
		join(layout.root, ".gitignore"),
	].some((path) => existsSync(path));
}

export async function createVenv(layout: UvEnvLayout): Promise<VenvResult> {
	if (venvReady(layout)) return { ok: true };

	const result = await run("uv", ["venv", layout.venv], { timeoutMs: UV_VENV_TIMEOUT_MS });
	if (result.code === 0) return { ok: true };
	return { ok: false, error: describeExit(result, "uv venv failed") };
}

/** Directories under `libs/` that carry a `pyproject.toml`, sorted by name. */
export function libraryDirs(layout: UvEnvLayout): string[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(layout.libs, { withFileTypes: true });
	} catch {
		return [];
	}

	return entries
		.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
		.map((entry) => join(layout.libs, entry.name))
		.filter((dir) => existsSync(join(dir, "pyproject.toml")))
		.sort();
}

/** Install every library under `libs/` into the environment in editable mode. */
export async function syncLibraries(layout: UvEnvLayout): Promise<SyncResult> {
	const installed: string[] = [];
	const errors: string[] = [];

	if (!venvReady(layout)) {
		return { installed, errors: ["The virtual environment is missing. Run /uv-env first."] };
	}

	for (const libDir of libraryDirs(layout)) {
		const result = await run(
			"uv",
			["pip", "install", "--python", layout.venvPython, "-e", libDir],
			{ timeoutMs: UV_PIP_TIMEOUT_MS },
		);

		if (result.code === 0) {
			installed.push(basename(libDir));
		} else {
			errors.push(`${libDir}: ${describeExit(result, "uv pip install failed")}`);
		}
	}

	return { installed, errors };
}

export function scriptNames(layout: UvEnvLayout): string[] {
	return listNames(layout.scripts);
}

export function listNames(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => !entry.name.startsWith("."))
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

/** The `<uv_env>` section injected while the environment is ready. */
export function uvEnvPromptText(layout: UvEnvLayout): string {
	return [
		`Python work uses the uv environment at ${layout.root}.`,
		`Reuse existing scripts before writing new ones. Scripts go in ${layout.scripts}/, importable packages in ${layout.libs}/<name>/, and generated files in ${layout.artifacts}/ (gitignored).`,
		`Run them with ${layout.venvPython}; install dependencies with \`uv pip install --python ${layout.venvPython} <pkg>\` and local packages with \`uv pip install --python ${layout.venvPython} -e ${layout.libs}/<name>\`.`,
		"You may install dependencies there.",
		`Keep ${layout.contents} to one line per script or package, and git commit every change under ${layout.root} with a short message.`,
	].join(" ");
}
