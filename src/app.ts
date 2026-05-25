// label-editor frontend entry point.

import { api, HttpError } from "./api.ts";
import { countLabels, renderPNG, renderSVG, resolveDims } from "./renderer.ts";
import type { LabelConfig } from "./types.ts";
import { ConfigError, validate } from "./validate.ts";
import { mountVarsPanel, type VarsPanelHandle } from "./vars.ts";

type StatusKind = "" | "saved" | "dirty" | "error";
type Layout = "row" | "col";
type Tab = "vars" | "json";

interface State {
  current: string | null;
  loadedText: string;
  serverMtime: number;
  debug: boolean;
  layout: Layout;
  editorCollapsed: boolean;
  tab: Tab;
  cfg: LabelConfig | null;
  renderTimer: number | null;
  saveTimer: number | null;
  saving: boolean;
  pollTimer: number | null;
}

const LS_LAYOUT    = "label-editor:layout";
const LS_COLLAPSED = "label-editor:editor-collapsed";
const LS_TAB       = "label-editor:tab";

const state: State = {
  current: null,
  loadedText: "",
  serverMtime: 0,
  debug: false,
  layout: (localStorage.getItem(LS_LAYOUT) as Layout | null) === "col" ? "col" : "row",
  editorCollapsed: localStorage.getItem(LS_COLLAPSED) === "1",
  tab: (localStorage.getItem(LS_TAB) as Tab | null) === "json" ? "json" : "vars",
  cfg: null,
  renderTimer: null,
  saveTimer: null,
  saving: false,
  pollTimer: null,
};

// ---------------------------------------------------------------- DOM helpers

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
}

const dom = {
  json:        el<HTMLTextAreaElement>("json"),
  varsPanel:   el<HTMLDivElement>("vars-panel"),
  fileList:    el<HTMLUListElement>("file-list"),
  currentName: el("current-name"),
  status:      el("status"),
  banner:      el("banner"),
  preview:     el<HTMLDivElement>("preview-svg"),
  sizeInfo:    el("size-info"),
  renderError: el<HTMLPreElement>("render-error"),
  chkDebug:    el<HTMLInputElement>("chk-debug"),
  workspace:   el<HTMLElement>("workspace"),
  tabVars:     el<HTMLButtonElement>("tab-vars"),
  tabJson:     el<HTMLButtonElement>("tab-json"),
};

let varsPanel: VarsPanelHandle | null = null;

// ---------------------------------------------------------------- helpers

