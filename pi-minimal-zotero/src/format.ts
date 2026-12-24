import type { AttachOutcome, Collection, SearchOutcome, SaveOutcome, ZoteroCreator, ZoteroItem } from "./zotero.ts";

const ABSTRACT_LIMIT = 1200;
const NOTE_LIMIT = 400;
const MAX_NOTES = 5;
const MAX_ATTACHMENTS = 10;

function year(date: string | undefined): string | undefined {
	const match = date ? /\d{4}/.exec(date) : null;
	return match ? match[0] : undefined;
}

function clean(value: string): string {
	return value
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
}

function truncate(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function creatorLabel(creator: ZoteroCreator): string {
	if (creator.lastName && creator.firstName) {
		return `${creator.lastName}, ${creator.firstName}`;
	}
	return creator.lastName ?? creator.name ?? "";
}

function creatorFamilies(creators: ZoteroCreator[] | undefined, max = 3): string | undefined {
	const authors = (creators ?? []).filter((creator) => creator.creatorType === "author");
	const usable = authors.length > 0 ? authors : (creators ?? []);
	const families = usable.map((creator) => creator.lastName ?? creator.name ?? "").filter((name) => name.length > 0);
	if (families.length === 0) {
		return undefined;
	}
	if (families.length <= max) {
		return families.join(", ");
	}
	return `${families.slice(0, max).join(", ")} et al.`;
}

function venue(item: ZoteroItem): string | undefined {
	const { data } = item;
	return data.publicationTitle ?? data.bookTitle ?? data.proceedingsTitle ?? data.publisher;
}

export function formatItemLine(item: ZoteroItem): string {
	const { data } = item;
	const head = [item.key, year(data.date), data.itemType, creatorFamilies(data.creators)].filter(
		(part): part is string => Boolean(part),
	);
	const title = data.title ?? "(untitled)";
	const tail: string[] = [];
	const container = venue(item);
	if (container) {
		tail.push(`[${container}]`);
	}
	if (data.DOI) {
		tail.push(`doi:${data.DOI}`);
	}

	return `${head.join("  ")}  ${title}${tail.length > 0 ? `  ${tail.join("  ")}` : ""}`;
}

export function formatSearchOutcome(outcome: SearchOutcome): string {
	const scope = outcome.collection ? ` in "${outcome.collection.name}"` : "";
	if (outcome.items.length === 0) {
		return `No items found${scope}.`;
	}

	const header = outcome.total && outcome.total > outcome.items.length
		? `${outcome.items.length} of ${outcome.total} matches${scope}:`
		: `${outcome.items.length} matches${scope}:`;
	return [header, ...outcome.items.map((item) => `  ${formatItemLine(item)}`)].join("\n");
}

export function formatItemDetail(item: ZoteroItem, children: ZoteroItem[], collections: Collection[]): string {
	const { data } = item;
	const lines: string[] = [formatItemLine(item)];

	const authors = (data.creators ?? []).filter((creator) => creator.creatorType === "author").map(creatorLabel);
	if (authors.length > 0) {
		lines.push(`Authors: ${authors.join("; ")}`);
	}

	const editors = (data.creators ?? []).filter((creator) => creator.creatorType === "editor").map(creatorLabel);
	if (editors.length > 0) {
		lines.push(`Editors: ${editors.join("; ")}`);
	}

	const volume = data.volume ? [data.volume, data.issue].filter(Boolean).join(" (") + (data.issue ? ")" : "") : undefined;
	const publication = [venue(item), volume, data.pages, year(data.date)]
		.filter((part): part is string => Boolean(part))
		.join(", ");
	if (publication) {
		lines.push(`Published: ${publication}`);
	}
	if (data.url) {
		lines.push(`URL: ${data.url}`);
	}
	if (collections.length > 0) {
		lines.push(`Collections: ${collections.map((collection) => collection.name).join(", ")}`);
	}
	const tags = (data.tags ?? []).map((tag) => tag.tag);
	if (tags.length > 0) {
		lines.push(`Tags: ${tags.join(", ")}`);
	}
	if (data.abstractNote) {
		lines.push(`Abstract: ${truncate(clean(data.abstractNote), ABSTRACT_LIMIT)}`);
	}
	if (data.note) {
		lines.push(`Note: ${truncate(clean(data.note), NOTE_LIMIT)}`);
	}

	const attachments = children.filter((child) => child.data.itemType === "attachment");
	if (attachments.length > 0) {
		lines.push(`Attachments (${attachments.length}):`);
		for (const attachment of attachments.slice(0, MAX_ATTACHMENTS)) {
			const type = attachment.data.contentType ? ` [${attachment.data.contentType}]` : "";
			const path = attachment.data.path ?? attachment.data.filename ?? "";
			lines.push(`  ${attachment.data.title ?? "(untitled)"}${type}  ${path}`);
		}
	}

	const notes = children.filter((child) => child.data.note);
	if (notes.length > 0) {
		lines.push(`Notes (${notes.length}):`);
		for (const note of notes.slice(0, MAX_NOTES)) {
			lines.push(`  ${truncate(clean(note.data.note ?? ""), NOTE_LIMIT)}`);
		}
	}

	return lines.join("\n");
}

export function formatSaveOutcome(outcome: SaveOutcome): string {
	const location = outcome.collections && outcome.collections.length > 0
		? ` in ${outcome.collections.join(", ")}`
		: " (Zotero's currently selected collection)";
	if (outcome.existing) {
		return `Already in the library as ${outcome.key ?? "(unknown key)"}${location}: ${outcome.title}`;
	}
	const key = outcome.key ? ` as ${outcome.key}` : "";
	return `Saved${key}${location}: ${outcome.title}`;
}

export function formatAttachOutcome(outcome: AttachOutcome): string {
	const parent = `${outcome.parentKey} (${outcome.parentTitle})`;
	if (outcome.existing) {
		return `PDF already attached to ${parent} as ${outcome.key ?? "(unknown key)"}: ${outcome.title}`;
	}
	const key = outcome.key ? ` as ${outcome.key}` : "";
	return `Attached PDF${key} to ${parent}: ${outcome.title}`;
}
