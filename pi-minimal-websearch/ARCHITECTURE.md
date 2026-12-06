# Architecture

`pi-minimal-websearch` gives the model two tools, `web_search` and `web_fetch`, backed by a selectable search provider. Both providers expose the same two operations, so the tools and their prompts do not change when the provider does.

## Providers

| Provider   | Search                          | Fetch                          |
| ---------- | ------------------------------- | ------------------------------ |
| `ollama`   | `POST https://ollama.com/api/web_search` (`{ query, max_results }`) | `POST https://ollama.com/api/web_fetch` (`{ url }`) |
| `deepseek` | `POST https://api.deepseek.com/v1/tools/search` (`{ query, count, need_content: false }`) | `POST https://api.deepseek.com/v1/tools/fetch` (`{ url }`) |

Both use bearer authentication.

Result mapping:

- Search returns `{ title, url, content }`. Ollama supplies the snippet in `content`. DeepSeek returns `summary` (written for models) and `snippet` (written for UIs), so the provider takes `summary` and falls back to `snippet`. DeepSeek's full page `content` is not requested; use `web_fetch` for the page.
- Fetch returns `{ title, content, links }`. Ollama supplies `links`; DeepSeek returns Markdown only, so its `links` is always empty.

## Configuration

`~/.pi/agent/pi-minimal-websearch.json` selects the provider:

```json
{ "provider": "deepseek" }
```

- Missing file: `ollama`, the pre-existing behavior.
- Unknown or malformed value: the tool reports the config error instead of guessing a provider.
- The file is read on every tool call, so `/websearch use <provider>` or a manual edit takes effect on the next call, with no restart.
- `/websearch` (or `/websearch status`) reports the provider, the config path, whether its key resolves, and any config error. `/websearch use ollama|deepseek` writes the file.

## Key resolution

Each provider resolves its own key per tool call, taking the first source that yields one:

1. The provider's environment variable: `OLLAMA_API_KEY` or `DEEPSEEK_API_KEY`. This is an explicit override for CI or throwaway shells.
2. Pi's resolved provider authentication (`ctx.modelRegistry.getApiKeyForProvider(id)`), which covers the `apiKey` in `models.json` (literal, `$ENV`, or `!command`) and `/login` credentials.

Candidate ids are the canonical id (`ollama cloud`, `ollama`, `deepseek`), plus every registered provider id, and every provider id among known models, whose name contains the provider name case-insensitively. The first id with a non-empty key wins, so the same key that drives chat requests also drives the web tools and no separate environment variable is required.

When no source yields a key, the tool returns an error naming both options.

## Data flow

1. The model calls `web_search` or `web_fetch`.
2. `src/index.ts` reads the config, selects the provider, and asks it to resolve the key.
3. The provider module sends the JSON request through `postJson` in `src/provider.ts`, which maps failures to `WebToolError`.
4. `src/index.ts` formats the payload for the model and returns `details` (including the provider id) for rendering.
5. Failures are returned as `isError` results whose text is the error message, so the model can react (for example by telling the user to configure a key) instead of seeing a stack trace.

## Errors

`postJson` extracts the message from the provider's JSON error body and adds provider-specific wording: 401 points at the key sources, 402 at the balance, 429 at the rate limit, and everything else reports the status plus the API's own message. This covers DeepSeek's 403 (security policy rejection) and 404 (no usable page content) without separate code paths.

## Limits

- `max_results` is clamped by the schema to 1–10 and defaults to 5. Ollama accepts this range; DeepSeek accepts 1–50 with a default of 10, so the tool stays within both.
- Each search snippet is cut at 800 characters.
- Fetched page content is cut at 24000 characters and marked `[content truncated]`; `details.truncated` records it.
- Fetched links are listed after the content, up to the full link list returned by the API.

## Files

- `src/provider.ts`: provider interface, shared result types, `WebToolError`, JSON POST helper and error shaping.
- `src/ollama.ts`: Ollama endpoints and key resolution.
- `src/deepseek.ts`: DeepSeek endpoints and key resolution.
- `src/config.ts`: config path, read/write, provider registry.
- `src/index.ts`: tool registration, command, prompt snippets, result formatting.

## Non-goals

- A local search index, or providers other than Ollama and DeepSeek.
- Per-tool providers: `web_search` and `web_fetch` always share one provider.
- Fallback between providers when a key is missing; the tool reports the missing key for the configured provider instead.
- Caching responses across calls, or caching resolved keys; the model registry owns key caching.
- Storing keys in the config file; they come from the environment or the model registry.
- Streaming search progress; single-request tools need none.
