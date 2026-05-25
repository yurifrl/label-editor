// Shared label-editor types (schema v2: scene graph + typed variables).

// ---------------------------------------------------- variables

export interface VarBase {
  label?: string;
  description?: string;
}

export interface NumberVar extends VarBase {
  type: "number" | "int" | "mm";
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}
export interface StringVar extends VarBase {
  type: "string";
  value: string;
  multiline?: boolean;
}
export interface BoolVar extends VarBase {
  type: "bool";
  value: boolean;
}
export interface EnumVar extends VarBase {
  type: "enum";
  value: string | number;
  options: Array<string | number>;
  optionLabels?: string[];
}
export interface ColorVar extends VarBase {
  type: "color";
  value: string;
}

export type ListItemPrimitive = "string" | "number" | "bool";
export interface ListVar extends VarBase {
  type: "list";
  /** Items may be primitives, or objects whose fields are primitives. */
  itemSchema: ListItemPrimitive | Record<string, ListItemPrimitive>;
  value: Array<string | number | boolean | Record<string, string | number | boolean>>;
}

export type Variable =
  | NumberVar | StringVar | BoolVar | EnumVar | ColorVar | ListVar;

export type VarType = Variable["type"];

// ---------------------------------------------------- scene graph

export type Expr = string | number;   // string starts with "$" or "=" for evaluation; otherwise literal
export type Color = string;            // CSS colour or "none"

export interface NodeCommon {
  id?: string;
  visible?: boolean;
}

export interface RectNode extends NodeCommon {
  type: "rect";
  x: Expr; y: Expr; w: Expr; h: Expr;
  fill?: Expr;
  stroke?: Expr;
  strokeWidth?: Expr;
  rx?: Expr;
  opacity?: Expr;
}

export interface LineNode extends NodeCommon {
  type: "line";
  x1: Expr; y1: Expr; x2: Expr; y2: Expr;
  stroke?: Expr;
  strokeWidth?: Expr;
}

export interface CircleNode extends NodeCommon {
  type: "circle";
  cx: Expr; cy: Expr; r: Expr;
  fill?: Expr;
  stroke?: Expr;
  strokeWidth?: Expr;
}

export interface PathNode extends NodeCommon {
  type: "path";
  d: string;
  fill?: Expr;
  stroke?: Expr;
  strokeWidth?: Expr;
}

export interface TextNode extends NodeCommon {
  type: "text";
  x: Expr; y: Expr;
  content: Expr;
  fontFamily?: Expr;
  fontSize?: Expr;
  fontWeight?: Expr;
  fill?: Expr;
  textAnchor?: "start" | "middle" | "end";
  dominantBaseline?: "auto" | "central" | "hanging" | "alphabetic";
  rotate?: Expr;            // degrees, pivot at (x,y)
  /** When set, the rendered text is shrunk to fit a w_mm × h_mm box. */
  fitToBox?: { w: Expr; h?: Expr };
}

export interface GroupNode extends NodeCommon {
  type: "group";
  transform?: string;
  children: SceneNode[];
}

export interface RepeatNode extends NodeCommon {
  type: "repeat";
  /** Var ref to a list, e.g. "$items". Optional when `times` is provided. */
  items?: string;
  /** Repeat the iteration N times. If `items` is also given, the list is
   * iterated `times` times (so length = items.length * times). */
  times?: Expr;
  /** Local name bound to the current item value. */
  as: string;
  /** Local name bound to the cumulative 0-based index across all iterations. */
  indexAs?: string;
  /** Local name bound to the index within the items list (0..items.length-1). */
  itemAs?: string;
  /** Local name bound to the times iteration (0..times-1). */
  repeatAs?: string;
  children: SceneNode[];
}

export type SceneNode =
  | RectNode | LineNode | CircleNode | PathNode | TextNode
  | GroupNode | RepeatNode;

// ---------------------------------------------------- top-level config

export interface LabelConfig {
  version: 2;
  print_area: { width_mm: Expr; height_mm: Expr };
  output?: { dpi?: number; filename?: string };
  /** Ordered map (insertion order is honoured in the UI). */
  variables?: Record<string, Variable>;
  scene: SceneNode[];
}

// ---------------------------------------------------- API responses

export interface LabelListItem { name: string; mtime: number; }
export interface ApiError       { error: string; detail?: unknown; }
export interface MtimeResponse  { mtime: number; }
