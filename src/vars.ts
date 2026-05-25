// Render the variables panel from a parsed config.
// On every change, mutates the parsed config in place and calls onChange.

import type {
  EnumVar, LabelConfig, ListItemPrimitive, ListVar, NumberVar, Variable,
} from "./types.ts";

export interface VarsPanelHandle {
  /** Re-render the panel from a fresh config. */
  setConfig(cfg: LabelConfig): void;
}

export function mountVarsPanel(
  root: HTMLElement,
  initial: LabelConfig,
  onChange: (cfg: LabelConfig) => void,
): VarsPanelHandle {
  let cfg: LabelConfig = initial;

  function notify() { onChange(cfg); }

  function makeRow(name: string, label: HTMLElement | string, control: HTMLElement): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "var-row";
    const lab = document.createElement("label");
    lab.className = "var-label";
    if (typeof label === "string") lab.textContent = label;
    else lab.appendChild(label);
    lab.title = name;
    row.append(lab, control);
    return row;
  }

  function numberControl(_name: string, v: NumberVar, set: (val: number) => void): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "flex items-center gap-1.5 w-full";
    const input = document.createElement("input");
    input.type = "number";
    input.className = "var-input flex-1";
    input.value = String(v.value);
    if (v.min  !== undefined) input.min  = String(v.min);
    if (v.max  !== undefined) input.max  = String(v.max);
    input.step = String(v.step ?? (v.type === "int" ? 1 : 0.1));
    input.addEventListener("input", () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) { set(v.type === "int" ? Math.round(n) : n); notify(); }
    });
    wrap.appendChild(input);
    if (v.unit || v.type === "mm") {
      const unit = document.createElement("span");
      unit.className = "var-unit";
      unit.textContent = v.unit ?? "mm";
      wrap.appendChild(unit);
    }
    return wrap;
  }

  function stringControl(_name: string, v: { value: string; multiline?: boolean }, set: (s: string) => void): HTMLElement {
    const input = v.multiline ? document.createElement("textarea") : document.createElement("input");
    input.className = "var-input w-full";
    if (input instanceof HTMLInputElement) input.type = "text";
    input.value = v.value;
    input.addEventListener("input", () => { set(input.value); notify(); });
    return input;
  }

  function boolControl(_name: string, v: { value: boolean }, set: (b: boolean) => void): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "size-4 accent-blue-600";
    input.checked = v.value;
    input.addEventListener("change", () => { set(input.checked); notify(); });
    return input;
  }

  function enumControl(_name: string, v: EnumVar, set: (val: string | number) => void): HTMLElement {
    const sel = document.createElement("select");
    sel.className = "var-input w-full";
    v.options.forEach((opt, i) => {
      const o = document.createElement("option");
      o.value = String(opt);
      o.textContent = v.optionLabels?.[i] ?? String(opt);
      if (opt === v.value) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener("change", () => {
      const sV = sel.value;
      const orig = v.options.find((o) => String(o) === sV);
      set(orig ?? sV);
      notify();
    });
    return sel;
  }

  function colorControl(_name: string, v: { value: string }, set: (s: string) => void): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "flex items-center gap-1.5";
    const sw = document.createElement("input");
    sw.type = "color";
    sw.className = "size-7 rounded border border-zinc-300";
    sw.value = looksLikeHex(v.value) ? v.value : "#000000";
    const text = document.createElement("input");
    text.type = "text";
    text.className = "var-input flex-1";
    text.value = v.value;
    sw.addEventListener("input",   () => { text.value = sw.value; set(sw.value); notify(); });
    text.addEventListener("input", () => { set(text.value); if (looksLikeHex(text.value)) sw.value = text.value; notify(); });
    wrap.append(sw, text);
    return wrap;
  }

  function listControl(name: string, v: ListVar): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "var-list";

    const itemSchema = v.itemSchema;
    const isObject = typeof itemSchema === "object";

    function blank(): unknown {
      if (!isObject) {
        switch (itemSchema as ListItemPrimitive) {
          case "number": return 0;
          case "bool":   return false;
          default:       return "";
        }
      }
      const out: Record<string, unknown> = {};
      for (const [k, t] of Object.entries(itemSchema as Record<string, ListItemPrimitive>)) {
        out[k] = t === "number" ? 0 : t === "bool" ? false : "";
      }
      return out;
    }

    function rerender() {
      wrap.innerHTML = "";
      if (isObject) {
        const head = document.createElement("div");
        head.className = "var-list-head";
        for (const k of Object.keys(itemSchema as Record<string, ListItemPrimitive>)) {
          const c = document.createElement("span"); c.textContent = k; head.appendChild(c);
        }
        head.appendChild(document.createElement("span"));
        wrap.appendChild(head);
      }
      v.value.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "var-list-row";
        if (isObject) {
          for (const [k, t] of Object.entries(itemSchema as Record<string, ListItemPrimitive>)) {
            const inp = document.createElement("input");
            inp.className = "var-input min-w-0";
            inp.type = t === "number" ? "number" : t === "bool" ? "checkbox" : "text";
            const obj = item as Record<string, unknown>;
            if (t === "bool") (inp as HTMLInputElement).checked = !!obj[k];
            else inp.value = String(obj[k] ?? "");
            inp.addEventListener("input", () => {
              if (t === "number") obj[k] = Number(inp.value);
              else if (t === "bool") obj[k] = (inp as HTMLInputElement).checked;
              else obj[k] = inp.value;
              notify();
            });
            row.appendChild(inp);
          }
        } else {
          const t = itemSchema as ListItemPrimitive;
          const inp = document.createElement("input");
          inp.className = "var-input flex-1";
          inp.type = t === "number" ? "number" : t === "bool" ? "checkbox" : "text";
          if (t === "bool") (inp as HTMLInputElement).checked = !!(item as boolean);
          else inp.value = String(item ?? "");
          inp.addEventListener("input", () => {
            if (t === "number") v.value[idx] = Number(inp.value);
            else if (t === "bool") v.value[idx] = (inp as HTMLInputElement).checked;
            else v.value[idx] = inp.value;
            notify();
          });
          row.appendChild(inp);
        }
        const del = document.createElement("button");
        del.className = "btn btn-ghost btn-icon var-list-del";
        del.title = "Remove";
        del.innerHTML = `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 8h10"/></svg>`;
        del.addEventListener("click", () => {
          v.value.splice(idx, 1);
          rerender();
          notify();
        });
        row.appendChild(del);
        wrap.appendChild(row);
      });
      const add = document.createElement("button");
      add.className = "btn btn-ghost text-xs w-full justify-center mt-1";
      add.textContent = `+ add ${name}`;
      add.addEventListener("click", () => {
        v.value.push(blank() as never);
        rerender();
        notify();
      });
      wrap.appendChild(add);
    }
    rerender();
    return wrap;
  }

  function controlFor(name: string, v: Variable): HTMLElement {
    switch (v.type) {
      case "number": case "int": case "mm":
        return numberControl(name, v, (val) => { v.value = val; });
      case "string":
        return stringControl(name, v, (val) => { v.value = val; });
      case "bool":
        return boolControl(name, v, (val) => { v.value = val; });
      case "enum":
        return enumControl(name, v, (val) => { v.value = val; });
      case "color":
        return colorControl(name, v, (val) => { v.value = val; });
      case "list":
        return listControl(name, v);
    }
  }

  function rerender() {
    root.innerHTML = "";
    if (!cfg.variables || Object.keys(cfg.variables).length === 0) {
      const empty = document.createElement("div");
      empty.className = "text-xs text-zinc-400 italic px-3 py-4 text-center";
      empty.textContent = "no variables";
      root.appendChild(empty);
      return;
    }
    for (const [name, v] of Object.entries(cfg.variables)) {
      const labelText = v.label ?? name;
      const ctl = controlFor(name, v);
      // List vars get a wider full-row treatment.
      if (v.type === "list") {
        const block = document.createElement("div");
        block.className = "var-block";
        const head = document.createElement("div");
        head.className = "var-label-row";
        head.textContent = labelText;
        block.append(head, ctl);
        root.appendChild(block);
      } else {
        root.appendChild(makeRow(name, labelText, ctl));
      }
    }
  }

  rerender();

  return {
    setConfig(next) { cfg = next; rerender(); },
  };
}

function looksLikeHex(s: string): boolean {
  return /^#([0-9a-fA-F]{3}){1,2}$/.test(s);
}
