import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { expandHome } from "./agent.ts";

export const SSH_CONFIG_PATH = join(homedir(), ".ssh", "config");

const CONTROL_PATH_PATTERN = "~/.ssh/cm/%C";
const CONTROL_PERSIST_SECONDS = 120;
const CONTROL_DIR_NAME = "cm";
const GLOB_FLAGS = /[*?]/;
const MAX_INCLUDE_DEPTH = 8;
const CONFIG_DUMP_TIMEOUT_MS = 10000;

export interface SshConfigInfo {
	/** Host names declared by a literal `Host` entry, in file order. */
	hosts: string[];
	error?: string;
}

export interface SshHostSettings {
	hostName?: string;
	user?: string;
	port?: string;
	/** True when `ssh -G` reports both a control master and a usable control path. */
	controlMaster: boolean;
	controlPath?: string;
	/** Effective ConnectTimeout in seconds; undefined when the host has none. */
	connectTimeout?: number;
	/** Identity files OpenSSH would try, in order, with `~` expanded. */
	identityFiles: string[];
	/** Settings that make a host unsafe for non-interactive use. */
	forwardX11: boolean;
	localForwards: string[];
	requestTty?: string;
	remoteCommand?: string;
	sessionType?: string;
	proxyCommand?: string;
	proxyJump?: string;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function readOptional(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function splitArgs(value: string): string[] {
	const args: string[] = [];
	let current = "";
	let quoted = false;

	for (const char of value) {
		if (char === '"') {
			quoted = !quoted;
			continue;
		}
		if (!quoted && /\s/.test(char)) {
			if (current) {
				args.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}

	if (current) args.push(current);
	return args;
}

function globToRegExp(pattern: string): RegExp {
	const escaped = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, "[^/]*")
		.replace(/\?/g, "[^/]");
	return new RegExp(`^${escaped}$`);
}

function expandGlob(pattern: string): string[] {
	const segments = pattern.split("/").filter((segment) => segment !== "");
	let current = ["/"];

	for (const segment of segments) {
		const next: string[] = [];
		if (GLOB_FLAGS.test(segment)) {
			const matcher = globToRegExp(segment);
			for (const base of current) {
				let entries: string[];
				try {
					entries = readdirSync(base);
				} catch {
					continue;
				}
				for (const entry of entries) {
					if (!matcher.test(entry)) continue;
					const candidate = base === "/" ? `/${entry}` : `${base}/${entry}`;
					if (existsSync(candidate)) next.push(candidate);
				}
			}
		} else {
			for (const base of current) {
				const candidate = base === "/" ? `/${segment}` : `${base}/${segment}`;
				if (existsSync(candidate)) next.push(candidate);
			}
		}
		current = next;
	}

	return current;
}

function expandInclude(pattern: string): string[] {
	let absolute: string;

	if (pattern === "~") {
		absolute = homedir();
	} else if (pattern.startsWith("~/")) {
		absolute = join(homedir(), pattern.slice(2));
	} else if (isAbsolute(pattern)) {
		absolute = pattern;
	} else {
		absolute = resolve(join(homedir(), ".ssh"), pattern);
	}

	return expandGlob(absolute);
}

/**
 * Read host names declared in `~/.ssh/config`, following `Include` files.
 *
 * Wildcard entries such as `Host *` and `Host *.example.com` are skipped: they
 * name a set of servers rather than one, so they are neither offered as
 * pickable hosts nor treated as a declaration of a specific host.
 */
export function readSshConfigInfo(): SshConfigInfo {
	const hosts: string[] = [];
	const seenHosts = new Set<string>();
	const visited = new Set<string>();

	const collect = (file: string, depth: number): void => {
		if (depth > MAX_INCLUDE_DEPTH) return;
		const key = resolve(file);
		if (visited.has(key)) return;
		visited.add(key);

		const text = readOptional(file);
		if (text === undefined) return;

		for (const rawLine of text.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;

			const split = line.search(/\s/);
			const keyword = (split === -1 ? line : line.slice(0, split)).toLowerCase();
			const rest = split === -1 ? "" : line.slice(split + 1).trim();

			if (keyword === "host") {
				for (const pattern of splitArgs(rest)) {
					if (pattern.startsWith("!")) continue;
					if (GLOB_FLAGS.test(pattern)) continue;
					if (seenHosts.has(pattern)) continue;
					seenHosts.add(pattern);
					hosts.push(pattern);
				}
			} else if (keyword === "include") {
				for (const argument of splitArgs(rest)) {
					for (const included of expandInclude(argument)) {
						collect(included, depth + 1);
					}
				}
			}
		}
	};

	try {
		collect(SSH_CONFIG_PATH, 0);
	} catch (error) {
		return { hosts, error: describeError(error) };
	}

	return { hosts };
}

/** Strip an optional `user@` prefix so the remainder can match a `Host` pattern. */
export function hostPatternFor(spec: string): string {
	const at = spec.lastIndexOf("@");
	return at === -1 ? spec : spec.slice(at + 1);
}

/**
 * Whether the ssh config declares this host by name.
 *
 * Wildcard entries such as `Host *` are not counted: they would match every
 * server, and multiplexing settings are only offered for hosts the user named.
 */
export function isDeclaredSshConfigHost(info: SshConfigInfo, spec: string): boolean {
	return info.hosts.includes(hostPatternFor(spec));
}

function dumpSshConfig(host: string): Promise<Map<string, string[]> | undefined> {
	return new Promise((done) => {
		const child = spawn("ssh", ["-G", host], { stdio: ["ignore", "pipe", "pipe"] });
		const stdout: Buffer[] = [];
		let settled = false;

		const finish = (value: Map<string, string[]> | undefined): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			done(value);
		};

		const timer = setTimeout(() => {
			child.kill();
			finish(undefined);
		}, CONFIG_DUMP_TIMEOUT_MS);

		child.stdout.on("data", (data: Buffer) => stdout.push(data));
		child.on("error", () => finish(undefined));
		child.on("close", (code) => {
			if (code !== 0) {
				finish(undefined);
				return;
			}

			const options = new Map<string, string[]>();
			for (const line of Buffer.concat(stdout).toString("utf8").split("\n")) {
				const index = line.indexOf(" ");
				if (index <= 0) continue;
				const key = line.slice(0, index).toLowerCase();
				const value = line.slice(index + 1).trim();
				const values = options.get(key);
				if (values) values.push(value);
				else options.set(key, [value]);
			}
			finish(options);
		});
	});
}

/**
 * Resolve the effective OpenSSH settings for a host.
 *
 * Runs `ssh -G` without the extension's own options so the answer describes
 * the user's configuration only. Returns undefined when ssh cannot parse it.
 */
export async function resolveHostSettings(host: string): Promise<SshHostSettings | undefined> {
	const options = await dumpSshConfig(host);
	if (!options) return undefined;

	const first = (key: string): string | undefined => options.get(key)?.[0];

	const rawControlPath = first("controlpath");
	const controlPath = rawControlPath && rawControlPath !== "none" ? rawControlPath : undefined;
	const controlMasterValue = first("controlmaster") ?? "false";
	const controlMasterRequested = controlMasterValue !== "false" && controlMasterValue !== "no";

	const rawTimeout = first("connecttimeout");
	const parsedTimeout = rawTimeout ? Number(rawTimeout) : Number.NaN;
	const connectTimeout =
		rawTimeout && rawTimeout !== "none" && Number.isFinite(parsedTimeout) && parsedTimeout > 0
			? parsedTimeout
			: undefined;

	const identityFiles: string[] = [];
	for (const raw of options.get("identityfile") ?? []) {
		const expanded = expandHome(raw);
		if (!identityFiles.includes(expanded)) identityFiles.push(expanded);
	}

	const noneIfAbsent = (value: string | undefined): string | undefined =>
		value === undefined || value === "none" || value === "" ? undefined : value;

	return {
		hostName: first("hostname"),
		user: first("user"),
		port: first("port"),
		controlMaster: controlMasterRequested && controlPath !== undefined,
		controlPath,
		connectTimeout,
		identityFiles,
		forwardX11: first("forwardx11") === "yes",
		localForwards: options.get("localforward") ?? [],
		requestTty: noneIfAbsent(first("requesttty")),
		remoteCommand: noneIfAbsent(first("remotecommand")),
		sessionType: noneIfAbsent(first("sessiontype")),
		proxyCommand: noneIfAbsent(first("proxycommand")),
		proxyJump: noneIfAbsent(first("proxyjump")),
	};
}

/** Create the directory holding a resolved control path, when it lives under `~/.ssh`. */
export function ensureControlDirectory(controlPath: string | undefined): void {
	if (!controlPath || controlPath.includes("%")) return;

	const directory = dirname(controlPath);
	const sshDirectory = join(homedir(), ".ssh");
	if (directory !== sshDirectory && !directory.startsWith(`${sshDirectory}/`)) return;

	mkdirSync(directory, { recursive: true, mode: 0o700 });
}

/** The block appended to `~/.ssh/config` when the user approves multiplexing. */
export function hostControlBlockText(hostPattern: string): string {
	return [
		"# Added by pi-minimal-ssh",
		`Host ${hostPattern}`,
		"    ControlMaster auto",
		`    ControlPath ${CONTROL_PATH_PATTERN}`,
		`    ControlPersist ${CONTROL_PERSIST_SECONDS}`,
		"",
	].join("\n");
}

/** Append text to `~/.ssh/config`, preserving everything already there. */
function appendToSshConfig(block: string): string {
	const sshDirectory = join(homedir(), ".ssh");
	const configPath = join(sshDirectory, "config");

	mkdirSync(sshDirectory, { recursive: true, mode: 0o700 });
	mkdirSync(join(sshDirectory, CONTROL_DIR_NAME), { recursive: true, mode: 0o700 });

	const existing = readOptional(configPath) ?? "";

	if (existing.length === 0) {
		writeFileSync(configPath, block, { encoding: "utf8", mode: 0o600 });
		return block;
	}

	const separator = existing.endsWith("\n") ? "\n" : "\n\n";
	appendFileSync(configPath, `${separator}${block}`, { encoding: "utf8" });
	return block;
}

/** Append the multiplexing block to `~/.ssh/config` and return the appended text. */
export function appendHostControlBlock(hostPattern: string): string {
	return appendToSshConfig(hostControlBlockText(hostPattern));
}

/**
 * Settings that make a host unsuitable for repeated non-interactive calls.
 *
 * X11 channels and local forwards are harmless for an interactive login but can
 * break a `ProxyCommand` hop or fail on duplicate port binds when several
 * sessions start at once. `RequestTTY` and `RemoteCommand` replace what the
 * extension asks ssh to run.
 */
export function describeBatchIssues(settings: SshHostSettings): string[] {
	const issues: string[] = [];

	if (settings.forwardX11) issues.push("X11 forwarding is enabled");
	for (const forward of settings.localForwards) issues.push(`LocalForward ${forward}`);
	if (settings.requestTty === "yes" || settings.requestTty === "force") {
		issues.push(`RequestTTY ${settings.requestTty}`);
	}
	if (settings.remoteCommand) issues.push(`RemoteCommand ${settings.remoteCommand}`);
	if (settings.sessionType && settings.sessionType !== "default") {
		issues.push(`SessionType ${settings.sessionType}`);
	}

	return issues;
}

/** A name not already used by a `Host` entry. */
export function accessPointName(info: SshConfigInfo, host: string): string {
	const used = new Set(info.hosts);
	const base = `${hostPatternFor(host).replace(/-batch$/, "")}-batch`;
	if (!used.has(base)) return base;

	for (let index = 2; index < 100; index += 1) {
		const candidate = `${base}${index}`;
		if (!used.has(candidate)) return candidate;
	}

	return `${base}-${process.pid}`;
}

/**
 * A `Host` block derived from the resolved settings, minus the options that
 * break batch use, plus multiplexing.
 *
 * `ProxyCommand` is copied verbatim: rewriting somebody's hop is not this
 * extension's business.
 */
export function accessPointBlockText(name: string, settings: SshHostSettings): string {
	const lines = ["# Created by pi-minimal-ssh", `Host ${name}`];
	const push = (key: string, value: string): void => {
		lines.push(`    ${key} ${value}`);
	};

	if (settings.hostName) push("HostName", settings.hostName);
	if (settings.user) push("User", settings.user);
	if (settings.port && settings.port !== "22") push("Port", settings.port);
	if (settings.proxyJump) push("ProxyJump", settings.proxyJump);
	if (settings.proxyCommand) push("ProxyCommand", settings.proxyCommand);
	if (settings.connectTimeout) push("ConnectTimeout", String(settings.connectTimeout));

	for (const identity of settings.identityFiles) {
		if (existsSync(identity)) push("IdentityFile", identity);
	}

	push("ControlMaster", "auto");
	push("ControlPath", CONTROL_PATH_PATTERN);
	push("ControlPersist", String(CONTROL_PERSIST_SECONDS));
	lines.push("");
	return lines.join("\n");
}

/** Append a new access point and return the appended text. */
export function appendAccessPointBlock(name: string, settings: SshHostSettings): string {
	return appendToSshConfig(accessPointBlockText(name, settings));
}
