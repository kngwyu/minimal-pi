import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	createBashTool,
	createEditTool,
	createReadTool,
	createWriteTool,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import {
	addIdentity,
	agentSocket,
	inspectAgent,
	ownedAgent,
	shutdownAgent,
	startAgent,
} from "./agent.ts";
import {
	CONFIG_PATH,
	findRemote,
	readSshConfig,
	removeRemote,
	setMemo,
	upsertRemote,
	writeSshConfig,
	type SshConfig,
	type SshRemote,
} from "./config.ts";
import { createPathMapper } from "./paths.ts";
import { promptSecret } from "./prompt.ts";
import {
	accessPointName,
	appendAccessPointBlock,
	appendHostControlBlock,
	describeBatchIssues,
	ensureControlDirectory,
	hostControlBlockText,
	hostPatternFor,
	isDeclaredSshConfigHost,
	readSshConfigInfo,
	resolveHostSettings,
	SSH_CONFIG_PATH,
	type SshHostSettings,
} from "./ssh-config.ts";
import {
	createRemoteBashOps,
	createRemoteEditOps,
	createRemoteReadOps,
	createRemoteWriteOps,
	probeRemote,
	resolveRemoteCwd,
	type MultiplexMode,
	type SshTarget,
} from "./ssh.ts";

const STATUS_KEY = "ssh";
const ERROR_WIDGET_KEY = "ssh-error";
const LOCAL_LABEL = "Local";
const ADD_LABEL = "Add new…";
const SUBCOMMANDS = ["off", "status", "list", "agent", "memo", "add", "remove"] as const;

interface ActiveRemote {
	name?: string;
	host: string;
	remoteCwd: string;
	multiplex: MultiplexMode;
	connectTimeout?: number;
	/** Key used for `memos`, normally the resolved host name. */
	memoKey: string;
	/** Effective `user@hostname:port` when it differs from what the user typed. */
	resolved?: string;
}

interface RemoteTarget {
	host: string;
	remoteCwd?: string;
}

type PickerEntry =
	| { kind: "saved"; label: string; name: string }
	| { kind: "host"; label: string; host: string }
	| { kind: "local"; label: string }
	| { kind: "add"; label: string };

let localCwd = process.cwd();
let active: ActiveRemote | null = null;
/** Hosts where the user declined to edit their ssh config during this session. */
const controlMasterDeclined = new Set<string>();

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseRemoteSpec(value: string): RemoteTarget | undefined {
	const spec = value.trim();
	if (!spec || /\s/.test(spec)) return undefined;

	const colon = spec.indexOf(":");
	if (colon === -1) return { host: spec };

	const host = spec.slice(0, colon);
	const remoteCwd = spec.slice(colon + 1);
	if (!host) return undefined;
	return { host, remoteCwd: remoteCwd || undefined };
}

function toTarget(remote: ActiveRemote): SshTarget {
	return {
		host: remote.host,
		multiplex: remote.multiplex,
		connectTimeout: remote.connectTimeout,
	};
}

/**
 * Memos are keyed by the machine, not the alias, so `saion` and `saion-batch`
 * share one note.
 */
function memoKeyFor(host: string, settings: SshHostSettings | undefined): string {
	const hostName = settings?.hostName;
	return hostName && hostName !== "none" ? hostName : hostPatternFor(host);
}

/** Turn a raw ssh failure into text that says what to do next. */
function describeConnectionError(error: unknown, host: string): string {
	const message = describeError(error);
	const lower = message.toLowerCase();

	if (lower.includes("banner exchange") || lower.includes("operation timed out")) {
		return [
			message,
			"",
			`The host did not answer in time. Hosts behind a ProxyCommand or a slow hop need a larger ConnectTimeout in ${SSH_CONFIG_PATH}.`,
		].join("\n");
	}

	if (lower.includes("permission denied")) {
		return [
			message,
			"",
			`No key held by ssh-agent was accepted. Check what is loaded with /ssh agent, or run ssh-add in a terminal.`,
		].join("\n");
	}

	if (lower.includes("host key verification failed")) {
		return [
			message,
			"",
			`The host key for "${host}" is not trusted yet. Connect once from a terminal so ssh can record it.`,
		].join("\n");
	}

	if (lower.includes("could not resolve hostname")) {
		return [
			message,
			"",
			`Check HostName and ProxyCommand for "${host}" in ${SSH_CONFIG_PATH}.`,
		].join("\n");
	}

	return message;
}

