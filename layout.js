/* layout.js — Drap (Diagram + Graph) v1.2
   Built-in auto-layout algorithms (no deps). ES module.

   v1.2 includes:
   - layoutFlow(diagram, options): simple DAG-ish flow layout (handles cycles conservatively)
*/

import { ensureDefaults } from "./model.js";

/**
 * Flow layout: tries to place nodes in columns/rows based on graph distances.
 * This is deterministic, lightweight, and works reasonably for state/flow diagrams.
 *
 * options:
 * - dir: "LR" | "RL" | "TB" | "BT"
 * - spacingX: number
 * - spacingY: number
 * - respectLocked: boolean (if node.data.locked === true, keep its position)
 */
export function layoutFlow(diagram, options = {}) {
  const d = ensureDefaults(diagram);

  const dir = (options.dir || d.layout.flowDir || "LR").toUpperCase();
  const spacingX = Number(options.spacingX ?? d.layout.spacingX ?? 180);
  const spacingY = Number(options.spacingY ?? d.layout.spacingY ?? 96);
  const respectLocked = !!options.respectLocked;

  const nodeIds = Object.keys(d.nodes);
  if (!nodeIds.length) return;

  const edges = Object.values(d.edges);

  // Build adjacency
  const out = new Map(nodeIds.map(id => [id, []]));
  const incoming = new Map(nodeIds.map(id => [id, 0]));
  for (const e of edges) {
    if (!d.nodes[e.from] || !d.nodes[e.to]) continue;
    out.get(e.from).push(e.to);
    incoming.set(e.to, (incoming.get(e.to) || 0) + 1);
  }

  // Rank nodes using Kahn topological-like layering.
  // For cycles, remaining nodes will be placed in later layers.
  const layer = new Map();
  const q = [];
  for (const id of nodeIds) {
    if ((incoming.get(id) || 0) === 0) q.push(id);
  }

  // If all nodes have incoming (cycle), start from a stable seed
  if (q.length === 0) {
    q.push(...nodeIds.slice().sort((a, b) => a.localeCompare(b)).slice(0, 1));
  }

  // Multi-source BFS for layering
  for (const id of q) layer.set(id, 0);

  const seen = new Set();
  while (q.length) {
    const u = q.shift();
    seen.add(u);
    const lu = layer.get(u) ?? 0;
    for (const v of out.get(u) || []) {
      const nextL = Math.max(layer.get(v) ?? 0, lu + 1);
      layer.set(v, nextL);
      // reduce incoming for topo-like progress
      incoming.set(v, (incoming.get(v) || 0) - 1);
      if ((incoming.get(v) || 0) <= 0 && !seen.has(v)) q.push(v);
    }
  }

  // Any unlayered nodes (disconnected/cycles) -> assign after max layer
  let maxL = 0;
  for (const id of nodeIds) maxL = Math.max(maxL, layer.get(id) ?? 0);
  for (const id of nodeIds) {
    if (!layer.has(id)) {
      maxL += 1;
      layer.set(id, maxL);
    }
  }

  // Group nodes by layer
  const groups = new Map(); // layer -> [id...]
  for (const id of nodeIds) {
    const l = layer.get(id) ?? 0;
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l).push(id);
  }

  // Stable ordering within layers: try to minimize crossings using barycenter heuristic (one pass)
  const sortedLayers = Array.from(groups.keys()).sort((a, b) => a - b);
  for (let i = 1; i < sortedLayers.length; i++) {
    const L = sortedLayers[i];
    const prev = groups.get(sortedLayers[i - 1]) || [];
    const prevIndex = new Map(prev.map((id, idx) => [id, idx]));

    const cur = groups.get(L) || [];
    cur.sort((a, b) => barycenter(a, prevIndex, edges) - barycenter(b, prevIndex, edges) || a.localeCompare(b));
    groups.set(L, cur);
  }

  // Compute positions.
  // For each layer, stack nodes in the orthogonal direction by their sizes.
  // We'll center layers around 0 in the orthogonal axis.
  const placements = new Map(); // id -> {x,y}
  const layerSizes = new Map(); // L -> max size in flow direction

  for (const L of sortedLayers) {
    let maxFlow = 0;
    for (const id of groups.get(L)) {
      const n = d.nodes[id];
      if (!n) continue;
      const flowSize = (dir === "LR" || dir === "RL") ? n.geom.w : n.geom.h;
      maxFlow = Math.max(maxFlow, flowSize);
    }
    layerSizes.set(L, maxFlow);
  }

  // Determine origin offsets (start at 160,160 like demo)
  const origin = { x: 160, y: 160 };

  // Flow coordinate per layer
  let accum = 0;
  const layerFlowPos = new Map();
  for (const L of sortedLayers) {
    const size = layerSizes.get(L) || 0;
    layerFlowPos.set(L, accum);
    accum += size + spacingX; // temporarily spacingX; adjusted later depending on direction
  }

  for (const L of sortedLayers) {
    const ids = groups.get(L) || [];
    // Determine total orth span
    const orthSizes = ids.map(id => {
      const n = d.nodes[id];
      return (dir === "LR" || dir === "RL") ? n.geom.h : n.geom.w;
    });

    const totalOrth = orthSizes.reduce((a, b) => a + b, 0) + Math.max(0, ids.length - 1) * spacingY;

    // Start centered around origin
    let orthCursor = -totalOrth / 2;

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const n = d.nodes[id];
      if (!n) continue;

      const locked = respectLocked && n.data && n.data.locked === true;
      if (locked) continue;

      const flow = layerFlowPos.get(L) || 0;
      const orthSize = orthSizes[i] || 0;

      const orth = orthCursor;
      orthCursor += orthSize + spacingY;

      // compute x,y based on direction
      const pos = computeXY(dir, origin, flow, orth);
      placements.set(id, pos);
    }
  }

  // Apply placements
  for (const [id, pos] of placements.entries()) {
    const n = d.nodes[id];
    if (!n) continue;

    // keep node top-left; pos is intended as top-left
    n.geom.x = Math.round(pos.x);
    n.geom.y = Math.round(pos.y);
  }

  // Update layout meta
  d.layout.mode = "flow";
  d.layout.flowDir = dir;
  d.layout.spacingX = spacingX;
  d.layout.spacingY = spacingY;
}

/* ------------------------------ Helpers ------------------------------ */

function barycenter(nodeId, prevIndex, edges) {
  // average index of its predecessors in prev layer
  const preds = [];
  for (const e of edges) {
    if (e.to === nodeId && prevIndex.has(e.from)) preds.push(prevIndex.get(e.from));
  }
  if (!preds.length) return 1e9;
  return preds.reduce((a, b) => a + b, 0) / preds.length;
}

function computeXY(dir, origin, flow, orth) {
  // flow: grows positive from origin in LR/TB; reversed in RL/BT
  // orth: centered around origin in perpendicular axis
  if (dir === "LR") return { x: origin.x + flow, y: origin.y + orth };
  if (dir === "RL") return { x: origin.x - flow, y: origin.y + orth };
  if (dir === "TB") return { x: origin.x + orth, y: origin.y + flow };
  if (dir === "BT") return { x: origin.x + orth, y: origin.y - flow };
  return { x: origin.x + flow, y: origin.y + orth };
}
