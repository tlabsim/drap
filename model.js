/* model.js — Drap (Diagram + Graph) v1.2
   Core diagram model + operations (no deps). ES module.
*/

const DG_VERSION = "v0.1";

const DEFAULT_META = {
  title: "Untitled Diagram",
  version: DG_VERSION,
  theme: "dark",
  gridSize: 10,
  background: null,
  _unknown: { directives: [] },
};

const DEFAULT_LAYOUT = {
  mode: "manual",     // "manual" | "flow" | "force"
  flowDir: "LR",      // "LR" | "RL" | "TB" | "BT"
  spacingX: 180,
  spacingY: 96,
  _unknown: {},
};

const DEFAULT_STYLES = {
  classes: {},        // { [className]: StyleObject }
  selectors: {},      // reserved
  _unknown: {},
};

/* ------------------------------ Public API ------------------------------ */

export function createDiagram() {
  return {
    meta: structuredClone(DEFAULT_META),
    layout: structuredClone(DEFAULT_LAYOUT),
    styles: structuredClone(DEFAULT_STYLES),
    nodes: {}, // { [id]: Node }
    edges: {}, // { [id]: Edge }
  };
}

export function ensureDefaults(diagram) {
  const d = diagram && typeof diagram === "object" ? diagram : createDiagram();

  d.meta = deepMerge(structuredClone(DEFAULT_META), d.meta || {});
  d.layout = deepMerge(structuredClone(DEFAULT_LAYOUT), d.layout || {});
  d.styles = deepMerge(structuredClone(DEFAULT_STYLES), d.styles || {});
  d.nodes = d.nodes && typeof d.nodes === "object" ? d.nodes : {};
  d.edges = d.edges && typeof d.edges === "object" ? d.edges : {};

  // Normalize nodes
  for (const id of Object.keys(d.nodes)) {
    d.nodes[id] = normalizeNode(d.nodes[id], id);
  }

  // Normalize edges (and drop broken ones)
  for (const id of Object.keys(d.edges)) {
    const e = normalizeEdge(d.edges[id], id);
    if (!d.nodes[e.from] || !d.nodes[e.to]) {
      delete d.edges[id];
      continue;
    }
    d.edges[id] = e;
  }

  // Ensure classes are objects
  d.styles.classes = d.styles.classes && typeof d.styles.classes === "object" ? d.styles.classes : {};
  return d;
}

export function addNode(diagram, nodeSpec = {}) {
  const d = ensureDefaults(diagram);
  const requestedId = safeId(nodeSpec.id);
  const id = requestedId && !d.nodes[requestedId] ? requestedId : createId("N", d.nodes);

  const n = normalizeNode(
    {
      id,
      type: nodeSpec.type || "state",
      label: nodeSpec.label ?? "State",
      geom: nodeSpec.geom || { x: 0, y: 0, w: 150, h: 70, rotation: 0 },
      align: nodeSpec.align || "center",
      ports: nodeSpec.ports ?? null,
      style: nodeSpec.style || { classList: [nodeSpec.type || "state"], inline: {} },
      data: nodeSpec.data || {},
      _unknown: nodeSpec._unknown || {},
    },
    id
  );

  d.nodes[id] = n;
  return id;
}

export function addEdge(diagram, edgeSpec = {}) {
  const d = ensureDefaults(diagram);

  const from = edgeSpec.from;
  const to = edgeSpec.to;
  if (!from || !to || !d.nodes[from] || !d.nodes[to] || from === to) {
    throw new Error("addEdge: invalid endpoints");
  }

  const requestedId = safeId(edgeSpec.id);
  const id = requestedId && !d.edges[requestedId] ? requestedId : createId("E", d.edges);

  const e = normalizeEdge(
    {
      id,
      from,
      to,
      label: edgeSpec.label ?? "",
      route: edgeSpec.route || { kind: "auto" },
      arrow: edgeSpec.arrow || { start: "none", end: "triangle", size: 10, filled: true },
      style: edgeSpec.style || { classList: ["default"], inline: {} },
      data: edgeSpec.data || {},
      _unknown: edgeSpec._unknown || {},
    },
    id
  );

  d.edges[id] = e;
  return id;
}

