import type {
	AgentToolResult,
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	CONFIG_PATH,
	DEFAULT_PROVIDER,
	isProviderId,
	providerIds,
	readWebSearchConfig,
	selectProvider,
	writeWebSearchConfig,
} from "./config.ts";
import { WebToolError, type WebProvider, type WebSearchResult } from "./provider.ts";

const SEARCH_SNIPPET_LIMIT = 800;
const FETCH_CONTENT_LIMIT = 24000;

type SearchDetails = { query: string; count: number; provider: string };
type FetchDetails = { url: string; title: string; truncated: boolean; provider: string };

function describeError(error: unknown): string {
	if (error instanceof WebToolError) {
		return error.message;
	}
	if (error instanceof Error) {
		return error.name === "AbortError" ? "Request cancelled." : error.message;
	}
	return String(error);
}

/** Provider chosen by the config file; a broken file is reported instead of silently ignored. */
function activeProvider(): WebProvider {
	const result = readWebSearchConfig();
	if (result.error) {
		throw new WebToolError(`Could not read ${CONFIG_PATH}: ${result.error}`);
	}
	return selectProvider(result.config.provider);
}

function usage(): string {
	return [
		"Usage:",
		`/websearch                  show the provider (${providerIds().join(" or ")}) and its key status`,
		"/websearch use <provider>   switch provider and save the choice",
	].join("\n");
}

function formatResults(results: WebSearchResult[]): string {
	if (results.length === 0) {
		return "No results.";
	}

	return results
		.map((result, index) => {
			const snippet = result.content.length > SEARCH_SNIPPET_LIMIT
				? `${result.content.slice(0, SEARCH_SNIPPET_LIMIT)}…`
				: result.content;
			return [`${index + 1}. ${result.title}`, result.url, snippet].filter((line) => line.length > 0).join("\n");
		})
		.join("\n\n");
}

async function showStatus(ctx: ExtensionCommandContext): Promise<void> {
	const result = readWebSearchConfig();
	const provider = selectProvider(result.config.provider);
	const lines: string[] = [
		`Provider: ${provider.id}${result.config.provider === DEFAULT_PROVIDER ? " (default)" : ""}`,
		`Config: ${CONFIG_PATH}`,
	];

	if (result.error) {
		lines.push(`Config error: ${result.error}`);
	}

	try {
		await provider.resolveApiKey(ctx);
		lines.push("Key: found");
	} catch (error) {
		lines.push(`Key: missing (${describeError(error)})`);
	}

	ctx.ui.notify(lines.join("\n"), result.error ? "warning" : "info");
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description: "Search the web. Returns titles, URLs, and content snippets.",
		promptSnippet: "Search the web; returns titles, URLs, and snippets",
		promptGuidelines: [
			"Use web_search when the answer needs information from outside the repository, then web_fetch a result URL when snippets are not enough.",
		],
		parameters: Type.Object({
			query: Type.String({ description: "Search query" }),
			max_results: Type.Optional(
				Type.Integer({ minimum: 1, maximum: 10, description: "Number of results to return (default 5, maximum 10)" }),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AgentToolResult<SearchDetails>> {
			let provider: WebProvider | undefined;
			try {
				provider = activeProvider();
				const apiKey = await provider.resolveApiKey(ctx);
				const results = await provider.search(params.query, params.max_results ?? 5, apiKey, signal);
				return {
					content: [{ type: "text", text: formatResults(results) }],
					details: { query: params.query, count: results.length, provider: provider.id },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details: { query: params.query, count: 0, provider: provider?.id ?? "unknown" },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "web_fetch",
		label: "Web Fetch",
		description: "Fetch a web page as Markdown text. Returns the title, content, and links.",
		promptSnippet: "Fetch a web page's text content",
		parameters: Type.Object({
			url: Type.String({ description: "Absolute URL to fetch" }),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AgentToolResult<FetchDetails>> {
			let provider: WebProvider | undefined;
			try {
				provider = activeProvider();
				const apiKey = await provider.resolveApiKey(ctx);
				const page = await provider.fetchPage(params.url, apiKey, signal);
				const truncated = page.content.length > FETCH_CONTENT_LIMIT;
				const content = truncated ? `${page.content.slice(0, FETCH_CONTENT_LIMIT)}\n\n[content truncated]` : page.content;
				const links = page.links.length > 0 ? `\n\nLinks:\n${page.links.join("\n")}` : "";
				const text = [`# ${page.title}`, params.url, content].filter((line) => line.length > 0).join("\n\n") + links;

				return {
					content: [{ type: "text", text }],
					details: { url: params.url, title: page.title, truncated, provider: provider.id },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details: { url: params.url, title: "", truncated: false, provider: provider?.id ?? "unknown" },
					isError: true,
				};
			}
		},
	});

	pi.registerCommand("websearch", {
		description: "Show or switch the provider behind web_search and web_fetch",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const head = (parts[0] ?? "").toLowerCase();

			if (head === "" || head === "status") {
				await showStatus(ctx);
				return;
			}

			if (head === "use") {
				const id = (parts[1] ?? "").trim().toLowerCase();
				if (!isProviderId(id)) {
					ctx.ui.notify(`Unknown provider "${id}".\n\n${usage()}`, "error");
					return;
				}

				try {
					writeWebSearchConfig({ provider: id });
				} catch (error) {
					ctx.ui.notify(`Could not write ${CONFIG_PATH}: ${describeError(error)}`, "error");
					return;
				}

				ctx.ui.notify(`web_search and web_fetch now use ${id}.\nSaved to ${CONFIG_PATH}.`, "info");
				return;
			}

			ctx.ui.notify(usage(), "error");
		},
	});
}
