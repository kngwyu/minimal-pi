# Changelog

## 0.2.0 - 2026-12-02

- The tools now reuse the API key configured for the `ollama` provider in `models.json` (or `/login`), so no environment variable is needed. The extension looks for `ollama cloud`, `ollama`, and any registered provider whose id contains `ollama`.
- `OLLAMA_API_KEY` is still honored and takes precedence when set.
- Missing-key errors now mention the `models.json` option and the keys page.

## 0.1.0 - 2026-12-01

- Added `pi-minimal-websearch`, an extension that exposes Ollama's hosted web API to the model.
- Added the `web_search` tool for Ollama's `/api/web_search` endpoint, with 1–10 results (default 5) and 800-character snippets.
- Added the `web_fetch` tool for Ollama's `/api/web_fetch` endpoint, returning a page's title, Markdown content, and links, with content truncated at 24000 characters.
- Authentication uses `OLLAMA_API_KEY`; missing or rejected keys, rate limits, and network failures return actionable error text.
