import { basename } from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CONFIG_PATH, normalizeEnvDir, readUvEnvConfig, writeUvEnvConfig } from "./config.ts";
import {
	createVenv,
	defaultEnvDir,
	detectUv,
	ensureGitRepo,
	ensureLayout,
	envLayout,
	libraryDirs,
	scriptNames,
	syncLibraries,
	uvEnvPromptText,
	venvReady,
	type UvEnvLayout,
} from "./env.ts";

const STATUS_KEY = "uv-env";

interface UvEnvState {
	layout: UvEnvLayout;
	ready: boolean;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function usage(): string {
	return [
		"Usage:",
		"/uv-env                   create the environment if missing",
		"/uv-env init              same as /uv-env",
		"/uv-env status            show the directory, uv, scripts, and libraries",
		"/uv-env set <path>        change the directory without creating it",
		"/uv-env sync              install libraries under libs/ in editable mode",
	].join("\n");
}

/**
 * Root to initialize. Without a configured directory the default is offered
 * first, so a first run never silently creates a directory the user did not
 * agree to. Non-interactive sessions use the default without asking.
 */
async function chooseInitRoot(
	ctx: ExtensionCommandContext,
	configured: string | undefined,
): Promise<string | undefined> {
	if (configured) return configured;

	const fallback = defaultEnvDir();
	if (!ctx.hasUI) return fallback;

	const accepted = await ctx.ui.confirm(
		"uv environment directory",
		`Use ${fallback} for pi's shared Python environment?`,
	);
	if (accepted) return fallback;

	const input = await ctx.ui.input("uv environment directory", fallback);
	const trimmed = input?.trim();
	return trimmed ? normalizeEnvDir(trimmed) : undefined;
}

export default function (pi: ExtensionAPI): void {
	let state: UvEnvState | undefined;

	const setStatus = (ctx: ExtensionContext): void => {
		if (!state) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		ctx.ui.setStatus(
			STATUS_KEY,
			state.ready
				? ctx.ui.theme.fg("accent", "uv-env")
				: ctx.ui.theme.fg("warning", "uv-env: not initialized"),
		);
	};

	const initialize = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const uv = await detectUv();
		if (!uv.available) {
			ctx.ui.notify(
				`uv is not available: ${uv.error ?? "uv --version failed"}.\nInstall uv from https://docs.astral.sh/uv/ and run /uv-env again.`,
				"error",
			);
			return;
		}

		const root = await chooseInitRoot(ctx, result.config.dir);
		if (!root) {
			ctx.ui.notify("/uv-env cancelled. No environment was created.", "info");
			return;
		}

		const layout = envLayout(root);
		try {
			ensureLayout(layout);
		} catch (error) {
			ctx.ui.notify(`Could not create ${root}: ${describeError(error)}`, "error");
			return;
		}

		const git = await ensureGitRepo(layout);
		if (!git.ok) {
			ctx.ui.notify(
				`Could not initialize a git repository at ${root}: ${git.error ?? "git init failed"}.\nInitialize one manually to use the CONTENTS.md and commit workflow.`,
				"warning",
			);
		}

		if (!venvReady(layout)) {
			ctx.ui.notify(`Creating the virtual environment at ${layout.venv}...`, "info");
			const created = await createVenv(layout);
			if (!created.ok) {
				ctx.ui.notify(`Could not create the virtual environment: ${created.error}`, "error");
				return;
			}
		}

		try {
			writeUvEnvConfig({ dir: root });
		} catch (error) {
			ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "warning");
		}

		state = { layout, ready: true };
		setStatus(ctx);
		ctx.ui.notify(
			[
				`uv environment ready at ${root}.`,
				`Scripts: ${layout.scripts}`,
				`Libraries: ${layout.libs}`,
				`Artifacts: ${layout.artifacts}`,
				`Git: ${git.ok ? (git.created ? "initialized" : "already present") : "missing"}`,
			].join("\n"),
			git.ok ? "info" : "warning",
		);
	};

	const showStatus = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const root = result.config.dir ?? defaultEnvDir();
		const layout = envLayout(root);
		const uv = await detectUv();
		const scripts = scriptNames(layout);
		const libraries = libraryDirs(layout).map((dir) => basename(dir));

		const lines = [
			`Directory: ${root}${result.config.dir ? "" : " (default)"}`,
			`Virtual environment: ${venvReady(layout) ? layout.venvPython : "missing"}`,
			`uv: ${uv.available ? (uv.version ?? "available") : `unavailable (${uv.error ?? "not on PATH"})`}`,
			`Scripts: ${scripts.length > 0 ? scripts.join(", ") : "none"}`,
			`Libraries: ${libraries.length > 0 ? libraries.join(", ") : "none"}`,
		];
		if (!venvReady(layout)) lines.push("", "Run /uv-env to create the environment.");

		ctx.ui.notify(lines.join("\n"), venvReady(layout) ? "info" : "warning");
	};

	const setDirectory = (input: string, ctx: ExtensionCommandContext): void => {
		const root = normalizeEnvDir(input);
		const layout = envLayout(root);

		try {
			writeUvEnvConfig({ dir: root });
		} catch (error) {
			ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
			return;
		}

		state = { layout, ready: venvReady(layout) };
		setStatus(ctx);
		ctx.ui.notify(
			state.ready
				? `uv environment directory set to ${root}.`
				: `uv environment directory set to ${root}. Run /uv-env to create the environment.`,
			"info",
		);
	};

	const runSync = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const layout = envLayout(result.config.dir ?? defaultEnvDir());
		if (!venvReady(layout)) {
			ctx.ui.notify(`No virtual environment at ${layout.venv}. Run /uv-env first.`, "warning");
			return;
		}

		const sync = await syncLibraries(layout);
		const lines: string[] = [];
		if (sync.installed.length > 0) lines.push(`Installed: ${sync.installed.join(", ")}`);
		if (sync.errors.length > 0) lines.push(`Failed:\n${sync.errors.map((error) => `- ${error}`).join("\n")}`);
		if (lines.length === 0) lines.push("No libraries with pyproject.toml found under libs/.");

		ctx.ui.notify(lines.join("\n\n"), sync.errors.length > 0 ? "warning" : "info");
	};

	pi.registerCommand("uv-env", {
		description: "Create or inspect the shared uv environment for Python scripts",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const head = (parts[0] ?? "").toLowerCase();
			const rest = parts.slice(1);

			if (head === "" || head === "init") {
				await initialize(ctx);
				return;
			}

			if (head === "status") {
				await showStatus(ctx);
				return;
			}

			if (head === "set") {
				const input = rest.join(" ").trim();
				if (!input) {
					ctx.ui.notify(`Usage: /uv-env set <path>\n\n${usage()}`, "error");
					return;
				}
				setDirectory(input, ctx);
				return;
			}

			if (head === "sync") {
				await runSync(ctx);
				return;
			}

			ctx.ui.notify(usage(), "error");
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const root = result.config.dir ?? defaultEnvDir();
		const layout = envLayout(root);
		state = { layout, ready: venvReady(layout) };
		setStatus(ctx);

		if (!state.ready) {
			ctx.ui.notify(
				`pi-minimal-uv-env is installed, but the uv environment at ${root} has not been created.\nRun /uv-env to create it.`,
				"warning",
			);
		}
	});

	pi.on("before_agent_start", (event) => {
		if (!state?.ready) {
			delete event.systemPromptOptions.sections.uv_env;
			return;
		}
		event.systemPromptOptions.sections.uv_env = uvEnvPromptText(state.layout);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		state = undefined;
		ctx.ui.setStatus(STATUS_KEY, undefined);
	});
}
