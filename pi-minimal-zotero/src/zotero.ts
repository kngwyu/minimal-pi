import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const BASE_URL = "http://127.0.0.1:23119";
const LIBRARY_URL = `${BASE_URL}/api/users/0`;
const CONFIG_PATH = join(getAgentDir(), "pi-minimal-zotero.json");
const LOCAL_TIMEOUT_MS = 15000;
const AUTHORIZE_TIMEOUT_MS = 120000;
const UPLOAD_TIMEOUT_MS = 120000;
const CONNECTOR_TIMEOUT_MS = 30000;
const CROSSREF_TIMEOUT_MS = 15000;
const PAGE_TIMEOUT_MS = 10000;
const ITEM_KEY_PATTERN = /^[A-Z0-9]{8}$/;

const NOT_RUNNING_MESSAGE =
	`Cannot reach Zotero at ${BASE_URL}. Start Zotero and enable "Allow other applications on this computer to communicate with Zotero" in Settings → Advanced.`;

export class ZoteroError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ZoteroError";
	}
}

export type ZoteroCreator = {
	creatorType: string;
	firstName?: string;
	lastName?: string;
	name?: string;
};

export type ZoteroItemData = {
	itemType: string;
	title?: string;
	creators?: ZoteroCreator[];
	date?: string;
	DOI?: string;
	url?: string;
	publicationTitle?: string;
	bookTitle?: string;
	proceedingsTitle?: string;
	publisher?: string;
	volume?: string;
	issue?: string;
	pages?: string;
	abstractNote?: string;
	tags?: { tag: string }[];
	collections?: string[];
	path?: string;
	contentType?: string;
	note?: string;
	filename?: string;
	md5?: string;
	linkMode?: string;
	parentItem?: string;
};

export type ZoteroItem = {
	key: string;
	version: number;
	data: ZoteroItemData;
};

export type Collection = {
	key: string;
	name: string;
};

export type SearchOptions = {
	query?: string;
	collection?: string;
	tag?: string;
	limit: number;
};

export type SearchOutcome = {
	items: ZoteroItem[];
	total?: number;
	collection?: Collection;
};

export type SaveRequest = {
	doi?: string;
	url?: string;
	tags?: string[];
};

export type SaveOutcome = {
	title: string;
	key?: string;
	collections?: string[];
	existing: boolean;
};

export type AttachPdfRequest = {
	key: string;
	path: string;
	title?: string;
	cwd: string;
};

export type AttachOutcome = {
	parentKey: string;
	parentTitle: string;
	key?: string;
	title: string;
	filename: string;
	existing: boolean;
};

type CrossrefAuthor = {
	given?: string;
	family?: string;
	name?: string;
};

type CrossrefWork = {
	type?: string;
	title?: string[];
	"container-title"?: string[];
	author?: CrossrefAuthor[];
	editor?: CrossrefAuthor[];
	issued?: { "date-parts"?: number[][] };
	volume?: string;
	issue?: string;
	page?: string;
	"article-number"?: string;
	DOI?: string;
	URL?: string;
	abstract?: string;
	ISSN?: string[];
	ISBN?: string[];
	publisher?: string;
	"publisher-location"?: string;
	language?: string;
};

