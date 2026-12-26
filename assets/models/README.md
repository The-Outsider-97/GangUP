# GangUP 3D models (blockouts)
The game does not read the `.sgeo` files but `web/models.json` and `web/models.bin`. After changing a model:
    python tools/models_to_web.py      (from the GangUP folder; needs numpy and fast-simplification)
    npm run build
A final model replaces a blockout without a change of code when it keeps the file name, the names and pivots of its moving parts and the material name `team` (see the top of `tools/models_to_web.py`).
Units are scaled to stay inside their colliders, whatever size they are built in. The simple versions for a distance (minion 3,000, Main 5,000 triangles at most) are made by the converter;
put a `minion_far.sgeo` or `main_far.sgeo` here to use your own.
The containers 2x3, 2x4, 2x5, 2x6, 3x3, 3x4 and 3x6 together fill every cover of the six maps. A new map with other sizes may need another one: add it to `SIZES` in `source/build_blockout.py`.
`arena.sgeo`, the `*_chunks` and the opened crates are not used by the game.

The `.sgeo` files open in SPADRA > Modeller. Metres, +Z up, units face -Y, origin on the ground.
Rebuild (scripts are in `source/`): set SLAI_ROOT to the SLAI checkout that holds applications/SPADRA, then
    python build_blockout.py --all      (writes to ./out; create that folder first; --containers builds only those)
    python build_arena.py
    python check_clear.py
Needs trimesh, manifold3d, shapely, rtree and numpy.
