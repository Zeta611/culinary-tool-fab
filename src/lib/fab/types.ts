export type FabMode = 'full' | '2.5d';

/** Geometry runs per agent: the parts agent, and each part's tool agent. */
export const MAX_RUNS = { parts: 8, tools: 4, edit: 4 } as const;
/** parts: decompose the dish; tools: one part's tools; edit: rewrite one part on request */
export type FabStage = 'parts' | 'tools' | 'edit';

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface Instance {
  x: number;
  y: number;
  z: number;
  /** tilt about x in degrees, applied first; 90 stands a flat piece upright facing the viewer */
  rotX: number;
  /** rotation about z in degrees, applied after rotX */
  rotZ: number;
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export type Pt = [number, number];

/** A placed piece of a part: which part, and which of its instances. */
export interface PieceRef {
  partId: string;
  instance?: number;
}

/** A chef's direct edits to one part, applied on top of the parts script. */
export interface PartEdit {
  removed?: boolean;
  name?: string;
  material?: string;
  color?: string;
  /** replaces the script's placements */
  instances?: Instance[];
  /** stretch about the part's own origin; the base stays on z = 0 */
  scale?: [number, number, number];
  /** per layer index: reshaped outline (part-local mm, before scale) and/or thickness */
  layers?: Record<number, { contours?: Pt[][]; height?: number }>;
}

export type Edits = Record<string, PartEdit>;

/** Everything that defines the parts: the agent's script plus what was changed on top of it. */
export interface PartsSource {
  code: string;
  mode: FabMode;
  /** AI rewrites of single parts: code blocks run after the script, each re-registering one part */
  patches?: Record<string, string>;
  edits?: Edits;
}

export interface PartResult {
  id: string;
  name: string;
  material: string;
  color: string;
  envelope: boolean;
  /** 'layers' = stacked 2D extrusions (cutter/stencil friendly), 'solid' = free-form 3D */
  kind: 'layers' | 'solid';
  easy: boolean;
  notes: string;
  /** contours: the layer outline in part-local mm before scale (what the outline editor edits) */
  layers: { z0: number; height: number; area: number; contours: Pt[][] }[];
  /** stretch applied by edits */
  scale: [number, number, number];
  instances: Instance[];
  mesh: MeshData;
  stats: {
    size: [number, number, number];
    bounds: Bounds;
    volume: number;
    status: string;
    genus: number;
    /** share of volume that would be trapped pulling the part up out of an open-face mould */
    undercut: number;
  };
  warnings: string[];
}

export interface PartsRun {
  ok: boolean;
  error?: string;
  logs: string[];
  parts: PartResult[];
  issues: string[];
  /** the pieces each issue is about, index-aligned with issues */
  issueRefs: PieceRef[][];
}

export type ToolKind = 'cutter' | 'stencil' | 'open_mold' | 'silicone_box';

export interface ToolSpec {
  id: string;
  kind: ToolKind;
  partId: string;
  /** layer index for layered parts (cutter / stencil source) */
  layer?: number;
  /** stencil pattern source */
  source?: 'outline' | 'top' | 'polygons';
  /** custom stencil pattern in part-local mm, outer contours counter-clockwise */
  polygons?: [number, number][][];
  /** open_mold: which face of the part sits at the mould opening */
  opening?: 'base' | 'top';
  params?: Record<string, number>;
  purpose?: string;
}

export interface ToolResult {
  id: string;
  kind: ToolKind;
  partId: string;
  name: string;
  purpose: string;
  mesh: MeshData;
  stats: { size: [number, number, number]; volume: number; status: string };
  warnings: string[];
  /** 2D outline of the cut / pattern, for reference */
  svg?: string;
}

export interface ToolsRun {
  ok: boolean;
  error?: string;
  tools: ToolResult[];
  issues: string[];
}

export interface RenderImage {
  label: string;
  url: string;
}