/** Crossref `type` values mapped to the Zotero item type that holds the same metadata. */
const CROSSREF_ITEM_TYPES: Record<string, string> = {
	"book": "book",
	"book-chapter": "bookSection",
	"dataset": "dataset",
	"dissertation": "thesis",
	"edited-book": "book",
	"journal-article": "journalArticle",
	"monograph": "book",
	"posted-content": "preprint",
	"proceedings-article": "conferencePaper",
	"reference-book": "book",
	"reference-entry": "encyclopediaArticle",
	"report": "report",
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function asItems(body: unknown): ZoteroItem[] {
	if (!Array.isArray(body)) {
		return [];
	}

	return body.filter((entry): entry is ZoteroItem => isRecord(entry) && typeof entry.key === "string" && isRecord(entry.data));
}

function asCollection(entry: unknown): Collection | undefined {
	if (!isRecord(entry) || typeof entry.key !== "string" || !isRecord(entry.data) || typeof entry.data.name !== "string") {
		return undefined;
	}

	return { key: entry.key, name: entry.data.name };
}

async function errorText(response: Response): Promise<string> {
	try {
		const text = (await response.text()).trim();
		return text.length > 0 ? text.slice(0, 300) : response.statusText;
	} catch {
		return response.statusText;
	}
}

async function send(url: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number): Promise<Response> {
	const timeout = AbortSignal.timeout(timeoutMs);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		return await fetch(url, { ...init, signal: combined });
	} catch (error) {
		if (signal?.aborted) {
			throw new ZoteroError("Request cancelled.");
		}
		if (timeout.aborted) {
			throw new ZoteroError(`${url} did not respond within ${Math.round(timeoutMs / 1000)}s.`);
		}
		if (url.startsWith(BASE_URL)) {
			throw new ZoteroError(NOT_RUNNING_MESSAGE);
		}
		throw new ZoteroError(`Cannot reach ${url}: ${describeError(error)}`);
	}
}

async function localGet(path: string, signal?: AbortSignal): Promise<{ body: unknown; total?: number; serverID?: string }> {
	const response = await send(`${LIBRARY_URL}${path}`, { headers: { Accept: "application/json" } }, signal, LOCAL_TIMEOUT_MS);
	if (!response.ok) {
		throw new ZoteroError(`Zotero returned ${response.status} for ${path}: ${await errorText(response)}`);
	}

	const total = Number.parseInt(response.headers.get("Total-Results") ?? "", 10);
	const serverID = response.headers.get("Zotero-Server-ID") ?? undefined;
	const body: unknown = await response.json();
	return { body, total: Number.isFinite(total) ? total : undefined, serverID };
}

export async function listCollections(signal?: AbortSignal): Promise<Collection[]> {
	const { body } = await localGet("/collections?format=json&limit=100", signal);
	if (!Array.isArray(body)) {
		return [];
	}

	return body.map(asCollection).filter((collection): collection is Collection => collection !== undefined);
}

export async function resolveCollection(spec: string, signal?: AbortSignal): Promise<Collection> {
	const trimmed = spec.trim();
	const upper = trimmed.toUpperCase();
	if (ITEM_KEY_PATTERN.test(upper)) {
		try {
			const { body } = await localGet(`/collections/${upper}?format=json`, signal);
			const collection = asCollection(body);
			if (collection) {
				return collection;
			}
		} catch (error) {
			if (!(error instanceof ZoteroError) || !error.message.includes("404")) {
				throw error;
			}
		}
	}

	const collections = await listCollections(signal);
	const wanted = trimmed.toLowerCase();
	const exact = collections.find((collection) => collection.name.toLowerCase() === wanted);
	if (exact) {
		return exact;
	}
	const prefixed = collections.find((collection) => collection.name.toLowerCase().startsWith(wanted));
	if (prefixed) {
		return prefixed;
	}
	throw new ZoteroError(`No Zotero collection matches "${spec}".`);
}

export async function searchItems(options: SearchOptions, signal?: AbortSignal): Promise<SearchOutcome> {
	const collection = options.collection ? await resolveCollection(options.collection, signal) : undefined;
	const params = new URLSearchParams({
		format: "json",
		limit: String(Math.min(Math.max(options.limit, 1), 50)),
		itemType: "-attachment",
	});
	if (options.query) {
		params.set("q", options.query);
		params.set("qmode", "everything");
	}
	if (options.tag) {
		params.set("tag", options.tag);
	}

	const path = collection ? `/collections/${collection.key}/items?${params}` : `/items?${params}`;
	const { body, total } = await localGet(path, signal);
	const items = asItems(body).filter((item) => item.data.itemType !== "note" && item.data.itemType !== "attachment");
	return { items, total, collection };
}

