import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type {
	BashOperations,
	EditOperations,
	ReadOperations,
	WriteOperations,
} from "@earendil-works/pi-coding-agent";
import type { PathMapper } from "./paths.ts";
import { sshChildEnv } from "./agent.ts";
const CONTROL_DIR = join(getAgentDir(), "ssh-control");
const MIN_CONNECT_TIMEOUT_SECONDS = 30;
const CONNECT_TIMEOUT_SLACK_SECONDS = 15;
const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp"]);

/**
 * Where connection multiplexing comes from.
 *
 * - `config`: `~/.ssh/config` already enables ControlMaster, so ssh is left
 *   alone and the user's own control path is used.
 * - `override`: pass ControlMaster options on the command line, because the
 *   host does not enable multiplexing in its own configuration.
 */
export type MultiplexMode = "config" | "override";

export interface SshTarget {
	host: string;
	multiplex: MultiplexMode;
	/**
	 * Effective `ConnectTimeout` from the user's config, in seconds.
	 *
	 * Only used for the extension's own watchdog timers. It is never passed to
	 * ssh, because a command-line `-o ConnectTimeout` would override a per-host
	 * value and can turn a slow ProxyCommand hop into "timed out during banner
	 * exchange".
	 */
	connectTimeout?: number;
}

export interface SshExecOptions {
	signal?: AbortSignal;
	/** Timeout in seconds. */
	timeout?: number;
}

function controlPathFor(host: string): string {
	const safeHost = host.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40);
	const digest = createHash("sha256").update(host).digest("hex").slice(0, 12);
	mkdirSync(CONTROL_DIR, { recursive: true, mode: 0o700 });
	return join(CONTROL_DIR, `${safeHost}-${digest}.sock`);
}

function sshArgs(target: SshTarget, command: string): string[] {
	const args = ["-o", "BatchMode=yes"];

	if (target.multiplex === "override") {
		args.push(
			"-o",
			"ControlMaster=auto",
			"-o",
			`ControlPath=${controlPathFor(target.host)}`,
			"-o",
			"ControlPersist=120",
		);
	}

	args.push(target.host, command);
	return args;
}

/** Watchdog timeout that leaves room for a slow ProxyCommand hop. */
function watchdogSeconds(target: SshTarget): number {
	return Math.max(MIN_CONNECT_TIMEOUT_SECONDS, (target.connectTimeout ?? 0) + CONNECT_TIMEOUT_SLACK_SECONDS);
}

/** Drop OpenSSH stderr chatter that is not part of the actual failure. */
const STDERR_NOISE = /^(\*\*|Warning: No xauth data|Pseudo-terminal will not be allocated)/;

function cleanStderr(buffer: Buffer): string {
	return buffer
		.toString()
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !STDERR_NOISE.test(line))
		.join("\n");
}

/** Quote a single shell argument for a POSIX remote shell. */
function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function spawnSsh(target: SshTarget, command: string): ChildProcessByStdio<null, Readable, Readable> {
	return spawn("ssh", sshArgs(target, command), {
		stdio: ["ignore", "pipe", "pipe"],
		env: sshChildEnv(),
		// A new session has no controlling terminal, so ssh cannot open /dev/tty
		// and scribble a prompt over pi's TUI. Prompting is handled by the agent
		// setup and SSH_ASKPASS instead.
		detached: true,
	});
}

const EXIT_GRACE_MS = 200;

/**
 * Kill the detached child and everything it spawned.
 *
 * The child is a session leader because it is spawned detached, so a negative
 * pid reaches its whole process group, including the `ssh` helpers started by a
 * `ProxyCommand`.
 */
function terminate(child: ChildProcess): void {
	const pid = child.pid;
	if (pid === undefined) return;

	if (process.platform === "darwin") {
		try {
			process.kill(-pid, "SIGSTOP");
		} catch {
			// Best effort; the kill below still runs.
		}
	}

	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}

/**
 * Wait for the ssh client to finish without waiting for inherited stdio.
 *
 * `close` only fires once every pipe closes. A `ProxyCommand` child or a
 * `ControlPersist` master can keep them open long after the client exits, which
 * used to leave tool calls hanging and made Esc look broken. Wait on `exit` and
 * give trailing output a short idle grace instead.
 */
function waitForExit(
	child: ChildProcessByStdio<null, Readable, Readable>,
): Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }> {
	return new Promise((done) => {
		let code: number | null = null;
		let signal: NodeJS.Signals | null = null;
		let spawnError: Error | undefined;
		let exited = false;
		let settled = false;
		let grace: NodeJS.Timeout | undefined;

		const finish = (): void => {
			if (settled) return;
			settled = true;
			if (grace) clearTimeout(grace);
			done({ code, signal, error: spawnError });
		};

		// The grace runs only after `exit`: it exists to drain output still flowing
		// through a pipe held open by a descendant, not to cut a running command
		// short when the first byte arrives.
		const armGrace = (): void => {
			if (!exited || settled) return;
			if (grace) clearTimeout(grace);
			grace = setTimeout(finish, EXIT_GRACE_MS);
			grace.unref();
		};

		child.on("error", (error) => {
			spawnError = error;
			finish();
		});
		child.on("exit", (exitCode, exitSignal) => {
			code = exitCode;
			signal = exitSignal;
			exited = true;
			armGrace();
		});
		child.stdout.on("data", armGrace);
		child.stderr.on("data", armGrace);
		child.on("close", (closeCode, closeSignal) => {
			if (!exited) {
				code = closeCode;
				signal = closeSignal;
			}
			finish();
		});
	});
}

