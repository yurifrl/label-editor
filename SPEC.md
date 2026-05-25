# label-editor — spec

Tiny local tool to design thermal-printer labels with **live preview** and an
AI-friendly **JSON config**. Workflow:

1. I describe a change in chat.
2. AI edits `labels/<name>.json` on disk.
3. Browser auto-reloads preview.
4. I click **Export** to download the printable PNG.

Throwaway-able. No accounts, no auth, no DB, runs on `localhost`.

---

## Goals

- Live preview while AI edits a JSON file.
- Pure declarative config — every visual property lives in JSON.
- Debug mode that overlays mm grid + cell guides.
- One-click PNG export at the right pixel size for a thermal printer.
- Extensible: easy to add new fields without breaking older configs.

## Non-goals

- Multi-user / network access.
- Drag-and-drop visual editor. (Numbers in JSON only.)
- Print directly to a printer. (Export PNG, print elsewhere.)
- Vector export (SVG/PDF). PNG only for v1.

---

## Layout

```
~/Workdir/Yuri/label-editor/
├── SPEC.md             this file
├── README.md           how to run
├── server.py           localhost HTTP server (stdlib + Pillow)
├── render.py           config dict -> PIL.Image (importable + CLI)
├── schema.json         JSON Schema for a label config
├── labels/             AI edits here. One JSON per label design.
│   ├── default.json
│   └── ...
├── exports/            optional: server can also save renders here
└── static/
    ├── index.html
    ├── app.js
    └── style.css
```

---

## Server (server.py)

Tiny HTTP server, stdlib only (`http.server` + `json`). Default port `8765`.

| Method | Path                      | Body / Query                 | Returns                                                                 |
|-------:|---------------------------|------------------------------|-------------------------------------------------------------------------|
|   GET  | `/`                       | —                            | `static/index.html`                                                     |
|   GET  | `/static/*`               | —                            | static files                                                            |
|   GET  | `/api/labels`             | —                            | `[{ "name": "default", "mtime": 1234 }, ...]`                          |
|   GET  | `/api/labels/<name>`      | —                            | the JSON config                                                         |
|   PUT  | `/api/labels/<name>`      | full JSON config             | `204` (writes `labels/<name>.json`)                                     |
|   GET  | `/api/labels/<name>/mtime`| —                            | `{ "mtime": <float> }` for polling                                      |
|   POST | `/api/render`             | full JSON config + `?debug`  | `image/png` of the render                                               |
|   POST | `/api/export/<name>`      | —                            | `image/png` of the saved label, with `Content-Disposition: attachment`  |
|   GET  | `/api/schema`             | —                            | `schema.json`                                                           |

Notes:
- Server only reads/writes inside `labels/` and `exports/`. Reject paths with
  `..`, `/`, or unsafe chars.
- No CORS, binds `127.0.0.1` only.
- `POST /api/render` is for live preview without saving.

---

## Renderer (render.py)

Pure function:

```python
def render(config: dict, *, debug: bool = False) -> PIL.Image.Image: ...
```

- Reads the JSON dict, validates against `schema.json`, returns a Pillow image.
- DPI fixed at **300** for v1 (configurable via `output.dpi` later).
- All sizes in **mm**; helper `mm(v) -> px = round(v * dpi / 25.4)`.
- Vertical text rendered horizontally then rotated 90° CCW (reads bottom→top
  to match the reference printer).
- Font defaults: macOS HelveticaNeue.ttc; weight from config; configurable
  font path later.
- Debug overlay: 1mm light grid, 5mm mid grid, 10mm bold grid; green vertical
  lines at split boundaries; blue rectangles at each text cell; red mm tick
  numbers along top/left.
- Also runnable as a CLI for headless use:
  `python render.py labels/default.json --debug -o out.png`

---

## Config schema

Versioned. Forward-compatible: unknown keys are ignored with a warning, never
fatal. Fields the renderer needs in v1:

```json
{
  "version": 1,

  "size":   { "width_mm": 40, "height_mm": 20 },

  "split":  {
    "label_w_mm": 10,
    "columns_per_label": 2,
    "gap_mm": 0
  },

  "cell":   { "w_mm": 3.6, "h_mm": 12 },

  "font":   {
    "family": "HelveticaNeue",
    "weight": "medium",
    "path":   null
  },

  "layout": {
    "align": "bottom",
    "margin_mm": 0.5,
    "col_offsets_mm":   [0, 0],
    "label_offsets_mm": [0, 0, 0, 0],
    "rotation_deg": 90
  },

  "labels": [
    ["GND", "GND"],
    ["3V3", "3V3"],
    ["RXD", "RXD"],
    ["TXD", "TXD"]
  ],

  "debug": false,

  "output": {
    "dpi": 300,
    "filename": "default.png"
  }
}
```

