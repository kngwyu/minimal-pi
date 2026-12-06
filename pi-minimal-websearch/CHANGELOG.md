# Changelog

## 0.3.0 - 2026-12-06

- Added a DeepSeek provider for `web_search` and `web_fetch`, using `https://api.deepseek.com/v1/tools/search` and `/v1/tools/fetch`. DeepSeek search results use the API's `summary` field as the snippet (`snippet` as a fallback); DeepSeek fetch returns Markdown without a link list.
- The provider is configurable in `~/.pi/agent/pi-minimal-websearch.json` (`{ "provider": "ollama" | "deepseek" }`). Without the file the provider stays `ollama`, so existing installations are unchanged. The file is read on every tool call.
- Added the `/websearch` command: no arguments shows the provider, the config path, and whether its key resolves; `/websearch use <provider>` switches provider and saves the choice.
- DeepSeek keys come from `DEEPSEEK_API_KEY` or the `deepseek` provider in `models.json` / `/login`, mirroring the existing Ollama resolution.
- `web_search` and `web_fetch` descriptions and prompt snippets no longer name Ollama, since the provider is a setting.
- Error text now uses the provider's own JSON error message and distinguishes 402 (insufficient balance), 403/404 (refused request), and 429 (rate limit).

## 0.2.0 - 2026-12-02

- The tools now reuse the API key configured for the `ollama` provider in `models.json` (or `/login`), so no environment variable is needed. The extension looks for `ollama cloud`, `ollama`, and any registered provider whose id contains `ollama`.
- `OLLAMA_API_KEY` is still honored and takes precedence when set.
- Missing-key errors now mention the `models.json` option and the keys page.

## 0.1.0 - 2026-12-01

- Added `pi-minimal-websearch`, an extension that exposes Ollama's hosted web API to the model.
- Added the `web_search` tool for Ollama's `/api/web_search` endpoint, with 1–10 results (default 5) and 800-character snippets.
- Added the `web_fetch` tool for Ollama's `/api/web_fetch` endpoint, returning a page's title, Markdown content, and links, with content truncated at 24000 characters.
- Authentication uses `OLLAMA_API_KEY`; missing or rejected keys, rate limits, and network failures return actionable error text.