export async function getItem(
	key: string,
	signal?: AbortSignal,
): Promise<{ item: ZoteroItem; children: ZoteroItem[]; serverID?: string }> {
	const normalized = key.trim().toUpperCase();
	if (!ITEM_KEY_PATTERN.test(normalized)) {
		throw new ZoteroError(`"${key}" is not a Zotero item key; expected eight letters or digits.`);
	}

	const { body, serverID } = await localGet(`/items/${normalized}?format=json`, signal);
	if (!isRecord(body) || typeof body.key !== "string" || !isRecord(body.data)) {
		throw new ZoteroError(`Zotero returned no item for key ${normalized}.`);
	}
	const item: ZoteroItem = {
		key: body.key,
		version: typeof body.version === "number" ? body.version : 0,
		data: body.data as ZoteroItemData,
	};

	const { body: childrenBody } = await localGet(`/items/${normalized}/children?format=json`, signal);
	return { item, children: asItems(childrenBody), serverID };
}

export function normalizeDoi(input: string): string {
	return input
		.trim()
		.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
		.replace(/^doi:\s*/i, "")
		.trim();
}

function cleanText(value: string | undefined): string | undefined {
	if (!value) {
		return undefined;
	}

	const text = value
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > 0 ? text : undefined;
}

function formatDate(parts: number[] | undefined): string | undefined {
	if (!parts || parts.length === 0) {
		return undefined;
	}

	const pad = (value: number) => String(value).padStart(2, "0");
	const [year, month, day] = parts;
	if (day !== undefined && month !== undefined) {
		return `${year}-${pad(month)}-${pad(day)}`;
	}
	if (month !== undefined) {
		return `${year}-${pad(month)}`;
	}
	return String(year);
}

function mapCreators(people: CrossrefAuthor[] | undefined, creatorType: string): ZoteroCreator[] {
	const result: ZoteroCreator[] = [];
	for (const person of people ?? []) {
		if (person.family) {
			result.push({ creatorType, firstName: person.given ?? "", lastName: person.family });
		} else if (person.name) {
			result.push({ creatorType, name: person.name });
		} else if (person.given) {
			result.push({ creatorType, name: person.given });
		}
	}
	return result;
}

function dropEmpty(payload: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const [field, value] of Object.entries(payload)) {
		if (value === undefined || value === null) {
			continue;
		}
		if (typeof value === "string" && value.trim().length === 0) {
			continue;
		}
		if (Array.isArray(value) && value.length === 0) {
			continue;
		}
		result[field] = value;
	}
	return result;
}

function tagFields(tags: string[] | undefined): { tag: string }[] | undefined {
	const cleaned = tags?.map((tag) => tag.trim()).filter((tag) => tag.length > 0);
	return cleaned && cleaned.length > 0 ? cleaned.map((tag) => ({ tag })) : undefined;
}

async function fetchCrossref(doi: string, signal?: AbortSignal): Promise<CrossrefWork> {
	const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
	const response = await send(url, { headers: { Accept: "application/json" } }, signal, CROSSREF_TIMEOUT_MS);
	if (response.status === 404) {
		throw new ZoteroError(`Crossref has no record for ${doi}.`);
	}
	if (!response.ok) {
		throw new ZoteroError(`Crossref returned ${response.status}: ${await errorText(response)}`);
	}

	const body: unknown = await response.json();
	if (!isRecord(body) || !isRecord(body.message)) {
		throw new ZoteroError(`Crossref returned an unexpected response for ${doi}.`);
	}
	return body.message as CrossrefWork;
}

