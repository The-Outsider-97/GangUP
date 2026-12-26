/** The 3D models as `tools/models_to_web.py` writes them: one description (`models.json`) and one block of vertices and indices (`models.bin`). Checked on loading: a damaged
 *  or missing file is an error with a reason, and the game goes on in 2D. */
export const MODEL_FORMAT = 'gangup.models/1';
export const STRIDE = 12; // bytes per vertex: 3 x int16 position, node, material, 3 x int8 normal, one spare
/** What the 3D view cannot do without. */
export const REQUIRED = ['minion', 'main', 'crate_closed'];
const POSES = ['gun', 'sword', 'swing'];
export function checkPack(json, data) {
    if (json?.format !== MODEL_FORMAT)
        throw new Error(`the models have format ${String(json?.format)}, this game reads ${MODEL_FORMAT}`);
    if (data.byteLength !== json.bytes)
        throw new Error(`models.bin has ${data.byteLength} bytes instead of ${json.bytes}`);
    if (json.materials.length > 32)
        throw new Error('more than 32 materials');
    for (const name of REQUIRED)
        if (!json.models[name])
            throw new Error(`the model ${name} is missing`);
    for (const [name, m] of Object.entries(json.models)) {
        if (m.vertexOffset + m.vertices * STRIDE > data.byteLength || m.indexOffset + m.indices * (m.wide ? 4 : 2) > data.byteLength)
            throw new Error(`the model ${name} is cut off`);
        if (m.nodes.length > 15)
            throw new Error(`the model ${name} has more than 15 moving parts`);
        m.nodes.forEach((n, i) => { if (n.parent >= i)
            throw new Error(`the parts of ${name} are out of order`); });
    }
    for (const unit of ['minion', 'main'])
        for (const pose of POSES)
            if (json.models[unit].poses[pose]?.length !== json.models[unit].nodes.length)
                throw new Error(`the model ${unit} has no pose ${pose}`);
    for (const unit of ['minion', 'main'])
        if (!json.models[unit].reach || !json.models[unit].wheel)
            throw new Error(`the model ${unit} has no size`);
    return { ...json, data };
}
export async function loadModels(base = 'assets/models/') {
    const get = async (f) => { const r = await fetch(base + f); if (!r.ok)
        throw new Error(`${f}: ${r.status}`); return r; };
    const [json, bin] = await Promise.all([get('models.json').then((r) => r.json()), get('models.bin').then((r) => r.arrayBuffer())]);
    return checkPack(json, bin);
}
//# sourceMappingURL=models.js.map