# Changelog

## 0.1.0 - 2026-12-02

- Added `pi-minimal-zotero`, which talks to the local HTTP server of a running Zotero desktop client instead of running an MCP server.
- Added `zotero_search` for full-text search over titles, creators, and indexed attachment text, optionally scoped to a collection or tag, rendered as one line per item.
- Added `zotero_get` for one item by key, including abstract, collections, tags, child notes, and attachment paths.
- Added `zotero_save`, which saves a paper by DOI through Crossref metadata or saves a page by URL through Zotero's connector endpoint, so no API key or OAuth is needed. Items already in the library are reported rather than saved again.
