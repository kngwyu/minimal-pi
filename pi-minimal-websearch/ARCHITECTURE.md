# Architecture

`pi-minimal-websearch` gives the model two tools backed by the Ollama web API on `https://ollama.com`:

- `web_search` — `POST /api/web_search` with `{ query, max_results }`, returning `title`, `url`, and `content` snippets.
- `web_fetch` — `POST /api/web_fetch` with `{ url }`, returning the page `title`, Markdown `content`, and links.

Both endpoints are authenticated with a bearer token. The local Ollama server is not used: its web search lives in the hosted API.

## Key resolution

Per tool call, the key comes from the first source that yields one:

1. `OLLAMA_API_KEY` from the environment, when set. This is an explicit override for CI or throwaway shells.
2. Pi's resolved provider authentication (`ctx.modelRegistry.getApiKeyForProvider(id)`), which covers the `apiKey` in `models.json` (literal, `$ENV`, or `!command`) and `/login` credentials.

Candidate provider ids are `ollama cloud` and `ollama`, plus every registered provider id, and every provider id among known models, whose name contains `ollama` case-insensitively. The first id with a non-empty key wins, so the same key that drives chat requests also drives the web tools and no separate environment variable is required.

When no source yields a key, the tool returns an error that names both options. A rejected key produces a 401/403 error that points at the ollama provider entry.

## Data flow

1. The model calls `web_search` or `web_fetch`.
2. `src/index.ts` resolves the key through the model registry.
3. `src/ollama.ts` sends the JSON request and maps failures to `OllamaWebError`.
4. `src/index.ts` formats the payload for the model and returns `details` for rendering.
5. Failures are returned as `isError` results whose text is the error message, so the model can react (for example by telling the user to configure a key) instead of seeing a stack trace.

## Limits

- `max_results` is clamped by the schema to 1–10 and defaults to 5, matching the API.
- Each search snippet is cut at 800 characters.
- Fetched page content is cut at 24000 characters and marked `[content truncated]`; `details.truncated` records it.
- Fetched links are listed after the content, up to the full link list returned by the API.

## Files

- `src/ollama.ts`: API client, response shaping, error messages.
- `src/index.ts`: tool registration, key resolution, prompt snippets, result formatting.

## Non-goals

- A local search index or any provider other than Ollama.
- Caching responses across calls, or caching resolved keys; the model registry owns key caching.
- Storing keys; they come from the environment or the model registry.
- Streaming search progress; single-request tools need none.