export function updateNode(diagram, id, patch = {}) {
  const d = ensureDefaults(diagram);
  const n = d.nodes[id];
  if (!n) return false;

  const next = deepMerge(structuredClone(n), patch);

  // Keep identity stable
  next.id = id;

  // Normalize key sub-objects
  next.geom = normalizeGeom(next.geom, n.geom);
  next.style = normalizeStyle(next.style, n.style);

  d.nodes[id] = normalizeNode(next, id);

  // If node type changed and no explicit classes provided, keep type class in list
  if (patch.type && !patch.style?.classList) {
    const set = new Set(d.nodes[id].style.classList);
    set.add(patch.type);
    d.nodes[id].style.classList = Array.from(set);
  }

  return true;
}

export function updateEdge(diagram, id, patch = {}) {
  const d = ensureDefaults(diagram);
  const e = d.edges[id];
  if (!e) return false;

  const next = deepMerge(structuredClone(e), patch);
  next.id = id;

  // Prevent breaking endpoints
  if (next.from && !d.nodes[next.from]) next.from = e.from;
  if (next.to && !d.nodes[next.to]) next.to = e.to;
  if (next.from === next.to) { next.from = e.from; next.to = e.to; }

  next.route = normalizeRoute(next.route, e.route);
  next.arrow = normalizeArrow(next.arrow, e.arrow);
  next.style = normalizeStyle(next.style, e.style);

  d.edges[id] = normalizeEdge(next, id);
  return true;
}

export function removeNode(diagram, id) {
  const d = ensureDefaults(diagram);
  if (!d.nodes[id]) return false;

  delete d.nodes[id];

  // remove incident edges
  for (const eid of Object.keys(d.edges)) {
    const e = d.edges[eid];
    if (e.from === id || e.to === id) delete d.edges[eid];
  }
  return true;
}

export function removeEdge(diagram, id) {
  const d = ensureDefaults(diagram);
  if (!d.edges[id]) return false;
  delete d.edges[id];
  return true;
}

/**
 * Duplicate selected node or edge.
 * For node: duplicates the node only (does NOT clone connected edges).
 * For edge: duplicates the edge between same endpoints.
 */
export function duplicateSelection(diagram, selection, { dx = 24, dy = 24 } = {}) {
  const d = ensureDefaults(diagram);
  if (!selection || selection.type === "none") return null;

  if (selection.type === "node") {
    const src = d.nodes[selection.id];
    if (!src) return null;
    const id = createId("N", d.nodes);

    const copy = structuredClone(src);
    copy.id = id;
    copy.geom = { ...copy.geom, x: copy.geom.x + dx, y: copy.geom.y + dy };
    d.nodes[id] = normalizeNode(copy, id);
    return { type: "node", id };
  }

  if (selection.type === "edge") {
    const src = d.edges[selection.id];
    if (!src) return null;
    const id = createId("E", d.edges);

    const copy = structuredClone(src);
    copy.id = id;
    d.edges[id] = normalizeEdge(copy, id);
    return { type: "edge", id };
  }

  return null;
}

export function getBounds(diagram) {
  const d = ensureDefaults(diagram);
  const ids = Object.keys(d.nodes);
  if (ids.length === 0) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of ids) {
    const g = d.nodes[id].geom;
    minX = Math.min(minX, g.x);
    minY = Math.min(minY, g.y);
    maxX = Math.max(maxX, g.x + g.w);
    maxY = Math.max(maxY, g.y + g.h);
  }

  // padding for edge labels / arrows
  const pad = 40;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

/* ------------------------------ Normalizers ------------------------------ */

function normalizeNode(n, fallbackId) {
  const id = safeId(n?.id) || fallbackId;
  const type = typeof n?.type === "string" ? n.type : "state";
  const label = n?.label == null ? "" : String(n.label);

  const geom = normalizeGeom(n?.geom, { x: 0, y: 0, w: 150, h: 70, rotation: 0 });
  const align = normalizeAlign(n?.align);
  const style = normalizeStyle(n?.style, { classList: [type], inline: {} });

  const ports = n?.ports ?? null;
  const data = (n?.data && typeof n.data === "object") ? n.data : {};
  const _unknown = (n?._unknown && typeof n._unknown === "object") ? n._unknown : {};

  return { id, type, label, geom, align, ports, style, data, _unknown };
}

function normalizeEdge(e, fallbackId) {
  const id = safeId(e?.id) || fallbackId;
  const from = safeId(e?.from) || "";
  const to = safeId(e?.to) || "";
  const label = e?.label == null ? "" : String(e.label);

  const route = normalizeRoute(e?.route, { kind: "auto" });
  const arrow = normalizeArrow(e?.arrow, { start: "none", end: "triangle", size: 10, filled: true });
  const style = normalizeStyle(e?.style, { classList: ["default"], inline: {} });

  const data = (e?.data && typeof e.data === "object") ? e.data : {};
  const _unknown = (e?._unknown && typeof e._unknown === "object") ? e._unknown : {};

  return { id, from, to, label, route, arrow, style, data, _unknown };
}

