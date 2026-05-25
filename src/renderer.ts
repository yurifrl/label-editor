// Renderer for v2 label-editor configs.
// Walks a scene graph, evaluates expressions against a variable scope, and
// emits an SVG string. Browser-side rasterisation in renderPNG().

import type {
  CircleNode, LabelConfig, LineNode, PathNode, RectNode, RepeatNode,
  SceneNode, TextNode, GroupNode, Variable,
} from "./types.ts";

// ---------------------------------------------------- expression engine

type Scope = Record<string, unknown>;

/**
 * Resolve a value that may be:
 *   - a literal number/string/boolean
 *   - "$name" or "$name.field" or "$name[0]" or "$name[0].field"  → variable lookup
 *   - "=<expression>"  → tiny arithmetic eval supporting + - * / and parens,
 *                        with `$name(.field|[i])*` references inside.
 */
export function evalExpr(value: unknown, scope: Scope): unknown {
  if (typeof value !== "string") return value;
  if (value.length === 0) return value;
  if (value[0] === "$") return resolvePath(value.slice(1), scope);
  if (value[0] === "=") return evalArith(value.slice(1), scope);
  return value;
}

function resolvePath(path: string, scope: Scope): unknown {
  // path: "name", "name.field", "name[0]", "name[0].field", supports `.length`
  const tokens = tokenisePath(path);
  let cur: unknown = undefined;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (i === 0) {
      cur = scope[t.name!];
    } else if (t.kind === "field") {
      // Virtual `.length` on arrays and strings.
      if (t.name === "length") {
        if (Array.isArray(cur) || typeof cur === "string") {
          cur = cur.length;
          continue;
        }
      }
      if (typeof cur !== "object" || cur === null) return undefined;
      cur = (cur as Record<string, unknown>)[t.name!];
    } else if (t.kind === "index") {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[t.index!];
    }
  }
  if (cur && typeof cur === "object" && "type" in (cur as object) && "value" in (cur as object)) {
    return (cur as Variable).value;
  }
  return cur;
}

interface PathToken { kind: "name" | "field" | "index"; name?: string; index?: number; }
function tokenisePath(s: string): PathToken[] {
  const out: PathToken[] = [];
  let i = 0;
  // first identifier
  let j = i;
  while (j < s.length && /[A-Za-z0-9_]/.test(s[j]!)) j++;
  if (j === i) return out;
  out.push({ kind: "name", name: s.slice(i, j) });
  i = j;
  while (i < s.length) {
    if (s[i] === ".") {
      i++;
      const k = i;
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i]!)) i++;
      out.push({ kind: "field", name: s.slice(k, i) });
    } else if (s[i] === "[") {
      i++;
      const k = i;
      while (i < s.length && /[0-9]/.test(s[i]!)) i++;
      const idx = Number(s.slice(k, i));
      if (s[i] === "]") i++;
      out.push({ kind: "index", index: idx });
    } else {
      // unknown character — bail
      break;
    }
  }
  return out;
}