Field rules:

- `size.width_mm % split.label_w_mm == 0` (each strip-label same width).
- `len(labels) == size.width_mm / split.label_w_mm`.
- Each row in `labels` has length `split.columns_per_label`.
- `layout.col_offsets_mm`: per-column-inside-a-label offset (mm). Cycles.
  Positive = down. Used to compensate cutter/printer stagger inside one label.
- `layout.label_offsets_mm`: per-physical-label offset (mm). Cycles.
  Used to compensate stagger between adjacent labels.
- `font.weight` one of: `ultralight`, `thin`, `light`, `regular`, `medium`,
  `bold`. Renderer maps to a face inside the font file.
- `align` one of: `top`, `center`, `bottom`.

Validation lives in `schema.json` so AI / UI / server share one source of
truth. The renderer rejects invalid configs with a clear error message
(returned as `400` JSON from the server).

---

## UI (static/index.html + app.js)

Single page, three columns:

```
┌──────────────┬──────────────────────┬──────────┐
│ files (left) │ JSON editor (center) │ preview  │
│              │                      │ (right)  │
└──────────────┴──────────────────────┴──────────┘
```

### Files pane (left)
- List of `*.json` files in `labels/`, sorted by mtime.
- Click → load into editor.
- "New" button (prompts for name, copies `default.json`).
- "Delete" button (with confirm).

### Editor (center)
- Plain `<textarea>` with monospace font for v1 (Monaco/CodeMirror later).
- Live JSON parse: invalid JSON shows red banner, preview frozen on last good.
- Buttons: **Save** (PUT to server), **Reload from disk**, **Format**.
- Auto-poll `/api/labels/<name>/mtime` every 1s. If file changed externally
  (AI edited it) and the editor is unmodified locally, auto-reload + re-render.
  If editor is dirty, show a non-blocking banner: *"file changed on disk, click
  Reload to refresh"*.

### Preview (right)
- `<img>` whose `src` is `/api/render?debug=<bool>` POSTed with current JSON.
  Re-rendered on JSON change, debounced 250ms.
- Toggle: **Debug overlay**.
- **Export PNG** button: downloads non-debug render.
- Shows current size in mm and px, plus DPI.
- Optional: "fit to window" / "1:1 pixels" / zoom buttons.

### Keybindings
- `⌘S` → save
- `⌘E` → export PNG
- `⌘D` → toggle debug

---

## AI iteration loop

1. User: "make 3V3 column move 1mm down".
2. AI reads `labels/<name>.json`, edits `layout.col_offsets_mm`, writes back.
3. Browser detects mtime change, reloads JSON, re-renders preview.
4. User clicks **Export** when happy.

Constraints for AI edits:
- Always preserve `version`, never delete unrelated fields.
- Validate against `schema.json` before writing.
- Keep formatting (2-space indent, trailing newline) so diffs stay clean.

---

## Dependencies

- Python 3.11+ with `Pillow`. Use PEP 723 inline metadata so `uv run server.py`
  just works.
- No JS build step. Plain HTML/JS/CSS served as static files.

---

## Open questions

1. **Fonts.** Stick with macOS Helvetica Neue, or bundle a font file
   (e.g. Inter / DIN) so it's portable and reproducible?
2. **Export size.** PNG only at 300dpi, or expose `output.dpi`? Some printers
   want 203dpi.
3. **Multi-page strips.** Some labels come in long rolls — do we ever need to
   render a sequence (different words per label) into one image? v1 says yes
   already (the `labels` array), but maybe v2 wants different sizes per row.
4. **Per-label offset vs per-column offset.** Spec exposes both. Real printer
   behaviour might need only one — drop the unused one after v1?
5. **Save on every change.** Auto-save vs explicit Save button? Auto-save is
   smoother for AI iteration but can fight with manual edits. Default:
   explicit, with `⌘S`.
6. **Preview refresh.** Server-side render every keystroke (debounced) is
   easy and accurate. Alternative: render in-browser with Canvas — faster but
   forces a second renderer. Stick with server-side for v1.
7. **Versioning.** Keep `version: 1` and bump on breaking schema changes.
   Server should refuse unknown versions with a clear error.

---

## Milestones

- **M1 — renderer port.** `render.py` working from JSON, parity with current
  `make_label.py`. CLI render works.
- **M2 — server.** Static files + render + label CRUD endpoints. No UI yet,
  test with `curl`.
- **M3 — UI.** Editor + preview + export + debug toggle + file list.
- **M4 — file watching.** mtime polling + auto-reload of preview when AI
  edits the JSON.
- **M5 — polish.** Schema validation surfaced in UI, keybindings, error
  banners, README.
