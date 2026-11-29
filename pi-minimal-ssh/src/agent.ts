import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type AgentKind = "loaded" | "empty" | "missing";

export interface AgentStatus {
	kind: AgentKind;
	socket?: string;
	/** Raw `ssh-add -l` lines, one per loaded identity. */
	identities: string[];
}

interface RunResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

let ownedAgentPid: number | undefined;
let ownedAgentSocket: string | undefined;
let denyAskpassPath: string | undefined;

function stateDir(): string {
	const dir = join(getAgentDir(), "ssh-agent");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

function run(
	command: string,
	args: string[],
	options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<RunResult> {
	return new Promise((done) => {
		// `detached` gives the child a new session without a controlling terminal,
		// so ssh and ssh-add cannot fall back to prompting on /dev/tty and fighting
		// pi's TUI. Prompts must go through SSH_ASKPASS instead.
		const child = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: options.env ?? process.env,
			detached: true,
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;

		const finish = (code: number | null): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			done({
				code,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
			});
		};

		const timer = options.timeoutMs ? setTimeout(() => child.kill(), options.timeoutMs) : undefined;

		child.stdout.on("data", (data: Buffer) => stdout.push(data));
		child.stderr.on("data", (data: Buffer) => stderr.push(data));
		child.on("error", () => finish(null));
		child.on("close", (code) => finish(code));
	});
}

/** An askpass helper that always fails, so ssh never waits on a terminal prompt. */
export function denyAskpass(): string {
	if (!denyAskpassPath) {
		const path = join(stateDir(), "askpass-deny.sh");
		if (!existsSync(path)) {
			writeFileSync(path, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
		}
		denyAskpassPath = path;
	}
	return denyAskpassPath;
}

/** The agent socket ssh children should use: ours when we started one, else the environment's. */
export function agentSocket(): string | undefined {
	return ownedAgentSocket ?? process.env.SSH_AUTH_SOCK;
}

export function ownedAgent(): string | undefined {
	return ownedAgentSocket;
}

/** Environment for every spawn of `ssh`, so agent state and prompt handling are consistent. */
export function sshChildEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	const socket = agentSocket();
	if (socket) env.SSH_AUTH_SOCK = socket;
	env.SSH_ASKPASS = denyAskpass();
	env.SSH_ASKPASS_REQUIRE = "force";
	return env;
}

export async function inspectAgent(): Promise<AgentStatus> {
	const socket = agentSocket();
	if (!socket) return { kind: "missing", identities: [] };

	const result = await run("ssh-add", ["-l"], {
		env: { ...process.env, SSH_AUTH_SOCK: socket },
		timeoutMs: 5000,
	});

	if (result.code === 0) {
		const identities = result.stdout
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0);
		return { kind: "loaded", socket, identities };
	}

	if (result.code === 1) return { kind: "empty", socket, identities: [] };
	return { kind: "missing", socket, identities: [] };
}

/** Start a private agent for this pi session. Returns its socket path. */
export async function startAgent(): Promise<string | undefined> {
	if (ownedAgentSocket) return ownedAgentSocket;

	const socket = join(stateDir(), `agent-${process.pid}.sock`);
	if (existsSync(socket)) {
		try {
			unlinkSync(socket);
		} catch {
			return undefined;
		}
	}

	const result = await run("ssh-agent", ["-a", socket], { timeoutMs: 5000 });
	const pid = /SSH_AGENT_PID=(\d+)/.exec(result.stdout);
	if (!pid) return undefined;

	ownedAgentPid = Number(pid[1]);
	ownedAgentSocket = socket;
	return socket;
}

export interface AddIdentityResult {
	ok: boolean;
	error?: string;
}

/**
 * Run `ssh-add` for one key.
 *
 * Without a passphrase the helper fails fast, which distinguishes an unencrypted
 * key (added silently) from one that needs unlocking, without prompting first.
 */
export async function addIdentity(keyPath: string, passphrase?: string): Promise<AddIdentityResult> {
	const socket = agentSocket();
	if (!socket) return { ok: false, error: "No ssh-agent is running." };

	const env: NodeJS.ProcessEnv = { ...process.env, SSH_AUTH_SOCK: socket };
	let secretDir: string | undefined;

	if (passphrase === undefined) {
		env.SSH_ASKPASS = denyAskpass();
		env.SSH_ASKPASS_REQUIRE = "force";
	} else {
		secretDir = mkdtempSync(join(tmpdir(), "pi-ssh-askpass-"));
		const secretFile = join(secretDir, "secret");
		const helper = join(secretDir, "askpass.sh");
		writeFileSync(secretFile, `${passphrase}\n`, { mode: 0o600 });
		// One-shot: a wrong passphrase makes ssh-add retry, and an endless stream of
		// the same wrong answer keeps it busy forever. Failing the second request
		// makes it give up immediately instead.
		writeFileSync(
			helper,
			[
				"#!/bin/sh",
				'if [ -f "$PI_SSH_ASKPASS_FILE" ]; then',
				'  cat -- "$PI_SSH_ASKPASS_FILE"',
				'  rm -f -- "$PI_SSH_ASKPASS_FILE"',
				"  exit 0",
				"fi",
				"exit 1",
				"",
			].join("\n"),
			{ mode: 0o700 },
		);
		env.SSH_ASKPASS = helper;
		env.SSH_ASKPASS_REQUIRE = "force";
		env.PI_SSH_ASKPASS_FILE = secretFile;
		env.DISPLAY = env.DISPLAY ?? "pi-minimal-ssh";
	}

	try {
		const result = await run("ssh-add", [keyPath], { env, timeoutMs: 20000 });
		if (result.code === 0) return { ok: true };
		const detail = (result.stderr || result.stdout).trim();
		if (detail) return { ok: false, error: detail };
		return {
			ok: false,
			error:
				passphrase === undefined
					? "needs a passphrase"
					: "ssh-add rejected the passphrase",
		};
	} finally {
		if (secretDir) rmSync(secretDir, { recursive: true, force: true });
	}
}

/** Stop the agent started by this extension, if any. */
export function shutdownAgent(): void {
	if (ownedAgentPid !== undefined) {
		try {
			process.kill(ownedAgentPid, "SIGTERM");
		} catch {
			// Already gone.
		}
		ownedAgentPid = undefined;
	}

	if (ownedAgentSocket) {
		try {
			unlinkSync(ownedAgentSocket);
		} catch {
			// Already removed.
		}
		ownedAgentSocket = undefined;
	}
}

/** Expand a leading `~` the way OpenSSH does. */
export function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}