function crossrefPayload(work: CrossrefWork, doi: string, tags: string[] | undefined): Record<string, unknown> {
	const itemType = CROSSREF_ITEM_TYPES[work.type ?? ""] ?? "journalArticle";
	const title = work.title?.[0]?.trim();
	if (!title) {
		throw new ZoteroError(`Crossref returned no title for ${doi}.`);
	}

	const payload: Record<string, unknown> = {
		itemType,
		title,
		creators: [...mapCreators(work.author, "author"), ...mapCreators(work.editor, "editor")],
		date: formatDate(work.issued?.["date-parts"]?.[0]),
		DOI: work.DOI ?? doi,
		url: work.URL ?? `https://doi.org/${work.DOI ?? doi}`,
		abstractNote: cleanText(work.abstract),
		publisher: work.publisher,
		place: work["publisher-location"],
		volume: work.volume,
		issue: work.issue,
		pages: work.page ?? work["article-number"],
		ISSN: work.ISSN?.[0],
		ISBN: work.ISBN?.[0],
		language: work.language,
		libraryCatalog: "Crossref",
		tags: tagFields(tags),
	};

	const container = work["container-title"]?.[0]?.trim();
	if (container) {
		if (itemType === "bookSection") {
			payload.bookTitle = container;
		} else if (itemType === "conferencePaper") {
			payload.proceedingsTitle = container;
		} else if (itemType !== "book") {
			payload.publicationTitle = container;
		}
	}

	return dropEmpty(payload);
}

function extractTitle(html: string): string | undefined {
	const meta = /<meta[^>]+property=["']og:title["'][^>]*>/i.exec(html);
	if (meta) {
		const content = /content=["']([^"']+)["']/i.exec(meta[0]);
		const title = content ? cleanText(content[1]) : undefined;
		if (title) {
			return title;
		}
	}

	const element = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	return element ? cleanText(element[1]) : undefined;
}

async function webpagePayload(url: string, tags: string[] | undefined, signal?: AbortSignal): Promise<Record<string, unknown>> {
	let title: string | undefined;
	try {
		const response = await send(url, { headers: { Accept: "text/html" } }, signal, PAGE_TIMEOUT_MS);
		if (response.ok) {
			title = extractTitle(await response.text());
		}
	} catch (error) {
		if (error instanceof ZoteroError && error.message === "Request cancelled.") {
			throw error;
		}
	}

	return dropEmpty({
		itemType: "webpage",
		title: title ?? url,
		url,
		accessDate: new Date().toISOString().slice(0, 10),
		tags: tagFields(tags),
	});
}

async function postSaveItems(uri: string, items: Record<string, unknown>[], signal?: AbortSignal): Promise<void> {
	const response = await send(
		`${BASE_URL}/connector/saveItems`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sessionID: crypto.randomUUID(), uri, items }),
		},
		signal,
		CONNECTOR_TIMEOUT_MS,
	);
	if (response.ok) {
		return;
	}

	const text = await errorText(response);
	if (text.includes("SESSION_EXISTS")) {
		throw new ZoteroError("Zotero is handling another save; retry in a moment.");
	}
	throw new ZoteroError(`Zotero refused the save (${response.status}): ${text}`);
}

async function findByDoi(doi: string, signal?: AbortSignal): Promise<ZoteroItem | undefined> {
	const params = new URLSearchParams({ format: "json", q: doi, qmode: "everything", itemType: "-attachment", limit: "5" });
	const { body } = await localGet(`/items?${params}`, signal);
	const wanted = doi.toLowerCase();
	return asItems(body).find((item) => (item.data.DOI ?? "").trim().toLowerCase() === wanted);
}

async function findByUrl(url: string, signal?: AbortSignal): Promise<ZoteroItem | undefined> {
	const params = new URLSearchParams({ format: "json", q: url, qmode: "everything", itemType: "-attachment", limit: "5" });
	const { body } = await localGet(`/items?${params}`, signal);
	const wanted = url.toLowerCase();
	return asItems(body).find((item) => (item.data.url ?? "").trim().toLowerCase() === wanted);
}

/** Zotero saves asynchronously enough that the item can be missing from the first read. */
async function readBack(find: () => Promise<ZoteroItem | undefined>): Promise<ZoteroItem | undefined> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const item = await find();
		if (item) {
			return item;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return undefined;
}

async function collectionNames(keys: string[] | undefined, signal?: AbortSignal): Promise<string[] | undefined> {
	if (!keys || keys.length === 0) {
		return undefined;
	}

	const byKey = new Map((await listCollections(signal)).map((collection) => [collection.key, collection.name]));
	return keys.map((key) => byKey.get(key) ?? key);
}