// Tiny arithmetic evaluator: +, -, *, /, parens, numbers, $refs.
function evalArith(src: string, scope: Scope): number {
  // Tokenise then evaluate via shunting-yard.
  type Tok =
    | { type: "num"; value: number }
    | { type: "op"; op: "+" | "-" | "*" | "/" | "(" | ")" };
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t") { i++; continue; }
    if (c === "+" || c === "-" || c === "*" || c === "/" || c === "(" || c === ")") {
      // Handle unary minus: if previous is op or start, treat as 0 - x
      if (c === "-" && (toks.length === 0 || (toks[toks.length - 1]!.type === "op" && toks[toks.length - 1]!.type !== "op"))) {
        toks.push({ type: "num", value: 0 });
      }
      toks.push({ type: "op", op: c });
      i++;
      continue;
    }
    if (c === "$") {
      i++;
      const k = i;
      while (i < src.length && /[A-Za-z0-9_.[\]]/.test(src[i]!)) i++;
      const v = resolvePath(src.slice(k, i), scope);
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isFinite(n)) throw new ConfigEvalError(`reference $${src.slice(k, i)} is not numeric (got ${JSON.stringify(v)})`);
      toks.push({ type: "num", value: n });
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const k = i;
      while (i < src.length && /[0-9.]/.test(src[i]!)) i++;
      toks.push({ type: "num", value: Number(src.slice(k, i)) });
      continue;
    }
    throw new ConfigEvalError(`unexpected character '${c}' in =${src}`);
  }

  const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2 };
  const out: Tok[] = [];
  const ops: Tok[] = [];
  for (const t of toks) {
    if (t.type === "num") out.push(t);
    else if (t.op === "(") ops.push(t);
    else if (t.op === ")") {
      while (ops.length && ops[ops.length - 1]!.type === "op" && (ops[ops.length - 1] as { op: string }).op !== "(") {
        out.push(ops.pop()!);
      }
      if (ops.length === 0) throw new ConfigEvalError("mismatched ')'");
      ops.pop();
    } else {
      while (ops.length) {
        const top = ops[ops.length - 1]!;
        if (top.type === "op" && top.op !== "(" && prec[top.op]! >= prec[t.op]!) {
          out.push(ops.pop()!);
        } else break;
      }
      ops.push(t);
    }
  }
  while (ops.length) {
    const top = ops.pop()!;
    if (top.type === "op" && top.op === "(") throw new ConfigEvalError("mismatched '('");
    out.push(top);
  }

  const stack: number[] = [];
  for (const t of out) {
    if (t.type === "num") stack.push(t.value);
    else {
      const b = stack.pop(); const a = stack.pop();
      if (a === undefined || b === undefined) throw new ConfigEvalError(`bad expression =${src}`);
      switch (t.op) {
        case "+": stack.push(a + b); break;
        case "-": stack.push(a - b); break;
        case "*": stack.push(a * b); break;
        case "/": stack.push(a / b); break;
      }
    }
  }
  if (stack.length !== 1) throw new ConfigEvalError(`bad expression =${src}`);
  return stack[0]!;
}

class ConfigEvalError extends Error {
  constructor(msg: string) { super(msg); this.name = "ConfigEvalError"; }
}

// ---------------------------------------------------- helpers

function num(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}
function str(v: unknown, fallback = ""): string {
  if (v === undefined || v === null) return fallback;
  return String(v);
}
function escapeXML(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  }[c]!));
}

// Build the initial scope from the variables map. Repeat nodes will
// extend this scope per iteration.
function makeScope(cfg: LabelConfig): Scope {
  const scope: Scope = {};
  // Auto-bound print-area dims so scenes can derive sizes from them.
  scope.printW = cfg.print_area.width_mm;
  scope.printH = cfg.print_area.height_mm;
  if (cfg.variables) {
    for (const [k, v] of Object.entries(cfg.variables)) {
      scope[k] = v.value;
    }
  }
  return scope;
}

// ---------------------------------------------------- text fitting

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D {
  if (measureCtx) return measureCtx;
  const c = document.createElement("canvas");
  c.width = 4; c.height = 4;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no 2d canvas context");
  measureCtx = ctx;
  return ctx;
}
function fitFontPx(word: string, family: string, weight: string | number,
                   maxW: number, maxH: number): number {
  if (typeof document === "undefined") return Math.min(maxH, 12);
  const ctx = getMeasureCtx();
  const fits = (px: number): boolean => {
    ctx.font = `${weight} ${px}px ${family}`;
    ctx.textBaseline = "alphabetic";
    const m = ctx.measureText(word);
    const w = m.width;
    const h = (m.actualBoundingBoxAscent ?? px * 0.8) + (m.actualBoundingBoxDescent ?? px * 0.2);
    return w <= maxW && h <= maxH;
  };
  let lo = 1, hi = 800, best = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return best;
}

// ---------------------------------------------------- node renderers