/**
 * Make sure ssh-agent can authenticate to the host before any tool needs it.
 *
 * 1. Agent running with identities: nothing to do.
 * 2. Agent running but empty: add the host's keys, asking for a passphrase only
 *    when a key actually needs unlocking.
 * 3. No agent: start a private one for this session, then add keys.
 *
 * Returns false only when the user cancelled or every key failed, so the caller
 * can stop before spawning a doomed connection.
 */
async function prepareAgent(
	ctx: ExtensionContext,
	host: string,
	settings: SshHostSettings | undefined,
): Promise<boolean> {
	let status = await inspectAgent();

	if (status.kind === "missing") {
		const socket = await startAgent();
		if (!socket) {
			ctx.ui.notify("Could not start ssh-agent. SSH will try the key files directly.", "warning");
			return true;
		}
		status = await inspectAgent();
		ctx.ui.notify(`Started an ssh-agent for this session: ${socket}`, "info");
	}

	if (status.kind === "loaded") return true;

	const keys = (settings?.identityFiles ?? []).filter((file) => existsSync(file));
	if (keys.length === 0) {
		ctx.ui.notify(
			`ssh-agent has no identities and no local key files were found for "${host}".`,
			"warning",
		);
		return true;
	}

	if (!ctx.hasUI) {
		ctx.ui.notify("ssh-agent has no identities. Run ssh-add in a terminal first.", "warning");
		return true;
	}

	for (const key of keys) {
		const silent = await addIdentity(key);
		if (silent.ok) {
			ctx.ui.notify(`Added ${basename(key)} to ssh-agent.`, "info");
			return true;
		}

		const passphrase = await promptSecret(
			ctx,
			`Passphrase for ${basename(key)}`,
			`Unlock ${key} for ${host} (kept in ssh-agent only)`,
		);

		if (passphrase === undefined) {
			ctx.ui.notify("Passphrase prompt cancelled. No key was added to ssh-agent.", "warning");
			return false;
		}

		const unlocked = await addIdentity(key, passphrase);
		if (unlocked.ok) {
			ctx.ui.notify(`Added ${basename(key)} to ssh-agent.`, "info");
			return true;
		}

		ctx.ui.notify(
			`Could not add ${basename(key)}: ${unlocked.error ?? "unknown error"}`,
			"warning",
		);
	}

	return false;
}

function describeResolved(
	settings: SshHostSettings | undefined,
	specHost: string,
): string | undefined {
	if (!settings?.hostName) return undefined;

	const port = settings.port && settings.port !== "22" ? `:${settings.port}` : "";
	if (settings.hostName === hostPatternFor(specHost) && !port) return undefined;

	const user = settings.user ? `${settings.user}@` : "";
	return `${user}${settings.hostName}${port}`;
}

function formatTarget(remote: ActiveRemote): string {
	const base = remote.name ? `${remote.name}: ${remote.remoteCwd}` : `${remote.host}:${remote.remoteCwd}`;
	return remote.resolved ? `${base} (${remote.resolved})` : base;
}

function setActiveStatus(ctx: ExtensionContext): void {
	if (!active) {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		return;
	}
	ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("accent", `SSH: ${formatTarget(active)}`));
}

/**
 * Report a failure both as a notification and as a persistent panel below the
 * editor, so the reason does not scroll away while the prompt is redrawn.
 */
function showConnectionError(ctx: ExtensionContext, message: string): void {
	ctx.ui.notify(message, "error");
	if (!ctx.hasUI) return;
	ctx.ui.setWidget(
		ERROR_WIDGET_KEY,
		["", ...message.split("\n").map((line) => ` ${line}`)],
		{ placement: "belowEditor" },
	);
}