export async function saveItem(request: SaveRequest, signal?: AbortSignal): Promise<SaveOutcome> {
	const tags = tagFields(request.tags)?.map((tag) => tag.tag);

	if (request.doi) {
		const doi = normalizeDoi(request.doi);
		if (doi.length === 0) {
			throw new ZoteroError("The DOI is empty.");
		}

		const existing = await findByDoi(doi, signal);
		if (existing) {
			return {
				existing: true,
				key: existing.key,
				title: existing.data.title ?? doi,
				collections: await collectionNames(existing.data.collections, signal),
			};
		}

		const payload = crossrefPayload(await fetchCrossref(doi, signal), doi, tags);
		const uri = typeof payload.url === "string" ? payload.url : `https://doi.org/${doi}`;
		await postSaveItems(uri, [payload], signal);
		const saved = await readBack(() => findByDoi(doi, signal));
		return {
			existing: false,
			key: saved?.key,
			title: typeof payload.title === "string" ? payload.title : doi,
			collections: await collectionNames(saved?.data.collections, signal),
		};
	}

	if (request.url) {
		const url = request.url.trim();
		if (!/^https?:\/\//i.test(url)) {
			throw new ZoteroError(`"${request.url}" is not an http(s) URL.`);
		}

		const payload = await webpagePayload(url, tags, signal);
		await postSaveItems(url, [payload], signal);
		const saved = await readBack(() => findByUrl(url, signal));
		return {
			existing: false,
			key: saved?.key,
			title: typeof payload.title === "string" ? payload.title : url,
			collections: await collectionNames(saved?.data.collections, signal),
		};
	}

	throw new ZoteroError("Pass a DOI or a URL to save.");
}

function readConfig(): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
		return isRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function readStoredKey(serverID: string): string | undefined {
	const config = readConfig();
	if (!isRecord(config.localAPIKeys)) {
		return undefined;
	}
	const key = config.localAPIKeys[serverID];
	return typeof key === "string" && key.length > 0 ? key : undefined;
}

function writeStoredKey(serverID: string, key: string | undefined): void {
	const config = readConfig();
	const keys = isRecord(config.localAPIKeys) ? { ...config.localAPIKeys } : {};
	if (key) {
		keys[serverID] = key;
	} else {
		delete keys[serverID];
	}
	if (Object.keys(keys).length > 0) {
		config.localAPIKeys = keys;
	} else {
		delete config.localAPIKeys;
	}
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

async function authorizeLocalWrite(
	serverID: string,
	signal?: AbortSignal,
): Promise<{ key: string; remember: boolean }> {
	const response = await send(
		`${BASE_URL}/api/local/authorize`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json", "Zotero-Server-ID": serverID },
			body: JSON.stringify({ appName: "pi-minimal-zotero" }),
		},
		signal,
		AUTHORIZE_TIMEOUT_MS,
	);
	if (response.status === 404 || response.status === 405) {
		throw new ZoteroError(
			"This Zotero version does not support local API writes; attaching a PDF requires Zotero 10 or newer.",
		);
	}
	if (response.status === 429) {
		const retryAfter = response.headers.get("Retry-After");
		const wait = retryAfter ? ` Retry after ${retryAfter}s.` : "";
		throw new ZoteroError(`Zotero is rate-limiting write authorization.${wait}`);
	}
	if (!response.ok) {
		const text = await errorText(response);
		if (response.status === 403) {
			throw new ZoteroError(
				"Zotero denied write access. Choose Allow or Always Allow in the Zotero dialog and retry.",
			);
		}
		throw new ZoteroError(`Zotero write authorization failed (${response.status}): ${text}`);
	}
	const body: unknown = await response.json();
	if (!isRecord(body) || typeof body.key !== "string") {
		throw new ZoteroError("Zotero returned an unexpected authorization response.");
	}
	return { key: body.key, remember: body.remember === true };
}

class LocalWriter {
	private readonly serverID: string;
	private key: string | undefined;
	private remembered = false;

	constructor(serverID: string) {
		this.serverID = serverID;
	}

