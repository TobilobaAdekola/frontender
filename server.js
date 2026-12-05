import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC_DIR = fileURLToPath(new URL("./public/", import.meta.url));

// Everything this server reads from the environment, in one place. Any OpenAI-compatible
// endpoint works: the defaults point at OpenRouter, and API_BASE_URL / API_MODEL override
// them (a local mock, or another provider) without touching this file.
const CONFIG = {
  host: process.env.HOST || "0.0.0.0",
  port: Number(process.env.PORT || 3000),
  apiBase: (process.env.API_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
  apiKey: process.env.OPENROUTER_API_KEY || "",
  model: process.env.API_MODEL || "anthropic/claude-haiku-5.5",
  maxBodyBytes: 16 * 1024 * 1024,
};

const MISSING_KEY =
  "No model is connected yet. Add OPENROUTER_API_KEY to this project's secrets, then restart the server.";

// Upstream statuses callers can act on, with the message that explains the fix.
const UPSTREAM_ERRORS = {
  401: { status: 401, code: "bad_key", message: "The model API rejected OPENROUTER_API_KEY. Check the key and restart the server." },
  403: { status: 403, code: "bad_key", message: "The model API rejected OPENROUTER_API_KEY. Check the key and restart the server." },
  402: {
    status: 402,
    code: "no_credits",
    message: "The model API says this account is out of credits. Top it up and rebuild.",
  },
  429: {
    status: 429,
    code: "rate_limited",
    message: "The model API is rate limiting requests, or the account is out of credits. Wait a moment and rebuild.",
  },
};

function upstreamError(status, detail) {
  const known = UPSTREAM_ERRORS[status];
  if (known) return Object.assign(new Error(known.message), { status: known.status, code: known.code });
  return Object.assign(new Error(`The model API returned ${status}: ${detail}`), { status: 502, code: "upstream_error" });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const SYSTEM_PROMPT = `You are the rendering engine behind Pagewright, a tool that rebuilds a screenshot of a website as working frontend code.

You receive one screenshot of a web page. Produce one complete, self-contained HTML document that reproduces it.

Requirements:
- Output a single HTML5 document with a <!DOCTYPE html>, one <head> and one <body>. Nothing before or after it. No markdown fences, no commentary.
- Put every style in a single <style> block in the head. No external stylesheets, scripts, fonts, icon packs or image URLs. The document must render identically with the network switched off.
- Recreate imagery with CSS gradients, box-shadows, border tricks and inline SVG. For photos, build a proportional placeholder with a subtle gradient or a duotone block; never invent a broken image tag.
- Match the reference closely: layout grid, alignment, column widths, spacing rhythm, corner radii, borders, shadows, type scale, font weights, letter-spacing, colour values and the visible copy. Read exact wording, numbers and labels off the screenshot.
- Use a system font stack whose character is closest to the original (serif, grotesque, humanist or mono). Never load a webfont.
- Use semantic HTML: header, nav, main, section, footer, real headings, lists, buttons and links in a sensible order.
- Make it responsive with flexbox, grid and clamp() so it holds together from a 360px phone to a 1600px desktop.
- Add hover and keyboard focus states for interactive elements. Respect prefers-reduced-motion if you animate.
- Write clean, production-quality CSS with custom properties for the palette and type scale. Keep selectors flat and predictable.

If part of the page is cut off at the bottom of the screenshot, continue the section in the same visual language rather than inventing a new style.`;

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

function fail(res, status, message, code = "error") {
  send(res, status, { error: message, code });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > CONFIG.maxBodyBytes) {
        const limit = Math.round(CONFIG.maxBodyBytes / 1024 / 1024);
        reject(Object.assign(new Error(`That image is too large. Try a screenshot under ${limit} MB.`), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function extractHtml(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  let out = text.trim();
  const fenced = out.match(/```(?:html)?\s*([\s\S]*?)```/i);
  if (fenced) out = fenced[1].trim();
  const start = out.search(/<!doctype html|<html[\s>]/i);
  if (start > 0) out = out.slice(start);
  const end = out.toLowerCase().lastIndexOf("</html>");
  if (end !== -1) out = out.slice(0, end + 7);
  out = out.trim();
  return /<html[\s>]/i.test(out) ? out : "";
}

async function generate(image, direction) {
  const prompt = direction
    ? `Rebuild this page from the screenshot. The person rebuilding it asked for: ${direction}`
    : "Rebuild this page from the screenshot.";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);

  let response;
  try {
    response = await fetch(`${CONFIG.apiBase}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${CONFIG.apiKey}`,
      },
      body: JSON.stringify({
        model: CONFIG.model,
        max_tokens: 8000,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: image } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const aborted = error?.name === "AbortError";
    throw Object.assign(
      new Error(
        aborted
          ? "The model API took longer than three minutes. Try a smaller screenshot."
          : `Could not reach the model API: ${error.message}`,
      ),
      aborted ? { status: 504, code: "timeout" } : { status: 502, code: "unreachable" },
    );
  }
  clearTimeout(timer);

  const raw = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail = payload?.error?.message || raw.slice(0, 300) || `HTTP ${response.status}`;
    throw upstreamError(response.status, detail);
  }

  const text = payload?.choices?.[0]?.message?.content;
  const html = extractHtml(Array.isArray(text) ? text.map((part) => part?.text ?? "").join("") : text);
  if (!html) {
    throw Object.assign(new Error("The model did not return a usable HTML document. Run it again."), {
      status: 502,
      code: "bad_output",
    });
  }

  return { html, usage: payload?.usage || null };
}

async function handleGenerate(req, res) {
  if (!CONFIG.apiKey) return fail(res, 503, MISSING_KEY, "missing_key");

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (error) {
    return fail(res, error.status || 400, error.status ? error.message : "Request body was not valid JSON.", "bad_request");
  }

  const image = typeof body?.image === "string" ? body.image : "";
  if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(image)) {
    return fail(res, 400, "Send the screenshot as a base64 data URL (png, jpeg or webp).", "bad_image");
  }

  const direction = typeof body?.direction === "string" ? body.direction.trim().slice(0, 1200) : "";
  const started = Date.now();

  try {
    const { html, usage } = await generate(image, direction);
    send(res, 200, {
      html,
      model: CONFIG.model,
      elapsedMs: Date.now() - started,
      usage,
    });
  } catch (error) {
    fail(res, error.status || 500, error.message || "The rebuild failed.", error.code || "error");
  }
}

async function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "index.html" : normalize(pathname).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  const file = join(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR)) return fail(res, 403, "Forbidden");
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(data);
  } catch {
    fail(res, 404, "Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  try {
    if (url.pathname === "/api/config") {
      return send(res, 200, {
        configured: Boolean(CONFIG.apiKey),
        model: CONFIG.apiKey ? CONFIG.model : null,
      });
    }
    if (url.pathname === "/api/generate") {
      if (req.method !== "POST") return fail(res, 405, "Use POST for this route.");
      return await handleGenerate(req, res);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "Method not allowed.");
    return await serveStatic(req, res, url.pathname);
  } catch (error) {
    return fail(res, 500, error?.message || "Unexpected server error");
  }
});

server.listen(CONFIG.port, CONFIG.host, () => {
  console.log(`Pagewright listening on http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`Model: ${CONFIG.apiKey ? CONFIG.model : "(none — set OPENROUTER_API_KEY)"} via ${CONFIG.apiBase}`);
});
