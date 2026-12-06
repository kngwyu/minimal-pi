import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { deepseekProvider } from "./deepseek.ts";
import { ollamaProvider } from "./ollama.ts";
import type { WebProvider, WebProviderId } from "./provider.ts";

export const CONFIG_PATH = join(getAgentDir(), "pi-minimal-websearch.json");

/** Ollama stays the default so an existing installation keeps working unchanged. */
export const DEFAULT_PROVIDER: WebProviderId = "ollama";

const PROVIDERS: Record<WebProviderId, WebProvider> = {
	ollama: ollamaProvider,
	deepseek: deepseekProvider,
};

export function providerIds(): WebProviderId[] {
	return ["ollama", "deepseek"];
}

export function isProviderId(value: string): value is WebProviderId {
	return (providerIds() as string[]).includes(value);
}

export function selectProvider(id: WebProviderId): WebProvider {
	return PROVIDERS[id];
}

export interface WebSearchConfig {
	provider: WebProviderId;
}

export interface ConfigReadResult {
	config: WebSearchConfig;
	error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

export function readWebSearchConfig(): ConfigReadResult {
	let text: string;

	try {
		text = readFileSync(CONFIG_PATH, "utf8");
	} catch (error) {
		if (isNodeError(error) && error.code === "ENOENT") {
			return { config: { provider: DEFAULT_PROVIDER } };
		}
		return { config: { provider: DEFAULT_PROVIDER }, error: error instanceof Error ? error.message : String(error) };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { config: { provider: DEFAULT_PROVIDER }, error: error instanceof Error ? error.message : String(error) };
	}

	if (!isRecord(parsed)) {
		return { config: { provider: DEFAULT_PROVIDER }, error: "Expected a JSON object." };
	}

	const provider = parsed.provider;
	if (provider === undefined) return { config: { provider: DEFAULT_PROVIDER } };
	const id = typeof provider === "string" ? provider.trim() : "";
	if (!isProviderId(id)) {
		return {
			config: { provider: DEFAULT_PROVIDER },
			error: `Expected provider to be one of: ${providerIds().join(", ")}.`,
		};
	}

	return { config: { provider: id } };
}

export function writeWebSearchConfig(config: WebSearchConfig): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, `${JSON.stringify({ provider: config.provider }, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
}
