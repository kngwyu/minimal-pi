import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface SshRemote {
	name: string;
	host: string;
	remoteCwd?: string;
}

export interface SshConfig {
	remotes: SshRemote[];
	defaultRemote?: string;
	/** Free-form notes per resolved host name, injected while that host is active. */
	memos: Record<string, string>;
}

export interface ConfigReadResult {
	config: SshConfig;
	error?: string;
}

export const CONFIG_PATH = join(getAgentDir(), "pi-minimal-ssh.json");

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readRemote(value: unknown): SshRemote | undefined {
	if (!isRecord(value)) return undefined;

	const name = readString(value, "name");
	const host = readString(value, "host");
	if (!name || !host) return undefined;

	const remoteCwd = readString(value, "remoteCwd");
	return remoteCwd ? { name, host, remoteCwd } : { name, host };
}

function readMemos(value: unknown): Record<string, string> {
	if (!isRecord(value)) return {};

	const memos: Record<string, string> = {};
	for (const [key, memo] of Object.entries(value)) {
		if (typeof memo === "string" && memo.trim()) memos[key] = memo.trim();
	}
	return memos;
}

export function readSshConfig(): ConfigReadResult {
	let text: string;

	try {
		text = readFileSync(CONFIG_PATH, "utf8");
	} catch (error) {
		if (isNodeError(error) && error.code === "ENOENT") {
			return { config: { remotes: [], memos: {} } };
		}
		return {
			config: { remotes: [], memos: {} },
			error: error instanceof Error ? error.message : String(error),
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return {
			config: { remotes: [], memos: {} },
			error: error instanceof Error ? error.message : String(error),
		};
	}

	if (!isRecord(parsed)) {
		return { config: { remotes: [], memos: {} }, error: "Expected a JSON object." };
	}

	const rawRemotes = parsed.remotes;
	if (rawRemotes !== undefined && !Array.isArray(rawRemotes)) {
		return { config: { remotes: [], memos: {} }, error: "Expected remotes to be an array." };
	}

	const remotes = (rawRemotes ?? [])
		.map(readRemote)
		.filter((remote): remote is SshRemote => remote !== undefined);

	return {
		config: {
			remotes,
			defaultRemote: readString(parsed, "defaultRemote"),
			memos: readMemos(parsed.memos),
		},
	};
}

export function writeSshConfig(config: SshConfig): void {
	const payload: Record<string, unknown> = { remotes: config.remotes };
	if (config.defaultRemote) payload.defaultRemote = config.defaultRemote;
	if (Object.keys(config.memos).length > 0) payload.memos = config.memos;

	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
}

export function findRemote(config: SshConfig, name: string): SshRemote | undefined {
	const wanted = name.trim();
	return config.remotes.find((remote) => remote.name === wanted);
}

export function setMemo(config: SshConfig, key: string, text: string): SshConfig {
	const trimmed = text.trim();
	const memos = { ...config.memos };

	if (trimmed) memos[key] = trimmed;
	else delete memos[key];

	return { ...config, memos };
}

export function upsertRemote(config: SshConfig, remote: SshRemote): SshConfig {
	const remotes = config.remotes.filter((item) => item.name !== remote.name);
	remotes.push(remote);
	return { ...config, remotes };
}

export function removeRemote(config: SshConfig, name: string): SshConfig {
	const wanted = name.trim();
	const remotes = config.remotes.filter((remote) => remote.name !== wanted);
	return {
		...config,
		remotes,
		defaultRemote: config.defaultRemote === wanted ? undefined : config.defaultRemote,
	};
}