	async request(path: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number): Promise<Response> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const key = await this.apiKey(signal);
			const headers = new Headers(init.headers);
			headers.set("Zotero-API-Key", key);
			headers.set("Zotero-Server-ID", this.serverID);
			const response = await send(`${LIBRARY_URL}${path}`, { ...init, headers }, signal, timeoutMs);
			if (response.status === 401) {
				await response.text().catch(() => "");
				this.key = undefined;
				this.remembered = false;
				if (readStoredKey(this.serverID)) {
					writeStoredKey(this.serverID, undefined);
				}
				continue;
			}
			if (!this.remembered) {
				this.key = undefined;
			}
			return response;
		}
		throw new ZoteroError("Zotero rejected the local API key.");
	}

	private async apiKey(signal: AbortSignal | undefined): Promise<string> {
		if (this.key) {
			return this.key;
		}
		const stored = readStoredKey(this.serverID);
		if (stored) {
			this.key = stored;
			this.remembered = true;
			return stored;
		}
		const auth = await authorizeLocalWrite(this.serverID, signal);
		this.key = auth.key;
		this.remembered = auth.remember;
		if (auth.remember) {
			writeStoredKey(this.serverID, auth.key);
		}
		return auth.key;
	}
}

async function createAttachmentItem(
	writer: LocalWriter,
	parentKey: string,
	filename: string,
	title: string,
	signal?: AbortSignal,
): Promise<string> {
	const response = await writer.request(
		"/items",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify([
				{
					itemType: "attachment",
					parentItem: parentKey,
					linkMode: "imported_file",
					title,
					contentType: "application/pdf",
					filename,
					tags: [],
					relations: {},
				},
			]),
		},
		signal,
		LOCAL_TIMEOUT_MS,
	);
	if (!response.ok) {
		throw new ZoteroError(`Zotero refused to create the attachment (${response.status}): ${await errorText(response)}`);
	}
	const body: unknown = await response.json();
	if (isRecord(body) && isRecord(body.failed) && isRecord(body.failed["0"])) {
		const failed = body.failed["0"];
		const message = typeof failed.message === "string" ? failed.message : "unknown error";
		throw new ZoteroError(`Zotero could not create the attachment: ${message}`);
	}
	const successful = isRecord(body) && isRecord(body.successful) ? body.successful["0"] : undefined;
	if (isRecord(successful) && typeof successful.key === "string") {
		return successful.key;
	}
	const key = isRecord(body) && isRecord(body.success) ? body.success["0"] : undefined;
	if (typeof key === "string") {
		return key;
	}
	throw new ZoteroError("Zotero created no attachment item.");
}

type UploadAuthorization =
	| { exists: true }
	| { url: string; uploadKey: string; contentType: string };

async function authorizeFileUpload(
	writer: LocalWriter,
	itemKey: string,
	file: { md5: string; filename: string; filesize: number; mtime: number },
	signal?: AbortSignal,
): Promise<UploadAuthorization> {
	const form = new URLSearchParams({
		md5: file.md5,
		filename: file.filename,
		filesize: String(file.filesize),
		mtime: String(file.mtime),
	});
	const response = await writer.request(
		`/items/${itemKey}/file`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", "If-None-Match": "*" },
			body: form.toString(),
		},
		signal,
		LOCAL_TIMEOUT_MS,
	);
	if (!response.ok) {
		throw new ZoteroError(
			`Zotero refused file upload authorization (${response.status}): ${await errorText(response)}`,
		);
	}
	const body: unknown = await response.json();
	if (isRecord(body) && body.exists === 1) {
		return { exists: true };
	}
	if (!isRecord(body) || typeof body.url !== "string" || typeof body.uploadKey !== "string") {
		throw new ZoteroError("Zotero returned an unexpected upload authorization response.");
	}
	const contentType = typeof body.contentType === "string" && body.contentType.length > 0
		? body.contentType
		: "application/pdf";
	return { url: body.url, uploadKey: body.uploadKey, contentType };
}