export function sshExec(
	target: SshTarget,
	command: string,
	options: SshExecOptions = {},
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		if (options.signal?.aborted) {
			reject(new Error("aborted"));
			return;
		}

		const child = spawnSsh(target, command);
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;
		let timer: NodeJS.Timeout | undefined;

		const finish = (error?: Error, result?: Buffer): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			if (error) reject(error);
			else resolve(result ?? Buffer.alloc(0));
		};

		// An abort or a timeout settles at once: waiting for the pipes to close is
		// what made cancellation feel unresponsive.
		const stop = (error: Error): void => {
			terminate(child);
			finish(error);
		};

		const onAbort = (): void => stop(new Error("aborted"));

		if (options.timeout !== undefined && options.timeout > 0) {
			timer = setTimeout(
				() => stop(new Error(`SSH timed out after ${options.timeout}s`)),
				options.timeout * 1000,
			);
		}

		options.signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout.on("data", (data: Buffer) => stdout.push(data));
		child.stderr.on("data", (data: Buffer) => stderr.push(data));

		void waitForExit(child).then(({ code, signal, error }) => {
			if (options.signal?.aborted) {
				finish(new Error("aborted"));
			} else if (error) {
				finish(new Error(`Could not run ssh: ${error.message}`));
			} else if (code !== 0) {
				const detail = cleanStderr(Buffer.concat(stderr)) || "no error output";
				const status = code === null ? `signal ${signal ?? "unknown"}` : String(code);
				finish(new Error(`SSH failed (${status}): ${detail}`));
			} else {
				finish(undefined, Buffer.concat(stdout));
			}
		});
	});
}

export async function probeRemote(target: SshTarget): Promise<void> {
	await sshExec(target, "true", { timeout: watchdogSeconds(target) });
}

export async function resolveRemoteCwd(target: SshTarget): Promise<string> {
	const output = (await sshExec(target, "pwd", { timeout: watchdogSeconds(target) }))
		.toString()
		.trim();
	if (!output) {
		throw new Error(`Could not determine the remote working directory on ${target.host}.`);
	}
	return output;
}

export function createRemoteReadOps(target: SshTarget, toRemote: PathMapper): ReadOperations {
	return {
		readFile: (path) => sshExec(target, `cat -- ${shellQuote(toRemote(path))}`),
		access: async (path) => {
			await sshExec(target, `test -r ${shellQuote(toRemote(path))}`);
		},
		detectImageMimeType: async (path) => {
			try {
				const result = await sshExec(
					target,
					`file --mime-type -b -- ${shellQuote(toRemote(path))}`,
				);
				const mimeType = result.toString().trim();
				return IMAGE_MIME_TYPES.has(mimeType) ? mimeType : null;
			} catch {
				return null;
			}
		},
	};
}

export function createRemoteWriteOps(target: SshTarget, toRemote: PathMapper): WriteOperations {
	return {
		writeFile: async (path, content) => {
			const encoded = Buffer.from(content, "utf8").toString("base64");
			await sshExec(
				target,
				`printf %s ${shellQuote(encoded)} | base64 -d > ${shellQuote(toRemote(path))}`,
			);
		},
		mkdir: async (dir) => {
			await sshExec(target, `mkdir -p -- ${shellQuote(toRemote(dir))}`);
		},
	};
}

export function createRemoteEditOps(target: SshTarget, toRemote: PathMapper): EditOperations {
	const readOps = createRemoteReadOps(target, toRemote);
	const writeOps = createRemoteWriteOps(target, toRemote);

	return {
		readFile: readOps.readFile,
		writeFile: writeOps.writeFile,
		access: async (path) => {
			const quoted = shellQuote(toRemote(path));
			await sshExec(target, `test -r ${quoted} -a -w ${quoted}`);
		},
	};
}

export function createRemoteBashOps(target: SshTarget, toRemote: PathMapper): BashOperations {
	return {
		exec: (command, cwd, { onData, signal, timeout }) =>
			new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("aborted"));
					return;
				}

				const remoteCommand = `cd ${shellQuote(toRemote(cwd))} && ${command}`;
				const child = spawnSsh(target, remoteCommand);
				let settled = false;
				let timer: NodeJS.Timeout | undefined;

				const finish = (error?: Error, exitCode?: number | null): void => {
					if (settled) return;
					settled = true;
					if (timer) clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					if (error) reject(error);
					else resolve({ exitCode: exitCode ?? null });
				};

				// Settle at once on cancellation. Waiting for `close` here is what made
				// Esc feel dead: a ProxyCommand helper can hold the pipes open long
				// after the ssh client itself is gone.
				const stop = (error: Error): void => {
					terminate(child);
					finish(error);
				};

				const onAbort = (): void => stop(new Error("aborted"));

				if (timeout !== undefined && timeout > 0) {
					timer = setTimeout(() => stop(new Error(`timeout:${timeout}`)), timeout * 1000);
				}

				signal?.addEventListener("abort", onAbort, { once: true });
				child.stdout.on("data", (data: Buffer) => onData(data));
				child.stderr.on("data", (data: Buffer) => onData(data));

				void waitForExit(child).then(({ code }) => {
					if (signal?.aborted) finish(new Error("aborted"));
					else finish(undefined, code);
				});
			}),
	};
}
