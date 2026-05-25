// Runtime validation for v2 LabelConfig (scene graph + variables).

import type {
  LabelConfig, ListItemPrimitive, SceneNode, Variable, VarType,
} from "./types.ts";

export class ConfigError extends Error {
  constructor(msg: string) { super(msg); this.name = "ConfigError"; }
}

const VAR_TYPES: ReadonlySet<VarType> = new Set([
  "number", "int", "mm", "string", "bool", "enum", "color", "list",
]);
const NODE_TYPES = new Set([
  "rect", "line", "circle", "path", "text", "group", "repeat",
]);
const PRIMITIVE_ITEM_TYPES: ReadonlySet<ListItemPrimitive> = new Set([
  "string", "number", "bool",
]);

function require(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new ConfigError(msg);
}
function isNumber(x: unknown): x is number { return typeof x === "number" && Number.isFinite(x); }
function isPosNumber(x: unknown): x is number { return isNumber(x) && x > 0; }
function isString(x: unknown): x is string { return typeof x === "string"; }

function validateVariable(name: string, v: unknown): asserts v is Variable {
  require(typeof v === "object" && v !== null, `variables.${name} must be an object`);
  const o = v as Record<string, unknown>;
  require(VAR_TYPES.has(o.type as VarType),
    `variables.${name}.type must be one of ${[...VAR_TYPES].join("|")}`);
  switch (o.type) {
    case "number": case "int": case "mm":
      require(isNumber(o.value), `variables.${name}.value must be a number`);
      if (o.type === "int") require(Number.isInteger(o.value), `variables.${name}.value must be an integer`);
      break;
    case "string":
      require(isString(o.value), `variables.${name}.value must be a string`);
      break;
    case "bool":
      require(typeof o.value === "boolean", `variables.${name}.value must be a boolean`);
      break;
    case "enum":
      require(Array.isArray(o.options) && o.options.length > 0,
        `variables.${name}.options must be a non-empty array`);
      require(o.options.some((opt) => opt === o.value),
        `variables.${name}.value must be one of ${JSON.stringify(o.options)}`);
      break;
    case "color":
      require(isString(o.value), `variables.${name}.value must be a CSS colour string`);
      break;
    case "list": {
      const schema = o.itemSchema;
      const ok = (typeof schema === "string" && PRIMITIVE_ITEM_TYPES.has(schema as ListItemPrimitive))
        || (typeof schema === "object" && schema !== null && !Array.isArray(schema)
            && Object.values(schema).every((t) => typeof t === "string"
                && PRIMITIVE_ITEM_TYPES.has(t as ListItemPrimitive)));
      require(ok, `variables.${name}.itemSchema must be a primitive type or { field: primitive }`);
      require(Array.isArray(o.value), `variables.${name}.value must be an array`);
      break;
    }
  }
}

function validateNode(node: unknown, path: string): asserts node is SceneNode {
  require(typeof node === "object" && node !== null, `${path} must be an object`);
  const n = node as Record<string, unknown>;
  require(typeof n.type === "string" && NODE_TYPES.has(n.type),
    `${path}.type must be one of ${[...NODE_TYPES].join("|")}`);

  switch (n.type) {
    case "rect":
      for (const k of ["x", "y", "w", "h"]) require(n[k] !== undefined, `${path}.${k} required`);
      break;
    case "line":
      for (const k of ["x1", "y1", "x2", "y2"]) require(n[k] !== undefined, `${path}.${k} required`);
      break;
    case "circle":
      for (const k of ["cx", "cy", "r"]) require(n[k] !== undefined, `${path}.${k} required`);
      break;
    case "path":
      require(typeof n.d === "string", `${path}.d must be a string`);
      break;
    case "text":
      for (const k of ["x", "y", "content"]) require(n[k] !== undefined, `${path}.${k} required`);
      break;
    case "group":
      require(Array.isArray(n.children), `${path}.children must be an array`);
      (n.children as unknown[]).forEach((c, i) => validateNode(c, `${path}.children[${i}]`));
      break;
    case "repeat":
      // Either items or times must be present.
      if (n.items !== undefined) {
        require(typeof n.items === "string" && n.items.startsWith("$"),
          `${path}.items must be a "$varname" string`);
      } else {
        require(n.times !== undefined,
          `${path} must have either items or times`);
      }
      require(typeof n.as === "string" && n.as.length > 0,
        `${path}.as must be a non-empty string`);
      require(Array.isArray(n.children), `${path}.children must be an array`);
      (n.children as unknown[]).forEach((c, i) => validateNode(c, `${path}.children[${i}]`));
      break;
  }
}

export function validate(cfg: unknown): asserts cfg is LabelConfig {
  require(typeof cfg === "object" && cfg !== null && !Array.isArray(cfg),
    "config must be a JSON object");
  const c = cfg as Record<string, unknown>;
  require(c.version === 2, "unsupported version (need 2)");

  const pa = c.print_area as Record<string, unknown> | undefined;
  require(pa && typeof pa === "object", "missing print_area");
  for (const k of ["width_mm", "height_mm"] as const) {
    const v = pa[k];
    const ok = (typeof v === "number" && Number.isFinite(v) && v > 0)
            || typeof v === "string";
    require(ok, `print_area.${k} must be a positive number or expression string`);
  }

  if (c.variables !== undefined) {
    require(typeof c.variables === "object" && c.variables !== null && !Array.isArray(c.variables),
      "variables must be an object");
    for (const [name, v] of Object.entries(c.variables as Record<string, unknown>)) {
      require(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
        `variables.${name}: name must be a valid identifier`);
      validateVariable(name, v);
    }
  }

  require(Array.isArray(c.scene), "scene must be an array");
  (c.scene as unknown[]).forEach((n, i) => validateNode(n, `scene[${i}]`));

  if (c.output !== undefined) {
    const o = c.output as Record<string, unknown>;
    require(typeof o === "object" && o !== null, "output must be an object");
    if (o.dpi !== undefined) {
      require(typeof o.dpi === "number" && Number.isInteger(o.dpi) && o.dpi >= 72,
        "output.dpi must be an integer >= 72");
    }
  }
}
