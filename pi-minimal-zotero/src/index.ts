import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatAttachOutcome, formatItemDetail, formatSaveOutcome, formatSearchOutcome } from "./format.ts";
import {
	attachPdf,
	getItem,
	listCollections,
	searchItems,
	saveItem,
	type SearchOutcome,
	type ZoteroItem,
} from "./zotero.ts";

type SearchDetails = {
	query?: string;
	collection?: string;
	count: number;
	total?: number;
	items: { key: string; title: string; itemType: string; year?: string }[];
};

type GetDetails = {
	key: string;
	title: string;
	attachments: number;
	notes: number;
};

type SaveDetails = {
	title: string;
	key?: string;
	existing: boolean;
	collections?: string[];
};

type AttachDetails = {
	parentKey: string;
	parentTitle: string;
	key?: string;
	filename: string;
	existing: boolean;
};

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function summarize(item: ZoteroItem): { key: string; title: string; itemType: string; year?: string } {
	const match = item.data.date ? /\d{4}/.exec(item.data.date) : null;
	return {
		key: item.key,
		title: item.data.title ?? "(untitled)",
		itemType: item.data.itemType,
		year: match ? match[0] : undefined,
	};
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "zotero_search",
		label: "Zotero Search",
		description:
			"Search the local Zotero library. Full-text matching covers titles, creators, and indexed attachment text. Returns one compact line per item; pass a key to zotero_get.",
		promptSnippet: "Search the local Zotero library by text, collection, or tag",
		promptGuidelines: [
			"Use zotero_search to look for background reading in the user's Zotero library before searching the web.",
		],
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Words to match; Zotero searches titles, creators, and attachment text" })),
			collection: Type.Optional(Type.String({ description: "Collection name or key to search within" })),
			tag: Type.Optional(Type.String({ description: "Tag to filter by" })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "Maximum results (default 15)" })),
		}),
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<SearchDetails>> {
			const details: SearchDetails = { query: params.query, collection: params.collection, count: 0, items: [] };
			if (!params.query && !params.collection && !params.tag) {
				return {
					content: [{ type: "text", text: "Provide query, collection, or tag." }],
					details,
					isError: true,
				};
			}

			try {
				const outcome: SearchOutcome = await searchItems(
					{
						query: params.query,
						collection: params.collection,
						tag: params.tag,
						limit: params.limit ?? 15,
					},
					signal,
				);
				return {
					content: [{ type: "text", text: formatSearchOutcome(outcome) }],
					details: {
						query: params.query,
						collection: outcome.collection?.name,
						count: outcome.items.length,
						total: outcome.total,
						items: outcome.items.map(summarize),
					},
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details,
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "zotero_get",
		label: "Zotero Item",
		description:
			"Read one Zotero item by key: metadata, abstract, collections, tags, child notes, and attachment paths. Zotero's attachments: paths are relative to its linked-attachment base directory.",
		promptSnippet: "Read one Zotero item with its abstract, notes, and attachment paths",
		parameters: Type.Object({
			key: Type.String({ description: "Zotero item key, as returned by zotero_search" }),
		}),
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<GetDetails>> {
			const details: GetDetails = { key: params.key, title: "", attachments: 0, notes: 0 };
			try {
				const { item, children } = await getItem(params.key, signal);
				const collectionKeys = item.data.collections ?? [];
				const all = collectionKeys.length > 0 ? await listCollections(signal) : [];
				const collections = all.filter((collection) => collectionKeys.includes(collection.key));
				details.title = item.data.title ?? "(untitled)";
				details.attachments = children.filter((child) => child.data.itemType === "attachment").length;
				details.notes = children.filter((child) => Boolean(child.data.note)).length;
				return {
					content: [{ type: "text", text: formatItemDetail(item, children, collections) }],
					details,
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details,
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "zotero_save",
		label: "Zotero Save",
		description:
			"Save a paper to Zotero from its DOI (Crossref supplies the metadata) or save a page by URL. The item goes to the collection currently selected in Zotero. An item already in the library is reported instead of saved again.",
		promptSnippet: "Save a paper to Zotero by DOI or URL",
		promptGuidelines: [
			"Use zotero_save with a DOI to keep a paper found with web_search; it reports an existing item instead of saving a duplicate.",
		],
		parameters: Type.Object({
			doi: Type.Optional(Type.String({ description: "DOI of the paper, with or without the doi.org prefix" })),
			url: Type.Optional(Type.String({ description: "Page URL to save as a webpage when no DOI exists" })),
			tags: Type.Optional(Type.Array(Type.String(), { description: "Tags to attach to the new item" })),
		}),
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<SaveDetails>> {
			const details: SaveDetails = { title: "", existing: false };
			if (!params.doi && !params.url) {
				return {
					content: [{ type: "text", text: "Provide a doi or a url." }],
					details,
					isError: true,
				};
			}

			try {
				const outcome = await saveItem({ doi: params.doi, url: params.url, tags: params.tags }, signal);
				return {
					content: [{ type: "text", text: formatSaveOutcome(outcome) }],
					details: {
						title: outcome.title,
						key: outcome.key,
						existing: outcome.existing,
						collections: outcome.collections,
					},
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details,
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "zotero_attach_pdf",
		label: "Zotero Attach PDF",
		description:
			"Attach a local PDF file to an existing Zotero item. Requires Zotero 10+ with local API writes; Zotero asks for write access, and choosing Always Allow avoids one prompt per write step.",
		promptSnippet: "Attach a local PDF file to an existing Zotero item",
		promptGuidelines: [
			"After downloading a PDF for an item in the user's Zotero library, use zotero_attach_pdf with the item key and the PDF path to attach it.",
		],
		parameters: Type.Object({
			key: Type.String({ description: "Zotero item key to attach the PDF to, as returned by zotero_search" }),
			path: Type.String({ description: "Local path to the PDF file" }),
			title: Type.Optional(Type.String({ description: "Attachment title (defaults to the file name)" })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AgentToolResult<AttachDetails>> {
			const details: AttachDetails = {
				parentKey: params.key.trim().toUpperCase(),
				parentTitle: "",
				filename: params.path,
				existing: false,
			};
			try {
				const outcome = await attachPdf(
					{ key: params.key, path: params.path, title: params.title, cwd: ctx.cwd },
					signal,
				);
				details.parentKey = outcome.parentKey;
				details.parentTitle = outcome.parentTitle;
				details.key = outcome.key;
				details.filename = outcome.filename;
				details.existing = outcome.existing;
				return {
					content: [{ type: "text", text: formatAttachOutcome(outcome) }],
					details,
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details,
					isError: true,
				};
			}
		},
	});
}