function renderRect(n: RectNode, scope: Scope): string {
  const x = num(evalExpr(n.x, scope));
  const y = num(evalExpr(n.y, scope));
  const w = num(evalExpr(n.w, scope));
  const h = num(evalExpr(n.h, scope));
  const fill   = str(evalExpr(n.fill,   scope), "none");
  const sw     = num(evalExpr(n.strokeWidth, scope), 0);
  const stroke = sw > 0 ? str(evalExpr(n.stroke, scope), "none") : "none";
  const rx     = n.rx !== undefined ? num(evalExpr(n.rx, scope)) : undefined;
  const op     = n.opacity !== undefined ? num(evalExpr(n.opacity, scope), 1) : undefined;
  const attrs = [
    `x="${x}"`, `y="${y}"`, `width="${w}"`, `height="${h}"`,
    `fill="${fill}"`, `stroke="${stroke}"`,
    sw > 0 ? `stroke-width="${sw}"` : "",
    rx !== undefined ? `rx="${rx}"` : "",
    op !== undefined ? `opacity="${op}"` : "",
  ].filter(Boolean).join(" ");
  return `<rect ${attrs}/>`;
}

function renderLine(n: LineNode, scope: Scope): string {
  const x1 = num(evalExpr(n.x1, scope));
  const y1 = num(evalExpr(n.y1, scope));
  const x2 = num(evalExpr(n.x2, scope));
  const y2 = num(evalExpr(n.y2, scope));
  const stroke = str(evalExpr(n.stroke, scope), "black");
  const sw     = num(evalExpr(n.strokeWidth, scope), 0.1);
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}"/>`;
}

function renderCircle(n: CircleNode, scope: Scope): string {
  const cx = num(evalExpr(n.cx, scope));
  const cy = num(evalExpr(n.cy, scope));
  const r  = num(evalExpr(n.r,  scope));
  const fill   = str(evalExpr(n.fill,   scope), "none");
  const stroke = str(evalExpr(n.stroke, scope), "none");
  const sw     = num(evalExpr(n.strokeWidth, scope), 0);
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}"${sw ? ` stroke-width="${sw}"` : ""}/>`;
}

function renderPath(n: PathNode, scope: Scope): string {
  const fill   = str(evalExpr(n.fill,   scope), "none");
  const stroke = str(evalExpr(n.stroke, scope), "none");
  const sw     = num(evalExpr(n.strokeWidth, scope), 0);
  return `<path d="${escapeXML(n.d)}" fill="${fill}" stroke="${stroke}"${sw ? ` stroke-width="${sw}"` : ""}/>`;
}

function renderText(n: TextNode, scope: Scope, dpi: number): string {
  const x = num(evalExpr(n.x, scope));
  const y = num(evalExpr(n.y, scope));
  const content = str(evalExpr(n.content, scope));
  const family  = str(evalExpr(n.fontFamily, scope), "Helvetica Neue, Helvetica, Arial, sans-serif");
  const weight  = str(evalExpr(n.fontWeight, scope), "400");
  const fill    = str(evalExpr(n.fill, scope), "black");
  let fontSize = num(evalExpr(n.fontSize, scope), 0);

  // Stretch-to-fit: when fitToBox is set, the font-size is locked to the
  // SHORT dimension (box.h pre-rotation) so the letter weight stays constant,
  // and we apply a non-uniform scaleX to stretch the word along its baseline
  // until it fills box.w. This is what you want when growing "letter height"
  // shouldn't make letters fatter — only longer.
  let stretchX = 1;
  if (n.fitToBox && content) {
    const wMm = num(evalExpr(n.fitToBox.w, scope));
    const hMm = n.fitToBox.h !== undefined ? num(evalExpr(n.fitToBox.h, scope)) : fontSize;
    if (fontSize <= 0) fontSize = hMm;
    if (typeof document !== "undefined") {
      const pxPerMm = dpi / 25.4;
      const ctx = getMeasureCtx();
      ctx.font = `${weight} ${fontSize * pxPerMm}px ${family}`;
      ctx.textBaseline = "alphabetic";
      const naturalMm = ctx.measureText(content).width / pxPerMm;
      if (naturalMm > 0) stretchX = wMm / naturalMm;
    }
  }

  const rotateDeg = n.rotate !== undefined ? num(evalExpr(n.rotate, scope), 0) : 0;

  // Build a single transform that rotates around (x,y) and — if stretching —
  // scales along the text baseline (pre-rotation X) without touching weight.
  const parts: string[] = [];
  if (rotateDeg) parts.push(`rotate(${rotateDeg} ${x} ${y})`);
  if (stretchX !== 1) {
    parts.push(`translate(${x} ${y})`);
    parts.push(`scale(${stretchX} 1)`);
    parts.push(`translate(${-x} ${-y})`);
  }
  const transform = parts.length ? ` transform="${parts.join(" ")}"` : "";

  const anchor = n.textAnchor ? ` text-anchor="${n.textAnchor}"` : "";
  const baseline = n.dominantBaseline ? ` dominant-baseline="${n.dominantBaseline}"` : "";

  return (
    `<text x="${x}" y="${y}" ` +
    `font-family="${escapeXML(family)}" font-weight="${escapeXML(weight)}" ` +
    `font-size="${fontSize}" fill="${escapeXML(fill)}"${anchor}${baseline}${transform}>` +
    `${escapeXML(content)}` +
    `</text>`
  );
}

