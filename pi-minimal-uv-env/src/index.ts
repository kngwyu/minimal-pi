import { basename, join } from "node:path";
import { existsSync } from "node:fs";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CONFIG_PATH, normalizeEnvDir, readUvEnvConfig, writeUvEnvConfig } from "./config.ts";
import {
	defaultEnvDir,
	detectUv,
	ensureGitRepo,
	ensureLayout,
	envLayout,
	libraryDirs,
	looksLikeEnvDir,
	scriptNames,
	syncEnvironment,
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
		"/uv-env load [path]       adopt an existing directory, for example a fresh clone",
		"/uv-env status            show the directory, uv, scripts, and libraries",
		"/uv-env set <path>        change the directory without creating it",
		"/uv-env sync              install what pyproject.toml declares",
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

	/** Report why uv cannot be used. Returns false when it is missing. */
	const requireUv = async (ctx: ExtensionCommandContext): Promise<boolean> => {
		const uv = await detectUv();
		if (uv.available) return true;

		ctx.ui.notify(
			`uv is not available: ${uv.error ?? "uv --version failed"}.\nInstall uv from https://docs.astral.sh/uv/ and run /uv-env again.`,
			"error",
		);
		return false;
	};

	/** Create the interpreter with `uv sync` when it is missing. Returns false on failure. */
	const ensureVenv = async (
		ctx: ExtensionCommandContext,
		layout: UvEnvLayout,
	): Promise<boolean> => {
		if (venvReady(layout)) return true;

		ctx.ui.notify(`Creating the virtual environment at ${layout.venv}...`, "info");
		const created = await syncEnvironment(layout);
		if (created.ok) return true;

		ctx.ui.notify(`Could not create the virtual environment: ${created.error}`, "error");
		return false;
	};

	/** Mark the environment as ready and remember its root. */
	const activate = (ctx: ExtensionCommandContext, layout: UvEnvLayout): void => {
		try {
			writeUvEnvConfig({ dir: layout.root });
		} catch (error) {
			ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "warning");
		}

		state = { layout, ready: true };
		setStatus(ctx);
	};

	const initialize = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		if (!(await requireUv(ctx))) return;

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

		if (!(await ensureVenv(ctx, layout))) return;
		activate(ctx, layout);

		ctx.ui.notify(
			[
				`uv environment ready at ${root}.`,
				`Scripts: ${layout.scripts}`,
				`Libraries: ${layout.libs}`,
				`Artifacts: ${layout.artifacts}`,
				`Dependencies: ${layout.pyproject}`,
				`Git: ${git.ok ? (git.created ? "initialized" : "already present") : "missing"}`,
			].join("\n"),
			git.ok ? "info" : "warning",
		);
	};

	/**
	 * Adopt a directory that already exists, typically a manually cloned
	 * environment. Nothing is overwritten: only missing scaffold files are
	 * added, and `.venv/` is recreated because it is gitignored.
	 */
	const load = async (ctx: ExtensionCommandContext, input: string | undefined): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const root = input ? normalizeEnvDir(input) : (result.config.dir ?? defaultEnvDir());
		const layout = envLayout(root);

		if (!existsSync(root)) {
			ctx.ui.notify(
				`${root} does not exist, so there is nothing to load.\nRun /uv-env to create it, or /uv-env load <path> to adopt another directory.`,
				"error",
			);
			return;
		}

		if (!looksLikeEnvDir(layout) && ctx.hasUI) {
			const accepted = await ctx.ui.confirm(
				"Load uv environment",
				`${root} has no scripts/, libs/, CONTENTS.md, or git repository. Adopt it anyway?`,
			);
			if (!accepted) {
				ctx.ui.notify("/uv-env load cancelled. Nothing was changed.", "info");
				return;
			}
		}

		if (!(await requireUv(ctx))) return;

		try {
			ensureLayout(layout);
		} catch (error) {
			ctx.ui.notify(`Could not update ${root}: ${describeError(error)}`, "error");
			return;
		}

		if (!(await ensureVenv(ctx, layout))) return;
		activate(ctx, layout);

		const lines = [`uv environment loaded from ${root}.`];
		const scripts = scriptNames(layout).length;
		const libraries = libraryDirs(layout).length;
		lines.push(`Scripts: ${scripts}`, `Libraries: ${libraries}`);

		const git = existsSync(join(root, ".git"));
		lines.push(`Git: ${git ? "already present" : "missing"}`);
		if (libraries > 0) {
			lines.push(`Libraries under libs/ are installed when declared in ${layout.pyproject}.`);
		}

		ctx.ui.notify(lines.join("\n"), git ? "info" : "warning");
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
		const ready = venvReady(layout);

		const lines = [
			`Directory: ${root}${result.config.dir ? "" : " (default)"}`,
			`Virtual environment: ${ready ? layout.venvPython : "missing"}`,
			`Dependencies: ${existsSync(layout.pyproject) ? layout.pyproject : "missing"}`,
			`uv: ${uv.available ? (uv.version ?? "available") : `unavailable (${uv.error ?? "not on PATH"})`}`,
			`Scripts: ${scripts.length > 0 ? scripts.join(", ") : "none"}`,
			`Libraries: ${libraries.length > 0 ? libraries.join(", ") : "none"}`,
		];
		if (!ready) {
			lines.push(
				"",
				existsSync(root)
					? `The directory exists but has no virtual environment. Run /uv-env load to adopt it.`
					: "Run /uv-env to create the environment.",
			);
		}

		ctx.ui.notify(lines.join("\n"), ready ? "info" : "warning");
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
		const hint = !state.ready
			? existsSync(root)
				? " Run /uv-env load to adopt it."
				: " Run /uv-env to create the environment."
			: "";
		ctx.ui.notify(`uv environment directory set to ${root}.${hint}`, "info");
	};

	const runSync = async (ctx: ExtensionCommandContext): Promise<void> => {
		const result = readUvEnvConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const layout = envLayout(result.config.dir ?? defaultEnvDir());
		if (!(await requireUv(ctx))) return;

		try {
			ensureLayout(layout);
		} catch (error) {
			ctx.ui.notify(`Could not update ${layout.root}: ${describeError(error)}`, "error");
			return;
		}

		ctx.ui.notify(`Syncing ${layout.venv} with ${layout.pyproject}...`, "info");
		const sync = await syncEnvironment(layout);
		if (!sync.ok) {
			ctx.ui.notify(`uv sync failed: ${sync.error}`, "error");
			return;
		}

		state = { layout, ready: true };
		setStatus(ctx);
		ctx.ui.notify(
			`The virtual environment now matches ${layout.pyproject}. Packages that were installed without being declared are gone.`,
			"info",
		);
	};

	pi.registerCommand("uv-env", {
		description: "Create, load, or inspect the shared uv environment for Python scripts",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const head = (parts[0] ?? "").toLowerCase();
			const rest = parts.slice(1);

			if (head === "" || head === "init") {
				await initialize(ctx);
				return;
			}

			if (head === "load") {
				await load(ctx, rest.join(" ").trim() || undefined);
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
			if (existsSync(root)) {
				const lines = [
					`pi-minimal-uv-env found an existing directory at ${root}, but its uv environment has not been created.`,
				];
				if (existsSync(join(root, ".git"))) {
					lines.push("A fresh clone has no .venv/ because it is gitignored.");
				}
				lines.push("Run /uv-env load to adopt it.");
				ctx.ui.notify(lines.join("\n"), "warning");
			} else {
				ctx.ui.notify(
					`pi-minimal-uv-env is installed, but the uv environment at ${root} has not been created.\nRun /uv-env to create it.`,
					"warning",
				);
			}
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
