// label-editor server. Bun.serve, all-TypeScript.
// - Imports the HTML entry; Bun bundles TS/CSS at request time (with HMR
//   when --hot is used).
// - Tiny REST API for file CRUD on labels/*.json.
// - Rendering and PNG export happen in the browser; the server stays small.

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import index from "./src/index.html";

import { ConfigError, validate } from "./src/validate.ts";

const ROOT        = resolve(import.meta.dir);
const LABELS_DIR  = join(ROOT, "labels");
const EXPORTS_DIR = join(ROOT, "exports");
const SCHEMA_PATH = join(ROOT, "schema.json");
const DOWNLOADS_DIR = join(homedir(), "Downloads");

mkdirSync(LABELS_DIR,  { recursive: true });
mkdirSync(EXPORTS_DIR, { recursive: true });

const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

function safeName(name: string): string {
  if (!NAME_RE.test(name)) throw new Error(`invalid name: ${name}`);
  return name;
}
function labelPath(name: string): string {
  return join(LABELS_DIR, `${safeName(name)}.json`);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
function errorResponse(status: number, message: string, detail?: unknown): Response {
  return jsonResponse(status, { error: message, detail });
}

interface RouteCtx { name: string }

interface DownloadEntry {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  ts: number;
}
const downloadStash = new Map<string, DownloadEntry>();

const port = Number(Bun.env.PORT ?? 8765);

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  development: { hmr: true, console: true },

  routes: {
    "/":             index,
    "/index.html":   index,

    "/api/schema":   () =>
      new Response(readFileSync(SCHEMA_PATH), {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }),

    "/api/labels": {
      GET: () => {
        const items: { name: string; mtime: number }[] = [];
        for (const f of readdirSync(LABELS_DIR)) {
          if (!f.endsWith(".json")) continue;
          const stat = statSync(join(LABELS_DIR, f));
          items.push({ name: f.slice(0, -5), mtime: stat.mtimeMs / 1000 });
        }
        items.sort((a, b) => b.mtime - a.mtime);
        return jsonResponse(200, items);
      },
    },

    "/api/labels/:name": {
      GET: (req: Request & { params: RouteCtx }) => {
        let p: string;
        try { p = labelPath(req.params.name); }
        catch (e) { return errorResponse(400, (e as Error).message); }
        try { return new Response(readFileSync(p), { headers: { "Content-Type": "application/json; charset=utf-8" } }); }
        catch { return errorResponse(404, "label not found"); }
      },
      PUT: async (req: Request & { params: RouteCtx }) => {
        let p: string;
        try { p = labelPath(req.params.name); }
        catch (e) { return errorResponse(400, (e as Error).message); }
        let body: unknown;
        try { body = await req.json(); }
        catch (e) { return errorResponse(400, "invalid JSON body", String(e)); }
        try { validate(body); }
        catch (e) {
          if (e instanceof ConfigError) return errorResponse(400, "invalid config", e.message);
          throw e;
        }
        const text = JSON.stringify(body, null, 2) + "\n";
        writeFileSync(p, text);
        return new Response(null, { status: 204 });
      },
      DELETE: (req: Request & { params: RouteCtx }) => {
        let p: string;
        try { p = labelPath(req.params.name); }
        catch (e) { return errorResponse(400, (e as Error).message); }
        try { unlinkSync(p); return new Response(null, { status: 204 }); }
        catch { return errorResponse(404, "label not found"); }
      },
    },

    "/api/labels/:name/mtime": (req: Request & { params: RouteCtx }) => {
      let p: string;
      try { p = labelPath(req.params.name); }
      catch (e) { return errorResponse(400, (e as Error).message); }
      try { return jsonResponse(200, { mtime: statSync(p).mtimeMs / 1000 }); }
      catch { return errorResponse(404, "label not found"); }
    },

    /**
     * Two-step download flow that survives webviews (cmux, etc.) that don't
     * honour <a download> on blob: URLs:
     *   1. POST /api/download → stash bytes, return { token }
     *   2. GET  /api/download/<token> → 200 + Content-Disposition: attachment
     * The GET path is one-shot — the temp blob is deleted after it's served.
     */
    "/api/download": {
      POST: async (req: Request) => {
        const url = new URL(req.url);
        const name = url.searchParams.get("name") ?? "download";
        if (!/^[\w.\- ()]{1,128}$/.test(name)) {
          return errorResponse(400, "invalid name");
        }
        const ct = req.headers.get("Content-Type") ?? "application/octet-stream";
        const buf = new Uint8Array(await req.arrayBuffer());
        const token = crypto.randomUUID();
        downloadStash.set(token, { name, contentType: ct, bytes: buf, ts: Date.now() });
        // Sweep stale entries (>5 min) opportunistically.
        for (const [k, v] of downloadStash) {
          if (Date.now() - v.ts > 5 * 60_000) downloadStash.delete(k);
        }
        return jsonResponse(200, { token });
      },
    },

    "/api/download/:token": (req: Request & { params: { token: string } }) => {
      const e = downloadStash.get(req.params.token);
      if (!e) return errorResponse(404, "download expired or missing");
      downloadStash.delete(req.params.token);
      return new Response(e.bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          "Content-Type": e.contentType,
          "Content-Disposition": `attachment; filename="${e.name}"`,
          "Content-Length": String(e.bytes.byteLength),
          "Cache-Control": "no-store",
        },
      });
    },

    /**
     * Direct write to the local filesystem. Used by webviews (cmux, etc.)
     * that don't trigger a real save dialog from Content-Disposition. Body is
     * raw bytes; ?name= is the filename. Defaults to ~/Downloads.
     */
    "/api/save-to-disk": {
      POST: async (req: Request) => {
        const url = new URL(req.url);
        const name = url.searchParams.get("name") ?? "download.bin";
        if (!/^[\w.\- ()]{1,128}$/.test(name)) {
          return errorResponse(400, "invalid name");
        }
        const buf  = new Uint8Array(await req.arrayBuffer());
        const dest = join(DOWNLOADS_DIR, name);
        try {
          mkdirSync(DOWNLOADS_DIR, { recursive: true });
          writeFileSync(dest, buf);
        } catch (e) {
          return errorResponse(500, "write failed", String(e));
        }
        return jsonResponse(200, { path: dest, bytes: buf.byteLength });
      },
    },
  },

  fetch() {
    return errorResponse(404, "not found");
  },
});

// Seed labels/default.json on first run if missing.
const defaultPath = labelPath("default");
try { statSync(defaultPath); }
catch {
  const seed = JSON.parse(readFileSync(join(ROOT, "labels.example.json"), "utf-8"));
  writeFileSync(defaultPath, JSON.stringify(seed, null, 2) + "\n");
}

console.log(`label-editor on http://${server.hostname}:${server.port}`);
console.log(`  root:    ${ROOT}`);
console.log(`  labels:  ${LABELS_DIR}`);
console.log(`  exports: ${EXPORTS_DIR}`);