function renderGroup(n: GroupNode, scope: Scope, dpi: number): string {
  const inner = n.children.map((c) => renderNode(c, scope, dpi)).join("");
  const transform = n.transform ? ` transform="${escapeXML(n.transform)}"` : "";
  return `<g${transform}>${inner}</g>`;
}

function renderRepeat(n: RepeatNode, scope: Scope, dpi: number): string {
  const baseItems = n.items !== undefined ? evalExpr(n.items, scope) : undefined;
  const times = n.times !== undefined ? Math.max(0, Math.floor(num(evalExpr(n.times, scope), 1))) : 1;

  const out: string[] = [];
  let idx = 0;
  if (Array.isArray(baseItems)) {
    for (let t = 0; t < times; t++) {
      for (let i = 0; i < baseItems.length; i++) {
        const local: Scope = Object.create(scope) as Scope;
        local[n.as] = baseItems[i];
        if (n.indexAs)  local[n.indexAs]  = idx;
        if (n.itemAs)   local[n.itemAs]   = i;
        if (n.repeatAs) local[n.repeatAs] = t;
        for (const child of n.children) out.push(renderNode(child, local, dpi));
        idx++;
      }
    }
  } else if (n.times !== undefined) {
    for (let i = 0; i < times; i++) {
      const local: Scope = Object.create(scope) as Scope;
      local[n.as] = i;
      if (n.indexAs)  local[n.indexAs]  = i;
      if (n.repeatAs) local[n.repeatAs] = i;
      for (const child of n.children) out.push(renderNode(child, local, dpi));
    }
  }
  return out.join("");
}

function renderNode(n: SceneNode, scope: Scope, dpi: number): string {
  if (n.visible === false) return "";
  switch (n.type) {
    case "rect":   return renderRect(n, scope);
    case "line":   return renderLine(n, scope);
    case "circle": return renderCircle(n, scope);
    case "path":   return renderPath(n, scope);
    case "text":   return renderText(n, scope, dpi);
    case "group":  return renderGroup(n, scope, dpi);
    case "repeat": return renderRepeat(n, scope, dpi);
  }
}

// ---------------------------------------------------- debug overlay

