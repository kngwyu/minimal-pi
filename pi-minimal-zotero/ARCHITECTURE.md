# Architecture

`pi-minimal-zotero` talks straight to the local HTTP server of a running Zotero desktop client on `http://127.0.0.1:23119`. It replaces an MCP server with three tools and no dependencies beyond the Node runtime.

| Tool | Purpose |
|---|---|
| `zotero_search` | Full-text search across titles, creators, and indexed attachment text, optionally within a collection or tag |
| `zotero_get` | One item by key: metadata, abstract, collections, tags, child notes, attachment paths |
| `zotero_save` | Save a paper by DOI (Crossref supplies the metadata) or a page by URL |

## Two Zotero interfaces

Zotero exposes two separate HTTP surfaces, and the extension uses both:

- **Local API** (`/api/users/0/...`) — read-only, no authentication. It mirrors the Zotero Web API: `q` with `qmode=everything` for full-text search, `collections/<key>/items` for scoped listing, `Total-Results` for the match count, and `items/<key>/children` for notes and attachments. Server-side item-type exclusion is limited to a single `-attachment` value, so notes are filtered client-side.
- **Connector endpoint** (`/connector/saveItems`) — the endpoint the browser extension posts to. It needs no key and no OAuth, and Zotero handles validation, duplicate handling, and placement in the library.

Zotero 10 also accepts local API writes, but they require a key minted through `/api/local/authorize`, which shows a dialog and must then be stored. The connector path avoids that setup entirely, at the cost described under *Limits*.

## Write path

1. Normalize the DOI and search the library for it. A hit is reported as already present; nothing is written.
2. Fetch `https://api.crossref.org/works/<doi>`, map the Crossref `type` to a Zotero item type (`journalArticle`, `book`, `bookSection`, `conferencePaper`, `preprint`, `thesis`, `report`, `dataset`, and a few more), and build the item: title, creators, date, container, publisher, volume, issue, pages, identifiers, language, tags, and `libraryCatalog: Crossref`.
3. JATS markup from Crossref abstracts and HTML entities are flattened to plain text; empty fields are dropped.
4. `POST /connector/saveItems` with `{ sessionID: <uuid>, uri, items: [item] }`.
5. Read the saved item back through the local API, retrying three times 250 ms apart, so the result can name the item key and the collections it landed in. The read-back is best-effort: a save that cannot be found yet is still reported as successful.

`zotero_save` with a `url` instead fetches the page, takes `og:title` or `<title>`, and saves a `webpage` item with `accessDate` set to today. A page that cannot be fetched is still saved under its URL. No metadata translation is attempted for arbitrary pages; a DOI is the reliable input.

## Data flow

1. The model calls a tool.
2. `src/zotero.ts` performs the HTTP request with a 10–30 s timeout combined with the caller's abort signal via `AbortSignal.any`.
3. Failures become `ZoteroError` with actionable text: Zotero not running, local API disabled, unknown DOI, unknown collection, invalid key. The tool returns them as `isError` results.
4. `src/format.ts` renders compact text — one line per search hit, an indented detail block for one item — and `details` carries the same data for rendering.

## Limits

- Search results show `key year itemType authors title [venue] doi:…` per line at most 50 results, default 15.
- Abstracts are cut at 1200 characters, notes at 400 with five notes and ten attachments listed.
- Attachments report Zotero's own `attachments:`/`storage:` paths rather than absolute paths; resolving them would mean reading the profile's `prefs.js` for the linked-attachment base directory.
- **Saved items land in the collection currently selected in Zotero.** The connector endpoint derives its target from the Zotero UI and accepts no target parameter, so an agent cannot choose a destination collection. `updateSession` exists but only affects a save in progress.
- Only the personal library is addressed (`/api/users/0`); group libraries are out of scope.
- No annotations, bibliography export, PDF text extraction, or item editing. Reading a PDF is left to the agent's own file tools using the attachment path.

## Files

- `src/zotero.ts`: HTTP client for both Zotero interfaces, Crossref lookup and item mapping, error messages.
- `src/format.ts`: line and detail rendering for the model.
- `src/index.ts`: tool registration, parameter schemas, prompt snippets.

## Non-goals

- Writing annotations, editing items, or deleting them.
- A fallback to the Zotero Web API and its API keys.
- Caching library data; every call reads current state.