function expandLocalPath(input: string, cwd: string): string {
	const trimmed = input.trim();
	if (trimmed === "~") {
		return homedir();
	}
	if (trimmed.startsWith("~/")) {
		return join(homedir(), trimmed.slice(2));
	}
	return resolve(cwd, trimmed);
}

export async function attachPdf(request: AttachPdfRequest, signal?: AbortSignal): Promise<AttachOutcome> {
	const trimmedPath = request.path.trim();
	if (trimmedPath.length === 0) {
		throw new ZoteroError("Provide a path to a PDF file.");
	}

	const normalizedKey = request.key.trim().toUpperCase();
	const { item, children, serverID } = await getItem(normalizedKey, signal);
	if (!serverID) {
		throw new ZoteroError(
			"This Zotero version does not expose local API writes; attaching a PDF requires Zotero 10 or newer.",
		);
	}
	if (
		item.data.itemType === "attachment"
		|| item.data.itemType === "note"
		|| item.data.itemType === "annotation"
	) {
		throw new ZoteroError(
			`${normalizedKey} is a ${item.data.itemType}; attach the PDF to its bibliographic item instead.`,
		);
	}

	const resolvedPath = expandLocalPath(trimmedPath, request.cwd);
	let info;
	try {
		info = await stat(resolvedPath);
	} catch (error) {
		throw new ZoteroError(`Cannot read PDF file "${resolvedPath}": ${describeError(error)}`);
	}
	if (!info.isFile()) {
		throw new ZoteroError(`"${resolvedPath}" is not a file.`);
	}
	if (info.size === 0) {
		throw new ZoteroError(`"${resolvedPath}" is empty.`);
	}
	let bytes: Buffer;
	try {
		bytes = await readFile(resolvedPath);
	} catch (error) {
		throw new ZoteroError(`Cannot read PDF file "${resolvedPath}": ${describeError(error)}`);
	}
	if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
		throw new ZoteroError(`"${resolvedPath}" does not look like a PDF file.`);
	}

	const filename = basename(resolvedPath);
	if (filename.includes("\\")) {
		throw new ZoteroError(`The PDF file name "${filename}" contains a backslash; rename it before attaching.`);
	}
	const md5 = createHash("md5").update(bytes).digest("hex");
	const parentTitle = item.data.title ?? "(untitled)";
	const duplicate = children.find(
		(child) => child.data.itemType === "attachment" && (child.data.md5 ?? "").toLowerCase() === md5,
	);
	if (duplicate) {
		return {
			parentKey: normalizedKey,
			parentTitle,
			key: duplicate.key,
			title: duplicate.data.title ?? filename,
			filename: duplicate.data.filename ?? filename,
			existing: true,
		};
	}

	const title = request.title?.trim() || filename;
	const writer = new LocalWriter(serverID);
	const attachmentKey = await createAttachmentItem(writer, normalizedKey, filename, title, signal);
	const upload = await authorizeFileUpload(
		writer,
		attachmentKey,
		{ md5, filename, filesize: bytes.length, mtime: Math.trunc(info.mtimeMs) },
		signal,
	);
	if (!("exists" in upload)) {
		const uploadResponse = await send(
			upload.url,
			{ method: "POST", headers: { "Content-Type": upload.contentType }, body: bytes },
			signal,
			UPLOAD_TIMEOUT_MS,
		);
		if (!uploadResponse.ok) {
			throw new ZoteroError(`Zotero upload failed (${uploadResponse.status}): ${await errorText(uploadResponse)}`);
		}
		const register = new URLSearchParams({ upload: upload.uploadKey });
		const registerResponse = await writer.request(
			`/items/${attachmentKey}/file`,
			{
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", "If-None-Match": "*" },
				body: register.toString(),
			},
			signal,
			LOCAL_TIMEOUT_MS,
		);
		if (!registerResponse.ok) {
			throw new ZoteroError(
				`Zotero could not register the uploaded PDF (${registerResponse.status}): ${await errorText(registerResponse)}`,
			);
		}
	}

	return {
		parentKey: normalizedKey,
		parentTitle,
		key: attachmentKey,
		title,
		filename,
		existing: false,
	};
}
