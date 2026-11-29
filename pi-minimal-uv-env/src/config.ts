import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface UvEnvConfig {
	/** Root directory of the shared environment. Undefined means the default. */
	dir?: string;
}

export interface ConfigReadResult {
	config: UvEnvConfig;
	error?: string;
}

export const CONFIG_PATH = join(getAgentDir(), "pi-minimal-uv-env.json");

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

export function readUvEnvConfig(): ConfigReadResult {
	let text: string;

	try {
		text = readFileSync(CONFIG_PATH, "utf8");
	} catch (error) {
		if (isNodeError(error) && error.code === "ENOENT") {
			return { config: {} };
		}
		return { config: {}, error: error instanceof Error ? error.message : String(error) };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { config: {}, error: error instanceof Error ? error.message : String(error) };
	}

	if (!isRecord(parsed)) {
		return { config: {}, error: "Expected a JSON object." };
	}

	const dir = parsed.dir;
	if (dir === undefined) return { config: {} };
	if (typeof dir !== "string" || !dir.trim()) {
		return { config: {}, error: "Expected dir to be a non-empty string." };
	}

	return { config: { dir: normalizeEnvDir(dir) } };
}

export function writeUvEnvConfig(config: UvEnvConfig): void {
	const payload: Record<string, unknown> = {};
	if (config.dir) payload.dir = config.dir;

	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
}

/** Expand a leading `~` and resolve the rest to an absolute path. */
export function normalizeEnvDir(input: string): string {
	const trimmed = input.trim();
	if (trimmed === "~") return homedir();
	if (trimmed.startsWith("~/")) return resolve(join(homedir(), trimmed.slice(2)));
	return resolve(trimmed);
}