function debugOverlay(W: number, H: number, family: string): string {
  const parts: string[] = [];
  for (let x = 0; x <= W; x++) {
    const stroke = x % 10 === 0 ? "#000" : x % 5 === 0 ? "#5a5a5a" : "#c8c8c8";
    const sw = x % 10 === 0 ? 0.12 : 0.06;
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="${stroke}" stroke-width="${sw}"/>`);
  }
  for (let y = 0; y <= H; y++) {
    const stroke = y % 10 === 0 ? "#000" : y % 5 === 0 ? "#5a5a5a" : "#c8c8c8";
    const sw = y % 10 === 0 ? 0.12 : 0.06;
    parts.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${stroke}" stroke-width="${sw}"/>`);
  }
  for (let x = 0; x <= W; x += 5) {
    parts.push(
      `<text x="${x + 0.3}" y="1.4" font-size="1.3" fill="red" fill-opacity="0.9" ` +
      `text-anchor="start" font-family="${escapeXML(family)}">${x}</text>`,
    );
  }
  for (let y = 5; y <= H; y += 5) {
    parts.push(
      `<text x="0.3" y="${y - 0.3}" font-size="1.3" fill="red" fill-opacity="0.9" ` +
      `text-anchor="start" font-family="${escapeXML(family)}">${y}</text>`,
    );
  }
  return parts.join("");
}

// ---------------------------------------------------- public API

/**
 * Resolve the print-area dimensions, evaluating expressions against the
 * variable scope. Always returns positive finite numbers (falls back to 1
 * if the expression is invalid so we never produce a degenerate viewBox).
 */
export function resolveDims(cfg: LabelConfig): { widthMm: number; heightMm: number } {
  const scope = makeScope(cfg);
  const w = num(evalExpr(cfg.print_area.width_mm,  scope), 0);
  const h = num(evalExpr(cfg.print_area.height_mm, scope), 0);
  return {
    widthMm:  w > 0 ? w : 1,
    heightMm: h > 0 ? h : 1,
  };
}

export function renderSVG(cfg: LabelConfig, opts?: { debug?: boolean }): string {
  const { widthMm: W, heightMm: H } = resolveDims(cfg);
  const dpi = cfg.output?.dpi ?? 300;
  const debug = opts?.debug ?? false;

  const scope = makeScope(cfg);
  const family = "Helvetica Neue, Helvetica, Arial, sans-serif";

  const inner = cfg.scene.map((n) => renderNode(n, scope, dpi)).join("");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" ` +
    `viewBox="0 0 ${W} ${H}" ` +
    `width="100%" preserveAspectRatio="xMidYMid meet" ` +
    `shape-rendering="geometricPrecision" text-rendering="geometricPrecision">` +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="white"/>` +
    inner +
    (debug ? debugOverlay(W, H, family) : "") +
    `</svg>`
  );
}

export async function renderPNG(cfg: LabelConfig, opts?: { debug?: boolean }): Promise<Blob> {
  const svg = renderSVG(cfg, opts);
  const dpi = cfg.output?.dpi ?? 300;
  const { widthMm, heightMm } = resolveDims(cfg);
  const pxPerMm = dpi / 25.4;
  const W = Math.round(widthMm  * pxPerMm);
  const H = Math.round(heightMm * pxPerMm);

  const blob = new Blob([svg], { type: "image/svg+xml" });
  const url  = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();

    let canvas: HTMLCanvasElement | OffscreenCanvas;
    if (typeof OffscreenCanvas !== "undefined") {
      canvas = new OffscreenCanvas(W, H);
    } else {
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      canvas = c;
    }
    const ctx = canvas.getContext("2d") as
      | CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error("no 2d canvas context");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);

    if (canvas instanceof OffscreenCanvas) {
      return await canvas.convertToBlob({ type: "image/png" });
    }
    return await new Promise<Blob>((resolveBlob, reject) => {
      (canvas as HTMLCanvasElement).toBlob((b) => {
        if (b) resolveBlob(b); else reject(new Error("toBlob returned null"));
      }, "image/png");
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Useful internally: count how many physical labels are described, for the size pill.
export function countLabels(cfg: LabelConfig): number {
  // Heuristic: top-level "repeat" or any repeat that maps over a list var named
  // something like "items"/"labels". Fallback to length of any list variable.
  if (!cfg.variables) return 0;
  for (const v of Object.values(cfg.variables)) {
    if (v.type === "list") return v.value.length;
  }
  return 0;
}