function clearConnectionError(ctx: ExtensionContext): void {
	ctx.ui.setWidget(ERROR_WIDGET_KEY, undefined);
}

function disableSsh(ctx: ExtensionContext): void {
	active = null;
	ctx.ui.setStatus(STATUS_KEY, undefined);
	clearConnectionError(ctx);
	ctx.ui.notify("Local mode: SSH disabled.", "info");
}

/**
 * Ask for permission to enable multiplexing in `~/.ssh/config`.
 *
 * Returns the multiplex mode to use for this connection.
 */
async function resolveMultiplexMode(
	ctx: ExtensionContext,
	host: string,
	settings: SshHostSettings | undefined,
): Promise<MultiplexMode> {
	if (settings?.controlMaster) {
		ensureControlDirectory(settings.controlPath);
		return "config";
	}

	if (!settings || !ctx.hasUI || controlMasterDeclined.has(host)) return "override";

	const info = readSshConfigInfo();
	if (!isDeclaredSshConfigHost(info, host)) return "override";

	const pattern = hostPatternFor(host);
	const approved = await ctx.ui.confirm(
		"Add ControlMaster settings?",
		[
			`Host "${pattern}" in ${SSH_CONFIG_PATH} does not enable SSH connection multiplexing.`,
			"",
			`Append this to ${SSH_CONFIG_PATH}?`,
			"",
			hostControlBlockText(pattern).trimEnd(),
			"",
			"Multiplexing reuses one authenticated connection for repeated tool calls.",
		].join("\n"),
	);

	if (!approved) {
		controlMasterDeclined.add(host);
		return "override";
	}

	try {
		appendHostControlBlock(pattern);
	} catch (error) {
		ctx.ui.notify(`Could not update ${SSH_CONFIG_PATH}: ${describeError(error)}`, "error");
		return "override";
	}

	const updated = await resolveHostSettings(host);
	if (updated?.controlMaster) {
		ensureControlDirectory(updated.controlPath);
		ctx.ui.notify(`Added ControlMaster settings for "${pattern}" to ${SSH_CONFIG_PATH}.`, "info");
		return "config";
	}

	controlMasterDeclined.add(host);
	ctx.ui.notify(
		`Added settings for "${pattern}", but SSH still reports multiplexing disabled. Using command-line options instead.`,
		"warning",
	);
	return "override";
}

/** Hosts where the user chose to keep a batch-hostile config during this session. */
const batchIssuesAccepted = new Set<string>();

/**
 * Offer a way out of a host whose config fights non-interactive use.
 *
 * Returns the host to connect to (possibly a new one), or undefined to cancel.
 */
async function offerAccessPoint(
	ctx: ExtensionContext,
	host: string,
	settings: SshHostSettings | undefined,
): Promise<{ host: string; settings?: SshHostSettings } | undefined> {
	if (!settings) return { host, settings };

	const issues = describeBatchIssues(settings);
	if (issues.length === 0 || batchIssuesAccepted.has(host)) return { host, settings };
	if (!ctx.hasUI) return { host, settings };

	const info = readSshConfigInfo();
	if (!isDeclaredSshConfigHost(info, host)) return { host, settings };

	const pattern = hostPatternFor(host);
	const candidate = accessPointName(info, host);
	const createLabel = `Create "${candidate}" without them`;
	const otherLabel = "Use another host";
	const anywayLabel = "Connect anyway";

	const summary = issues.join("; ");
	const title = `"${pattern}" is not batch-safe (${summary}). Use a different host entry?`;
	const choice = await ctx.ui.select(
		title.length > 160 ? `${title.slice(0, 159)}\u2026` : title,
		[createLabel, otherLabel, anywayLabel],
	);

	if (choice === undefined) return undefined;

	if (choice === createLabel) {
		try {
			appendAccessPointBlock(candidate, settings);
		} catch (error) {
			ctx.ui.notify(`Could not update ${SSH_CONFIG_PATH}: ${describeError(error)}`, "error");
			return { host, settings };
		}
		ctx.ui.notify(`Created "${candidate}" in ${SSH_CONFIG_PATH}.`, "info");
		return { host: candidate, settings: await resolveHostSettings(candidate) };
	}

	if (choice === otherLabel) {
		const other = (await ctx.ui.input("Host to use instead", `${pattern}-batch`))?.trim();
		if (!other) return undefined;
		return { host: other, settings: await resolveHostSettings(other) };
	}

	batchIssuesAccepted.add(host);
	return { host, settings };
}

