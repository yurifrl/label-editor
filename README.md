# label-editor

Tiny local tool to design thermal-printer labels with live preview, driven
by a declarative JSON config. AI edits the JSON file, the browser auto-
reloads the preview, you click **Export PNG**.

100% TypeScript, zero Python.

See `SPEC.md` for the full design.

## Run

```bash
cd ~/Workdir/Yuri/label-editor
bun install
bun dev          # http://127.0.0.1:8765 (hot reload)
# or `bun start` for no-HMR
```

Open the browser, edit the JSON, watch the preview. ⌘S saves, ⌘E exports
PNG, ⌘D toggles the debug grid.

## Layout

```
server.ts          Bun.serve. File CRUD only — no rendering on the server.
src/
  index.html       Editor UI entry.
  app.ts           UI wiring (file list, JSON editor, live preview).
  renderer.ts      LabelConfig -> SVG string (and PNG via canvas).
  validate.ts      Runtime validator mirroring schema.json.
  api.ts           Typed wrapper over the localhost CRUD API.
  types.ts         LabelConfig and friends.
  style.css
labels/            JSON configs. AI edits these. Server polls mtime.
exports/           PNGs you export (also gitignored).
schema.json        JSON Schema for a label config.
```

## How rendering works

Live preview and export both happen in the browser:

1. `renderSVG(config)` turns a config into an SVG string.
2. The preview pane drops the SVG straight into the DOM — instant, scalable,
   no roundtrip.
3. **Export PNG** rasterises the SVG via OffscreenCanvas at the configured
   DPI (default 300) and downloads the PNG.

The server only stores JSON files and serves them. This keeps the loop
fast and the deployment trivial.

## API

| Method | Path                       | Body                | Returns                                |
|-------:|----------------------------|---------------------|----------------------------------------|
|   GET  | `/api/labels`              | —                   | `[{ name, mtime }, …]`                 |
|   GET  | `/api/labels/<name>`       | —                   | the JSON config                        |
|   PUT  | `/api/labels/<name>`       | full JSON config    | `204`, validates against schema first  |
|   DELETE | `/api/labels/<name>`     | —                   | `204`                                  |
|   GET  | `/api/labels/<name>/mtime` | —                   | `{ "mtime": <secs> }`                  |
|   GET  | `/api/schema`              | —                   | `schema.json`                          |

## AI iteration loop

1. You: "make 3V3 column move 1mm down".
2. AI edits `labels/<name>.json` directly.
3. Browser polls mtime every 1s, sees the change, reloads JSON, re-renders.
4. You click **Export PNG**.

## Notes

- Localhost only (`127.0.0.1`), no auth. Don't expose it.
- All sizes in mm. Validation enforces `width_mm % label_w_mm === 0` and
  `len(labels) === width_mm / label_w_mm` with `columns_per_label` per row.
- Default font: `Helvetica Neue`. Override via `font.family` in the config.
- Default DPI: 300 (export resolution). Override via `output.dpi`.
