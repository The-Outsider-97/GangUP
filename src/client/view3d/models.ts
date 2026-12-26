/** The 3D models as `tools/models_to_web.py` writes them: one description (`models.json`) and one block of vertices and indices (`models.bin`). Checked on loading: a damaged
 *  or missing file is an error with a reason, and the game goes on in 2D. */
export const MODEL_FORMAT = 'gangup.models/1';
export const STRIDE = 12; // bytes per vertex: 3 x int16 position, node, material, 3 x int8 normal, one spare

export interface MaterialDef { name: string; color: number[]; emissive: number[]; opacity: number }
/** Position (3) and rotation (4) relative to the parent. */
export type Trs = number[];
export interface ModelDef {
  extent: number; vertices: number; vertexOffset: number; indices: number; indexOffset: number; wide: boolean;
  /** indices up to here are opaque, the rest is see-through */
  solid: number;
  nodes: { name: string; parent: number; rest: Trs }[];
  points: Record<string, { node: number; at: number[] }>;
  poses: Record<string, Trs[]>;
  bounds: [number[], number[]];
  /** units only: the farthest any part is from the unit's axis, and the radius of its wheel, in the model's own metres */
  reach?: number; wheel?: number;
}
export interface ModelPack { format: string; bytes: number; materials: MaterialDef[]; models: Record<string, ModelDef>; data: ArrayBuffer }

/** What the 3D view cannot do without. */
export const REQUIRED = ['minion', 'main', 'crate_closed'] as const;
const POSES = ['gun', 'sword', 'swing'] as const;

export function checkPack(json: Omit<ModelPack, 'data'>, data: ArrayBuffer): ModelPack {
  if (json?.format !== MODEL_FORMAT) throw new Error(`the models have format ${String(json?.format)}, this game reads ${MODEL_FORMAT}`);
  if (data.byteLength !== json.bytes) throw new Error(`models.bin has ${data.byteLength} bytes instead of ${json.bytes}`);
  if (json.materials.length > 32) throw new Error('more than 32 materials');
  for (const name of REQUIRED) if (!json.models[name]) throw new Error(`the model ${name} is missing`);
  for (const [name, m] of Object.entries(json.models)) {
    if (m.vertexOffset + m.vertices * STRIDE > data.byteLength || m.indexOffset + m.indices * (m.wide ? 4 : 2) > data.byteLength) throw new Error(`the model ${name} is cut off`);
    if (m.nodes.length > 15) throw new Error(`the model ${name} has more than 15 moving parts`);
    m.nodes.forEach((n, i) => { if (n.parent >= i) throw new Error(`the parts of ${name} are out of order`); });
  }
  for (const unit of ['minion', 'main']) for (const pose of POSES) if (json.models[unit].poses[pose]?.length !== json.models[unit].nodes.length) throw new Error(`the model ${unit} has no pose ${pose}`);
  for (const unit of ['minion', 'main']) if (!json.models[unit].reach || !json.models[unit].wheel) throw new Error(`the model ${unit} has no size`);
  return { ...json, data };
}

export async function loadModels(base = 'assets/models/'): Promise<ModelPack> {
  const get = async (f: string): Promise<Response> => { const r = await fetch(base + f); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r; };
  const [json, bin] = await Promise.all([get('models.json').then((r) => r.json()), get('models.bin').then((r) => r.arrayBuffer())]);
  return checkPack(json as Omit<ModelPack, 'data'>, bin);
}