async function connectRemote(
	ctx: ExtensionContext,
	spec: RemoteTarget,
	name?: string,
): Promise<ActiveRemote | undefined> {
	let host = spec.host;
	let settings = await resolveHostSettings(host);

	const chosen = await offerAccessPoint(ctx, host, settings);
	if (!chosen) {
		ctx.ui.notify("Connection cancelled.", "info");
		return undefined;
	}

	if (chosen.host !== host) {
		host = chosen.host;
		settings = chosen.settings ?? (await resolveHostSettings(host));
	}

	const connectTimeout = settings?.connectTimeout;

	if (!(await prepareAgent(ctx, host, settings))) return undefined;

	// Probe before asking about config changes, so an unreachable host never
	// triggers a prompt. The probe uses the mode the config already implies.
	const probeMode: MultiplexMode = settings?.controlMaster ? "config" : "override";
	try {
		await probeRemote({ host, multiplex: probeMode, connectTimeout });
	} catch (error) {
		showConnectionError(
			ctx,
			`Could not connect to ${host}:\n${describeConnectionError(error, host)}`,
		);
		return undefined;
	}

	const multiplex = await resolveMultiplexMode(ctx, host, settings);
	const target: SshTarget = { host, multiplex, connectTimeout };

	try {
		const remoteCwd = spec.remoteCwd ?? (await resolveRemoteCwd(target));
		const connected: ActiveRemote = {
			name,
			host,
			remoteCwd,
			multiplex,
			connectTimeout,
			memoKey: memoKeyFor(host, settings),
			resolved: describeResolved(settings, host),
		};
		active = connected;
		setActiveStatus(ctx);
		clearConnectionError(ctx);
		ctx.ui.notify(`SSH mode: ${formatTarget(connected)}`, "info");
		return connected;
	} catch (error) {
		showConnectionError(
			ctx,
			`Connected, but could not read the remote working directory on ${host}:\n${describeConnectionError(error, host)}`,
		);
		return undefined;
	}
}

function saveRemote(ctx: ExtensionContext, remote: SshRemote, makeDefault: boolean): boolean {
	const result = readSshConfig();
	if (result.error) {
		ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
	}

	const next = upsertRemote(result.config, remote);
	const config = makeDefault ? { ...next, defaultRemote: remote.name } : next;
	try {
		writeSshConfig(config);
		ctx.ui.notify(`Saved SSH remote "${remote.name}".`, "info");
		return true;
	} catch (error) {
		ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
		return false;
	}
}

function rememberDefault(ctx: ExtensionContext, name: string): void {
	const result = readSshConfig();
	if (result.error || result.config.defaultRemote === name) return;
	if (!result.config.remotes.some((remote) => remote.name === name)) return;

	try {
		writeSshConfig({ ...result.config, defaultRemote: name });
	} catch (error) {
		ctx.ui.notify(`Could not remember "${name}" as the default: ${describeError(error)}`, "warning");
	}
}

function orderRemotes(config: SshConfig): SshRemote[] {
	const remotes = [...config.remotes];
	if (!config.defaultRemote) return remotes;

	const index = remotes.findIndex((remote) => remote.name === config.defaultRemote);
	if (index > 0) {
		const [defaultRemote] = remotes.splice(index, 1);
		if (defaultRemote) remotes.unshift(defaultRemote);
	}
	return remotes;
}