function setStatus(msg: string, kind: StatusKind = ""): void {
  dom.status.textContent = msg || "";
  dom.status.className = "status-pill " + (kind ? `status-${kind}` : "hidden");
}
function isDirty(): boolean { return dom.json.value !== state.loadedText; }
function showBanner(msg: string | null): void {
  if (!msg) { dom.banner.classList.add("hidden"); dom.banner.textContent = ""; return; }
  dom.banner.textContent = msg; dom.banner.classList.remove("hidden");
}
function showRenderError(msg: string | null): void {
  if (!msg) { dom.renderError.classList.add("hidden"); dom.renderError.textContent = ""; return; }
  dom.renderError.textContent = msg; dom.renderError.classList.remove("hidden");
}
function pretty(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2) + "\n"; } catch { return text; }
}
function parseConfigFromText(): { cfg: LabelConfig } | { error: string } {
  let raw: unknown;
  try { raw = JSON.parse(dom.json.value); }
  catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  try { validate(raw); return { cfg: raw }; }
  catch (e) {
    if (e instanceof ConfigError) return { error: e.message };
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
function formatHttpError(e: unknown): string {
  if (e instanceof HttpError && e.payload) {
    const detail = e.payload.detail
      ? ` — ${typeof e.payload.detail === "string" ? e.payload.detail : JSON.stringify(e.payload.detail)}`
      : "";
    return `${e.payload.error}${detail}`;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

// ---------------------------------------------------------------- file list

async function loadList(): Promise<void> {
  const items = await api.list();
  dom.fileList.innerHTML = "";
  for (const it of items) {
    const li = document.createElement("li");
    li.className = "file-row";
    li.dataset.name = it.name;
    if (state.current === it.name) li.classList.add("active");
    const ts = new Date(it.mtime * 1000);
    const name  = document.createElement("span"); name.className = "name truncate"; name.textContent = it.name;
    const mtime = document.createElement("span"); mtime.className = "mtime shrink-0"; mtime.textContent = ts.toLocaleTimeString();
    li.append(name, mtime);
    li.addEventListener("click", () => {
      if (isDirty() && !confirm("discard unsaved changes?")) return;
      void loadLabel(it.name);
    });
    dom.fileList.appendChild(li);
  }
}

async function loadLabel(name: string): Promise<void> {
  let raw: string;
  try { raw = await api.getRaw(name); }
  catch (e) { setStatus(`load failed: ${formatHttpError(e)}`, "error"); return; }
  const text = pretty(raw);
  dom.json.value = text;
  state.loadedText = text;
  state.current = name;
  dom.currentName.textContent = name;
  try { state.serverMtime = await api.mtime(name); } catch { /* ignore */ }
  showBanner(null);
  setStatus("loaded", "saved");
  await loadList();
  syncCfgFromText();
  schedulePreview(0);
}

async function autosave(): Promise<void> {
  if (!state.current) return;
  if (!isDirty()) return;
  const parsed = parseConfigFromText();
  if ("error" in parsed) { setStatus(parsed.error, "error"); return; }
  state.saving = true;
  setStatus("saving…", "dirty");
  try {
    await api.put(state.current, parsed.cfg);
    state.loadedText = dom.json.value;
    try { state.serverMtime = await api.mtime(state.current); } catch { /* ignore */ }
    setStatus("saved", "saved");
  } catch (e) {
    setStatus(`save failed: ${formatHttpError(e)}`, "error");
  } finally {
    state.saving = false;
  }
}

function scheduleAutosave(ms: number = 600): void {
  if (state.saveTimer !== null) window.clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(() => { void autosave(); }, ms);
}

async function deleteLabel(): Promise<void> {
  if (!state.current) return;
  if (!confirm(`delete ${state.current}?`)) return;
  try { await api.delete(state.current); }
  catch (e) { setStatus(`delete failed: ${formatHttpError(e)}`, "error"); return; }
  state.current = null;
  state.loadedText = "";
  dom.json.value = "";
  dom.currentName.textContent = "—";
  await loadList();
}

async function newLabel(): Promise<void> {
  const name = prompt("name (letters, digits, . _ -):");
  if (!name) return;
  let base: LabelConfig;
  const parsed = parseConfigFromText();
  if ("error" in parsed) {
    try { base = await api.get("default"); }
    catch (e) { setStatus(`create failed: ${formatHttpError(e)}`, "error"); return; }
  } else { base = parsed.cfg; }
  try { await api.put(name, base); }
  catch (e) { setStatus(`create failed: ${formatHttpError(e)}`, "error"); return; }
  await loadList();
  await loadLabel(name);
}

// ---------------------------------------------------------------- preview

function schedulePreview(ms: number = 100): void {
  if (state.renderTimer !== null) window.clearTimeout(state.renderTimer);
  state.renderTimer = window.setTimeout(updatePreview, ms);
}

function updatePreview(): void {
  if (!state.cfg) {
    const parsed = parseConfigFromText();
    if ("error" in parsed) { showRenderError(parsed.error); return; }
    state.cfg = parsed.cfg;
  }
  showRenderError(null);
  try {
    const svg = renderSVG(state.cfg, { debug: state.debug });
    dom.preview.innerHTML = svg;
  } catch (e) {
    showRenderError(e instanceof Error ? e.message : String(e));
    return;
  }

  const dpi = state.cfg.output?.dpi ?? 300;
  const { widthMm: w, heightMm: h } = resolveDims(state.cfg);
  const px  = (mm: number) => Math.round(mm * dpi / 25.4);
  const n   = countLabels(state.cfg);
  dom.sizeInfo.textContent =
    `${w}×${h} mm · ${px(w)}×${px(h)} px @ ${dpi} dpi` + (n ? ` · ${n} label${n === 1 ? "" : "s"}` : "");

  setStatus(isDirty() ? "modified" : "saved", isDirty() ? "dirty" : "saved");
}

async function exportPNG(): Promise<void> {
  const cfg = state.cfg ?? (() => {
    const p = parseConfigFromText();
    return "error" in p ? null : p.cfg;
  })();
  if (!cfg) { setStatus("invalid config", "error"); return; }
  let blob: Blob;
  try { blob = await renderPNG(cfg, { debug: false }); }
  catch (e) { setStatus(`export failed: ${formatHttpError(e)}`, "error"); return; }
  await serverDownload(blob, `${state.current ?? "label"}.png`, "image/png");
}

async function exportSVG(): Promise<void> {
  const cfg = state.cfg ?? (() => {
    const p = parseConfigFromText();
    return "error" in p ? null : p.cfg;
  })();
  if (!cfg) { setStatus("invalid config", "error"); return; }
  const svg = renderSVG(cfg, { debug: false });
  const blob = new Blob([svg], { type: "image/svg+xml" });
  await serverDownload(blob, `${state.current ?? "label"}.svg`, "image/svg+xml");
}

/**
 * Two-step download via the server so cmux's webview (and other ones that
 * preview blob URLs instead of saving them) actually saves the file.
 *   1. POST /api/save-to-disk → server writes to ~/Downloads/<filename>
 *   2. UI shows a toast with the saved path.
 */
async function serverDownload(blob: Blob, filename: string, contentType: string): Promise<void> {
  let resp: Response;
  try {
    resp = await fetch(`/api/save-to-disk?name=${encodeURIComponent(filename)}`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: blob,
    });
  } catch (e) {
    setStatus(`save failed: ${e instanceof Error ? e.message : String(e)}`, "error");
    return;
  }
  if (!resp.ok) {
    let msg = `save failed (${resp.status})`;
    try { const j = await resp.json() as { error?: string }; if (j.error) msg = j.error; } catch { /* ignore */ }
    setStatus(msg, "error");
    return;
  }
  const { path } = await resp.json() as { path: string; bytes: number };
  showToast(`saved to ${path.replace(/^.*\/Downloads\//, "~/Downloads/")}`);
}

let toastTimer: number | null = null;
function showToast(msg: string): void {
  let toast = document.getElementById("toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "toast";
    toast.className =
      "fixed bottom-4 right-4 z-50 px-4 py-2 rounded-md bg-zinc-900 text-white text-sm " +
      "shadow-lg transition-opacity duration-200 opacity-0 pointer-events-none";
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.remove("opacity-0");
  toast.classList.add("opacity-100");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast!.classList.remove("opacity-100");
    toast!.classList.add("opacity-0");
  }, 2500);
}

function triggerDownload(blob: Blob, filename: string): void {
  // Fallback path for non-server downloads. Wrap as octet-stream to coax
  // strict browsers into saving instead of previewing.
  const dl = blob.type === "application/octet-stream"
    ? blob
    : new Blob([blob], { type: "application/octet-stream" });
  const url = URL.createObjectURL(dl);
  const a = document.createElement("a");
  a.style.display = "none";
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 200);
}

// ---------------------------------------------------------------- vars/json sync

function syncCfgFromText(): void {
  const parsed = parseConfigFromText();
  if ("error" in parsed) { state.cfg = null; if (varsPanel) dom.varsPanel.innerHTML = `<pre class="text-xs text-red-600 px-2">${parsed.error}</pre>`; return; }
  state.cfg = parsed.cfg;
  if (varsPanel) varsPanel.setConfig(state.cfg);
  else varsPanel = mountVarsPanel(dom.varsPanel, state.cfg, onVarsChange);
}

function onVarsChange(cfg: LabelConfig): void {
  state.cfg = cfg;
  dom.json.value = JSON.stringify(cfg, null, 2) + "\n";
  setStatus(isDirty() ? "editing…" : "saved", isDirty() ? "dirty" : "saved");
  schedulePreview(0);
  scheduleAutosave();
}

// ---------------------------------------------------------------- mtime poll

async function pollMtime(): Promise<void> {
  if (!state.current || state.saving) return;
  let mtime: number;
  try { mtime = await api.mtime(state.current); } catch { return; }
  if (mtime <= state.serverMtime + 1e-6) return;
  state.serverMtime = mtime;
  // Auto-reload from disk: the local edits, if any, get superseded by the
  // remote write. With autosave on, dirty windows are tiny so this is rare.
  let raw: string;
  try { raw = await api.getRaw(state.current); } catch { return; }
  const text = pretty(raw);
  dom.json.value = text;
  state.loadedText = text;
  showBanner(null);
  setStatus("reloaded from disk", "saved");
  syncCfgFromText();
  schedulePreview(0);
}

// ---------------------------------------------------------------- layout / tabs

function applyLayout(): void {
  dom.workspace.dataset.layout = state.layout;
  dom.workspace.dataset.editor = state.editorCollapsed ? "collapsed" : "open";
  localStorage.setItem(LS_LAYOUT, state.layout);
  localStorage.setItem(LS_COLLAPSED, state.editorCollapsed ? "1" : "0");
}
function toggleLayout(): void { state.layout = state.layout === "row" ? "col" : "row"; applyLayout(); }
function toggleEditor(): void { state.editorCollapsed = !state.editorCollapsed; applyLayout(); }

function applyTab(): void {
  const isVars = state.tab === "vars";
  dom.tabVars.classList.toggle("tab-active", isVars);
  dom.tabJson.classList.toggle("tab-active", !isVars);
  dom.varsPanel.classList.toggle("hidden", !isVars);
  dom.json.classList.toggle("hidden", isVars);
  localStorage.setItem(LS_TAB, state.tab);
}

// ---------------------------------------------------------------- keys + init

function setupKeys(): void {
  document.addEventListener("keydown", (e) => {
    const meta = e.metaKey || e.ctrlKey;
    if (!meta) return;
    if (e.key === "e") { e.preventDefault(); void exportPNG(); }
    else if (e.key === "d") {
      e.preventDefault();
      dom.chkDebug.checked = !dom.chkDebug.checked;
      dom.chkDebug.dispatchEvent(new Event("change"));
    }
    else if (e.key === "\\") { e.preventDefault(); toggleEditor(); }
    else if (e.key === ".")  { e.preventDefault(); toggleLayout(); }
  });
}

function init(): void {
  dom.json.addEventListener("input", () => {
    setStatus(isDirty() ? "editing…" : "saved", isDirty() ? "dirty" : "saved");
    syncCfgFromText();
    schedulePreview();
    scheduleAutosave();
  });
  el("btn-new").addEventListener("click", () => { void newLabel(); });
  el("btn-delete").addEventListener("click", () => { void deleteLabel(); });
  el("btn-export").addEventListener("click", () => { void exportPNG(); });
  el("btn-export-svg").addEventListener("click", () => { void exportSVG(); });
  el("btn-collapse-editor").addEventListener("click", toggleEditor);
  el("btn-show-editor").addEventListener("click", toggleEditor);
  el("btn-toggle-layout").addEventListener("click", toggleLayout);
  dom.tabVars.addEventListener("click", () => { state.tab = "vars"; applyTab(); });
  dom.tabJson.addEventListener("click", () => { state.tab = "json"; applyTab(); });
  dom.chkDebug.addEventListener("change", () => {
    state.debug = dom.chkDebug.checked;
    schedulePreview(0);
  });
  setupKeys();
  applyLayout();
  applyTab();
  void loadList().then(() => {
    const first = dom.fileList.querySelector<HTMLLIElement>("li");
    if (first?.dataset.name) void loadLabel(first.dataset.name);
  });
  state.pollTimer = window.setInterval(() => { void pollMtime(); }, 1000);
}

init();