function normalizeGeom(geom, fallback) {
  const g = geom && typeof geom === "object" ? geom : {};
  const base = fallback && typeof fallback === "object" ? fallback : { x: 0, y: 0, w: 150, h: 70, rotation: 0 };
  const x = isFiniteNumber(g.x) ? g.x : base.x;
  const y = isFiniteNumber(g.y) ? g.y : base.y;
  const w = isFiniteNumber(g.w) ? Math.max(20, g.w) : base.w;
  const h = isFiniteNumber(g.h) ? Math.max(20, g.h) : base.h;
  const rotation = isFiniteNumber(g.rotation) ? g.rotation : (base.rotation || 0);
  return { x, y, w, h, rotation };
}

function normalizeAlign(a) {
  const v = typeof a === "string" ? a : "center";
  return (v === "left" || v === "right" || v === "top" || v === "bottom" || v === "center") ? v : "center";
}

function normalizeStyle(style, fallback) {
  const s = style && typeof style === "object" ? style : {};
  const base = fallback && typeof fallback === "object" ? fallback : { classList: [], inline: {} };

  const classList = Array.isArray(s.classList)
    ? s.classList.map(String).map(x => x.trim()).filter(Boolean)
    : Array.isArray(base.classList) ? structuredClone(base.classList) : [];

  const inline = (s.inline && typeof s.inline === "object") ? structuredClone(s.inline) : (base.inline && typeof base.inline === "object" ? structuredClone(base.inline) : {});
  return { classList, inline };
}

function normalizeRoute(route, fallback) {
  const r = route && typeof route === "object" ? route : {};
  const base = fallback && typeof fallback === "object" ? fallback : { kind: "auto" };
  const kind = typeof r.kind === "string" ? r.kind : base.kind;
  const safeKind = (kind === "auto" || kind === "straight" || kind === "elbow" || kind === "curve") ? kind : "auto";
  const points = Array.isArray(r.points) ? r.points.filter(p => p && isFiniteNumber(p.x) && isFiniteNumber(p.y)).map(p => ({ x: p.x, y: p.y })) : null;
  const _unknown = (r._unknown && typeof r._unknown === "object") ? r._unknown : (base._unknown || {});
  return { kind: safeKind, points: points?.length ? points : null, _unknown };
}

function normalizeArrow(arrow, fallback) {
  const a = arrow && typeof arrow === "object" ? arrow : {};
  const base = fallback && typeof fallback === "object" ? fallback : { start: "none", end: "triangle", size: 10, filled: true };

  const start = normalizeArrowCap(a.start ?? base.start, true);
  const end = normalizeArrowCap(a.end ?? base.end, false);
  const size = isFiniteNumber(a.size) ? clamp(a.size, 2, 80) : clamp(base.size ?? 10, 2, 80);
  const filled = typeof a.filled === "boolean" ? a.filled : !!base.filled;

  return { start, end, size, filled };
}

function normalizeArrowCap(v, isStart) {
  const s = String(v || "none");
  const allowed = isStart
    ? ["none", "dot", "arrow", "circle"]
    : ["triangle", "vee", "arrow", "none"];
  return allowed.includes(s) ? s : "none";
}

/* ------------------------------ Utils ------------------------------ */

function safeId(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  // allow A, A1, node_1, e-2 etc.
  if (!/^[A-Za-z][A-Za-z0-9_\-]*$/.test(s)) return null;
  return s;
}

function createId(prefix, map) {
  // Finds first available prefix+number (N1, N2...) without scanning too heavy.
  let i = 1;
  while (map[`${prefix}${i}`]) i++;
  return `${prefix}${i}`;
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== "object") return base;
  const out = base && typeof base === "object" ? base : {};
  for (const k of Object.keys(patch)) {
    const pv = patch[k];
    if (pv && typeof pv === "object" && !Array.isArray(pv) && !(pv instanceof Date)) {
      out[k] = deepMerge(out[k] && typeof out[k] === "object" ? out[k] : {}, pv);
    } else {
      out[k] = pv;
    }
  }
  return out;
}

function isFiniteNumber(x) {
  return typeof x === "number" && Number.isFinite(x);
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}
