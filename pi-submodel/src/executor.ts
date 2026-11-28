import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";

export interface ExecutorRunOptions {
	cwd: string;
	model: string;
	prompt: string;
	signal?: AbortSignal;
	onProgress?: (text: string) => void;
}

export interface ExecutorRunResult {
	summary: string;
	exitCode: number;
	stderr: string;
	error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractText(content: unknown): string {
	if (!Array.isArray(content)) return "";

	const parts: string[] = [];
	for (const part of content) {
		if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
			parts.push(part.text);
		}
	}
	return parts.join("\n").trim();
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	const isBunVirtualScript = script?.startsWith("/$bunfs/root/") ?? false;

	if (script && !isBunVirtualScript && existsSync(script)) {
		return { command: process.execPath, args: [script, ...args] };
	}

	const execName = basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(execName)) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

export async function runExecutor(options: ExecutorRunOptions): Promise<ExecutorRunResult> {
	const args = ["--mode", "json", "-p", "--no-session", "--model", options.model, options.prompt];
	const invocation = getPiInvocation(args);
	const proc = spawn(invocation.command, invocation.args, {
		cwd: options.cwd,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let stdoutBuffer = "";
	let stderr = "";
	let summary = "";
	let stopReason: string | undefined;
	let errorMessage: string | undefined;
	let spawnError: string | undefined;
	let aborted = false;
	let killTimer: NodeJS.Timeout | undefined;
	let settled = false;

	const finish = (resolve: (code: number) => void, code: number) => {
		if (settled) return;
		settled = true;
		if (killTimer) clearTimeout(killTimer);
		options.signal?.removeEventListener("abort", abort);
		resolve(code);
	};

	const abort = () => {
		if (aborted) return;
		aborted = true;
		proc.kill("SIGTERM");
		killTimer = setTimeout(() => {
			if (proc.exitCode === null) proc.kill("SIGKILL");
		}, 5000);
	};

	const processLine = (line: string) => {
		if (!line.trim()) return;

		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			return;
		}

		if (!isRecord(event) || event.type !== "message_end" || !isRecord(event.message)) return;
		const message = event.message;
		if (message.role !== "assistant") return;

		const text = extractText(message.content);
		if (text) {
			summary = text;
			options.onProgress?.(text);
		}

		if (typeof message.stopReason === "string") stopReason = message.stopReason;
		if (typeof message.errorMessage === "string") errorMessage = message.errorMessage;
	};

	proc.stdout?.on("data", (data: Buffer) => {
		stdoutBuffer += data.toString();
		const lines = stdoutBuffer.split("\n");
		stdoutBuffer = lines.pop() ?? "";
		for (const line of lines) processLine(line);
	});

	proc.stderr?.on("data", (data: Buffer) => {
		stderr += data.toString();
	});

	if (options.signal) {
		if (options.signal.aborted) abort();
		else options.signal.addEventListener("abort", abort, { once: true });
	}

	const exitCode = await new Promise<number>((resolve) => {
		proc.on("close", (code) => {
			if (stdoutBuffer.trim()) processLine(stdoutBuffer);
			finish(resolve, code ?? 1);
		});

		proc.on("error", (error) => {
			spawnError = error.message;
			finish(resolve, 1);
		});
	});

	const failed = exitCode !== 0 || stopReason === "error" || stopReason === "aborted";
	const error = aborted
		? "Executor was aborted."
		: (spawnError ??
			(failed ? (errorMessage ?? stderr.trim()) || `Executor exited with code ${exitCode}.` : undefined));

	return {
		summary: summary || "(no summary)",
		exitCode,
		stderr,
		error,
	};
}
