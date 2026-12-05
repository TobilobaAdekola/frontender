# Pagewright

Screenshot in. Frontend out.

Drop a screenshot of a website and Pagewright returns one self-contained HTML file that
rebuilds it — layout, type scale, palette and copy — with no external stylesheets, scripts,
fonts or images.

## How it works

Pagewright is not a trained model. It is a small pipeline around a vision LLM:

1. The browser downscales the screenshot to 1600 px wide and posts it to `POST /api/generate`.
2. The server sends the image to an OpenAI-compatible `chat/completions` endpoint with a
   system prompt that pins down the output contract (one HTML5 document, inline `<style>`,
   system fonts, CSS-recreated imagery, responsive, semantic markup).
3. The reply is unwrapped (stray markdown fences and prose are stripped) and returned as HTML.
4. The browser shows it in a sandboxed iframe next to the original, half and half.

The API key stays on the server. The screenshot is forwarded to the model and nothing is
stored on disk.

## Requirements

- Node.js 20 or newer
- An API key for an OpenAI-compatible vision endpoint (defaults target OpenRouter)

No dependencies, no build step.

## Setup

```bash
# Set the key for the shell you start the server from
export OPENROUTER_API_KEY="sk-or-..."

npm start
# Pagewright listening on http://0.0.0.0:3000
```

Open <http://localhost:3000>. The header shows the connected model, or "No model connected"
with instructions if the key is missing.

The server reads the environment once at startup, so restart it after changing a value.

## Configuration

| Variable             | Default                         | Purpose                                                        |
| -------------------- | ------------------------------- | -------------------------------------------------------------- |
| `OPENROUTER_API_KEY` | — (required)                    | Bearer token sent to the model API. Without it `POST /api/generate` returns 503. |
| `API_BASE_URL`       | `https://openrouter.ai/api/v1`  | Any OpenAI-compatible base URL. `/chat/completions` is appended. |
| `API_MODEL`          | `anthropic/claude-haiku-5.5`    | Model id, which must accept image input and return text.        |
| `HOST`               | `0.0.0.0`                       | Bind address.                                                   |
| `PORT`               | `3000`                          | Bind port.                                                      |

To use another provider, point `API_BASE_URL` and `API_MODEL` at it and name the model key
`OPENROUTER_API_KEY` (the variable is provider-neutral in practice, only its name is not).

## Using it

1. Drop, click to choose, or paste a screenshot (PNG, JPEG or WebP).
2. Optionally add a direction — "just the hero and nav", "same layout, dark palette".
3. Press **Rebuild this page** (or ⌘/Ctrl + Enter). A full page usually takes 20–60 seconds.
4. Use the **Compare** slider to check the rebuild against the reference, **Preview** for the
   page alone, **Code** to read the HTML. Copy it, download it, or open it in its own tab.

## API

### `GET /api/config`

```json
{ "configured": true, "model": "anthropic/claude-haiku-5.5" }
```

`configured` is `false` and `model` is `null` when no key is set.

### `POST /api/generate`

```json
{
  "image": "data:image/png;base64,...",
  "direction": "optional instructions, up to 1200 characters"
}
```

Success (`200`):

```json
{
  "html": "<!DOCTYPE html>...",
  "model": "anthropic/claude-haiku-5.5",
  "elapsedMs": 24130,
  "usage": { "prompt_tokens": 1204, "completion_tokens": 2870 }
}
```

Errors always look like `{ "error": "message for the person using the app", "code": "..." }`:

| Code            | Status | Meaning                                                     |
| --------------- | ------ | ----------------------------------------------------------- |
| `missing_key`   | 503    | No `OPENROUTER_API_KEY` in the server environment.           |
| `bad_request`   | 400    | Body was not valid JSON.                                     |
| `bad_image`     | 400    | `image` was not a base64 png/jpeg/webp data URL.             |
| `bad_key`       | 401/403| The model API rejected the key.                              |
| `no_credits`    | 402    | The model API account is out of credits.                     |
| `rate_limited`  | 429    | The model API is throttling requests.                        |
| `timeout`       | 504    | No reply within 180 seconds.                                 |
| `unreachable`   | 502    | The model API could not be reached.                          |
| `bad_output`    | 502    | The reply contained no usable HTML document.                 |
| `upstream_error`| 502    | The model API returned another error status.                 |

Request bodies are capped at 16 MiB.

## Layout

```
server.js           static serving, /api/config, /api/generate, prompt and error mapping
public/index.html   shell: intake rail and result stage
public/styles.css   visual system
public/app.js       drop/paste intake, downscale, compare slider, tabs, copy/download
```

The UI loads Bricolage Grotesque and JetBrains Mono from Google Fonts; generated pages never
load a webfont.

## Limitations

- Rebuilt imagery is CSS and inline SVG, so photos become proportional placeholders rather
  than the original assets.
- Very tall pages are compressed by the downscale to 1600 px wide, which costs small text.
- Output quality tracks the model: `anthropic/claude-haiku-5.5` is fast and cheap, and a larger
  model (set `API_MODEL`) follows the layout more faithfully at a higher cost.