async function promptAndConnect(
	ctx: ExtensionCommandContext,
	title: string,
	placeholder: string,
	nameHint: string,
): Promise<void> {
	const spec = await ctx.ui.input(title, placeholder);
	if (spec === undefined || !spec.trim()) return;

	const target = parseRemoteSpec(spec);
	if (!target) {
		ctx.ui.notify(`Invalid SSH remote: "${spec}". Use user@host[:path].`, "error");
		return;
	}

	const name = await ctx.ui.input(`Name for ${target.host} (optional)`, nameHint);
	const remoteName = name?.trim();
	const connected = await connectRemote(ctx, target, remoteName || undefined);
	if (connected && remoteName) {
		saveRemote(ctx, { name: remoteName, host: connected.host, remoteCwd: connected.remoteCwd }, true);
	}
}

function buildPickerEntries(config: SshConfig, configHosts: string[]): PickerEntry[] {
	const remotes = orderRemotes(config);
	const savedNames = new Set(remotes.map((remote) => remote.name));

	const entries: PickerEntry[] = [
		...remotes.map((remote): PickerEntry => ({ kind: "saved", label: remote.name, name: remote.name })),
		...configHosts
			.filter((host) => !savedNames.has(host))
			.map((host): PickerEntry => ({ kind: "host", label: `${host} (ssh config)`, host })),
		{ kind: "local", label: LOCAL_LABEL },
		{ kind: "add", label: ADD_LABEL },
	];

	return entries;
}

async function runInteractive(ctx: ExtensionCommandContext): Promise<void> {
	if (!ctx.hasUI) {
		ctx.ui.notify("/ssh needs an interactive UI.", "error");
		return;
	}

	const result = readSshConfig();
	if (result.error) {
		ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
	}

	const info = readSshConfigInfo();
	if (info.error) {
		ctx.ui.notify(`Could not read ${SSH_CONFIG_PATH}: ${info.error}`, "warning");
	}

	const entries = buildPickerEntries(result.config, info.hosts);
	if (entries.length === 2) {
		await promptAndConnect(ctx, "SSH remote (user@host[:path] or ssh config host)", "user@host", "dev");
		return;
	}

	const selected = await ctx.ui.select(
		"SSH remote",
		entries.map((entry) => entry.label),
	);
	if (selected === undefined) return;

	const entry = entries.find((item) => item.label === selected);
	if (!entry) return;

	if (entry.kind === "local") {
		disableSsh(ctx);
		return;
	}

	if (entry.kind === "add") {
		await promptAndConnect(ctx, "SSH remote (user@host[:path] or ssh config host)", "user@host", "dev");
		return;
	}

	if (entry.kind === "host") {
		await connectRemote(ctx, { host: entry.host });
		return;
	}

	const remote = findRemote(result.config, entry.name);
	if (!remote) {
		ctx.ui.notify(`Unknown saved remote: "${entry.name}".`, "error");
		return;
	}

	const connected = await connectRemote(
		ctx,
		{ host: remote.host, remoteCwd: remote.remoteCwd },
		remote.name,
	);
	if (connected) rememberDefault(ctx, remote.name);
}

function listRemotes(ctx: ExtensionContext): void {
	const result = readSshConfig();
	if (result.error) {
		ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
	}

	const info = readSshConfigInfo();
	if (info.error) {
		ctx.ui.notify(`Could not read ${SSH_CONFIG_PATH}: ${info.error}`, "warning");
	}

	const sections: string[] = [];

	if (result.config.remotes.length === 0) {
		sections.push("No saved remotes.");
	} else {
		const lines = result.config.remotes.map((remote) => {
			const marker = remote.name === result.config.defaultRemote ? "*" : "-";
			const target = remote.remoteCwd ? `${remote.host}:${remote.remoteCwd}` : remote.host;
			return `${marker} ${remote.name}: ${target}`;
		});
		sections.push(`Saved remotes:\n${lines.join("\n")}`);
	}

	if (info.hosts.length === 0) {
		sections.push(`No hosts found in ${SSH_CONFIG_PATH}.`);
	} else {
		sections.push(`Hosts in ${SSH_CONFIG_PATH}:\n${info.hosts.map((host) => `- ${host}`).join("\n")}`);
	}

	const memoKeys = Object.keys(result.config.memos);
	if (memoKeys.length > 0) {
		sections.push(`Notes:\n${memoKeys.map((key) => `- ${key}`).join("\n")}`);
	}

	ctx.ui.notify(sections.join("\n\n"), "info");
}

