import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface SubmodelConfig {
	plannerModel?: string;
	executorModel?: string;
}

export interface ConfigReadResult {
	config: SubmodelConfig;
	error?: string;
}

export const CONFIG_PATH = join(getAgentDir(), "pi-submodel.json");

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

export function readSubmodelConfig(): ConfigReadResult {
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

	return {
		config: {
			plannerModel: readString(parsed, "plannerModel"),
			executorModel: readString(parsed, "executorModel"),
		},
	};
}

export function writeSubmodelConfig(config: SubmodelConfig): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
}