function showStatus(ctx: ExtensionContext): void {
	if (!active) {
		ctx.ui.notify("Local mode: no SSH remote.", "info");
		return;
	}
	const transport = active.multiplex === "config" ? "multiplexed via ssh config" : "command-line multiplexing";
	const timeout = active.connectTimeout ? `, ConnectTimeout ${active.connectTimeout}s` : "";
	ctx.ui.notify(`SSH mode: ${formatTarget(active)} (${transport}${timeout})`, "info");
}

function memoFor(key: string): string | undefined {
	return readSshConfig().config.memos[key];
}

function formatMemo(key: string, text: string | undefined): string {
	return text ? `Notes for ${key}:\n\n${text}` : `No notes saved for ${key}.`;
}

/** `/ssh memo [show|clear|<host>]` — notes injected while the host is active. */
async function handleMemo(args: string[], ctx: ExtensionCommandContext): Promise<void> {
	const sub = args[0]?.toLowerCase();
	const key = await memoKeyForArgs(args, sub, ctx);
	if (!key) return;

	if (sub === "show") {
		ctx.ui.notify(formatMemo(key, memoFor(key)), "info");
		return;
	}

	if (sub === "clear") {
		const result = readSshConfig();
		try {
			writeSshConfig(setMemo(result.config, key, ""));
			ctx.ui.notify(`Cleared notes for ${key}.`, "info");
		} catch (error) {
			ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
		}
		return;
	}

	if (!ctx.hasUI) {
		ctx.ui.notify("Editing notes needs an interactive UI.", "error");
		return;
	}

	const edited = await ctx.ui.editor(`Notes for ${key} (sent to the model while connected)`, memoFor(key) ?? "");
	if (edited === undefined) return;

	const result = readSshConfig();
	try {
		writeSshConfig(setMemo(result.config, key, edited));
		ctx.ui.notify(edited.trim() ? `Saved notes for ${key}.` : `Cleared notes for ${key}.`, "info");
	} catch (error) {
		ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
	}
}

async function memoKeyForArgs(
	args: string[],
	sub: string | undefined,
	ctx: ExtensionCommandContext,
): Promise<string | undefined> {
	if (!sub || sub === "show" || sub === "clear") {
		if (!active) {
			ctx.ui.notify("No active SSH host. Use /ssh memo <host> to write notes for a host.", "error");
			return undefined;
		}
		return active.memoKey;
	}

	const host = args.join(" ");
	return memoKeyFor(host, await resolveHostSettings(host));
}

async function showAgent(ctx: ExtensionContext): Promise<void> {
	const status = await inspectAgent();
	const lines: string[] = [];

	lines.push(`SSH_AUTH_SOCK: ${agentSocket() ?? "<unset>"}`);
	lines.push(
		status.kind === "loaded"
			? "ssh-agent: running, identities loaded"
			: status.kind === "empty"
				? "ssh-agent: running, no identities loaded"
				: "ssh-agent: not reachable",
	);

	for (const identity of status.identities) lines.push(`  ${identity}`);

	const owned = ownedAgent();
	if (owned) lines.push(`Started by this session: ${owned}`);
	if (active) lines.push(`Host in use: ${active.host}`);

	ctx.ui.notify(lines.join("\n"), status.kind === "loaded" ? "info" : "warning");
}

function usage(): string {
	return [
		"Usage:",
		"/ssh                         choose a remote interactively",
		"/ssh <name|host|user@host[:path]> connect now (host from ssh config works)",
		"/ssh off                     return to local mode",
		"/ssh status                  show the current mode",
		"/ssh list                    list saved and ssh config remotes",
		"/ssh agent                   show ssh-agent status and loaded keys",
		"/ssh memo                    edit notes for the current host",
		"/ssh memo show               print the notes",
		"/ssh memo clear              delete the notes",
		"/ssh memo <host>             edit notes for a host while disconnected",
		"/ssh add <name> <remote>     save a remote",
		"/ssh remove <name>           delete a saved remote",
	].join("\n");
}

function argumentCompletions(prefix: string): AutocompleteItem[] | null {
	const trimmed = prefix.trim();
	const items: AutocompleteItem[] = [];

	const push = (value: string, description: string): void => {
		if (!value.startsWith(trimmed)) return;
		if (items.some((item) => item.value === value)) return;
		items.push({ value, label: value, description });
	};

	for (const subcommand of SUBCOMMANDS) push(subcommand, "command");

	for (const remote of readSshConfig().config.remotes) {
		push(remote.name, `saved (${remote.host})`);
	}

	for (const host of readSshConfigInfo().hosts) {
		push(host, `ssh config`);
	}

	return items.length > 0 ? items : null;
}

export default function (pi: ExtensionAPI): void {
	pi.registerFlag("ssh", {
		description: "SSH remote: name, ssh config host, or user@host[:path]",
		type: "string",
	});

	pi.registerCommand("ssh", {
		description: "Connect pi tools to a remote SSH server",
		getArgumentCompletions: argumentCompletions,
		handler: async (args, ctx) => {
			const input = args.trim();
			if (!input) {
				await runInteractive(ctx);
				return;
			}

			const parts = input.split(/\s+/);
			const head = (parts[0] ?? "").toLowerCase();
			const rest = parts.slice(1);

			if (head === "off" || head === "local") {
				disableSsh(ctx);
				return;
			}

			if (head === "status") {
				showStatus(ctx);
				return;
			}

			if (head === "list") {
				listRemotes(ctx);
				return;
			}

			if (head === "agent") {
				await showAgent(ctx);
				return;
			}

			if (head === "memo") {
				await handleMemo(rest, ctx);
				return;
			}

			if (head === "add") {
				if (rest.length < 2) {
					ctx.ui.notify(`Usage: /ssh add <name> <user@host[:path]>\n\n${usage()}`, "error");
					return;
				}
				const name = rest[0] ?? "";
				const target = parseRemoteSpec(rest.slice(1).join(" "));
				if (!name || !target) {
					ctx.ui.notify("Invalid SSH remote. Use user@host[:path].", "error");
					return;
				}
				saveRemote(ctx, { name, host: target.host, remoteCwd: target.remoteCwd }, false);
				return;
			}

			if (head === "remove") {
				if (rest.length !== 1) {
					ctx.ui.notify("Usage: /ssh remove <name>", "error");
					return;
				}
				const name = rest[0] ?? "";
				const result = readSshConfig();
				if (result.error) {
					ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
				}
				if (!findRemote(result.config, name)) {
					ctx.ui.notify(`No saved remote named "${name}".`, "warning");
					return;
				}
				try {
					writeSshConfig(removeRemote(result.config, name));
					ctx.ui.notify(`Removed SSH remote "${name}".`, "info");
				} catch (error) {
					ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
				}
				return;
			}

			const saved = findRemote(readSshConfig().config, input);
			if (saved) {
				const connected = await connectRemote(
					ctx,
					{ host: saved.host, remoteCwd: saved.remoteCwd },
					saved.name,
				);
				if (connected) rememberDefault(ctx, saved.name);
				return;
			}

			const target = parseRemoteSpec(input);
			if (target) {
				await connectRemote(ctx, target);
				return;
			}

			ctx.ui.notify(usage(), "error");
		},
	});

	const localRead = createReadTool(localCwd);
	const localWrite = createWriteTool(localCwd);
	const localEdit = createEditTool(localCwd);
	const localBash = createBashTool(localCwd);

	pi.registerTool({
		...localRead,
		async execute(id, params, signal, onUpdate, ctx) {
			localCwd = ctx.cwd;
			if (!active) {
				return createReadTool(localCwd).execute(id, params, signal, onUpdate);
			}
			const target = toTarget(active);
			const tool = createReadTool(localCwd, {
				operations: createRemoteReadOps(target, createPathMapper(localCwd, active.remoteCwd)),
			});
			return tool.execute(id, params, signal, onUpdate);
		},
	});

	pi.registerTool({
		...localWrite,
		async execute(id, params, signal, onUpdate, ctx) {
			localCwd = ctx.cwd;
			if (!active) {
				return createWriteTool(localCwd).execute(id, params, signal, onUpdate);
			}
			const target = toTarget(active);
			const tool = createWriteTool(localCwd, {
				operations: createRemoteWriteOps(target, createPathMapper(localCwd, active.remoteCwd)),
			});
			return tool.execute(id, params, signal, onUpdate);
		},
	});

	pi.registerTool({
		...localEdit,
		async execute(id, params, signal, onUpdate, ctx) {
			localCwd = ctx.cwd;
			if (!active) {
				return createEditTool(localCwd).execute(id, params, signal, onUpdate);
			}
			const target = toTarget(active);
			const tool = createEditTool(localCwd, {
				operations: createRemoteEditOps(target, createPathMapper(localCwd, active.remoteCwd)),
			});
			return tool.execute(id, params, signal, onUpdate);
		},
	});

	pi.registerTool({
		...localBash,
		async execute(id, params, signal, onUpdate, ctx) {
			localCwd = ctx.cwd;
			if (!active) {
				return createBashTool(localCwd).execute(id, params, signal, onUpdate);
			}
			const target = toTarget(active);
			const tool = createBashTool(localCwd, {
				operations: createRemoteBashOps(target, createPathMapper(localCwd, active.remoteCwd)),
			});
			return tool.execute(id, params, signal, onUpdate);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		localCwd = ctx.cwd;

		const flag = pi.getFlag("ssh");
		if (typeof flag !== "string" || !flag.trim()) {
			if (active) setActiveStatus(ctx);
			return;
		}

		const spec = flag.trim();
		const result = readSshConfig();
		if (result.error) {
			ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${result.error}`, "warning");
		}

		const saved = findRemote(result.config, spec);
		if (saved) {
			const connected = await connectRemote(
				ctx,
				{ host: saved.host, remoteCwd: saved.remoteCwd },
				saved.name,
			);
			if (connected) rememberDefault(ctx, saved.name);
			return;
		}

		const target = parseRemoteSpec(spec);
		if (!target) {
			ctx.ui.notify(`Invalid --ssh value: "${spec}". Use user@host[:path].`, "error");
			return;
		}
		await connectRemote(ctx, target);
	});

	pi.on("user_bash", () => {
		if (!active) return;
		return {
			operations: createRemoteBashOps(
				toTarget(active),
				createPathMapper(localCwd, active.remoteCwd),
			),
		};
	});

	pi.on("before_agent_start", (event) => {
		if (!active) return;

		const local = localCwd.replace(/\\/g, "/");
		const remoteLabel = `${active.remoteCwd} (via SSH: ${active.host})`;
		const line = `Current working directory: ${local}`;
		const cwdSection = `<cwd>\n${local}\n</cwd>`;

		let systemPrompt = event.systemPrompt;

		if (systemPrompt.includes(line)) {
			systemPrompt = systemPrompt.replace(line, () => `Current working directory: ${remoteLabel}`);
		} else if (systemPrompt.includes(cwdSection)) {
			systemPrompt = systemPrompt.replace(cwdSection, () => `<cwd>\n${remoteLabel}\n</cwd>`);
		} else if (!systemPrompt.includes(remoteLabel) && !systemPrompt.includes("<ssh>")) {
			systemPrompt = `${systemPrompt}\n\n<ssh>\nFiles and commands run over SSH on ${active.host} in ${active.remoteCwd}.\n</ssh>`;
		}

		const notes = memoFor(active.memoKey);
		if (notes) systemPrompt = `${systemPrompt}\n\n<remote-notes>\n${notes}\n</remote-notes>`;

		return { systemPrompt };
	});

	pi.on("session_shutdown", (_event, ctx) => {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		ctx.ui.setWidget(ERROR_WIDGET_KEY, undefined);
		shutdownAgent();
	});
}
