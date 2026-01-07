/* dsl.js — Drap (Diagram + Graph) v1.2
   DGSL (Diagram Graph Share Language) v0.1
   - parseDGSL(text) -> { diagram, warnings, errors }
   - stringifyDGSL(diagram) -> text
   No external dependencies. ES module.
*/

import { createDiagram, ensureDefaults } from "./model.js";

/* ------------------------------ Public API ------------------------------ */

export function parseDGSL(text) {
  const warnings = [];
  const errors = [];

  const diagram = createDiagram();
  const lines = String(text ?? "").split(/\r?\n/);

  let lineNo = 0;

  for (const rawLine of lines) {
    lineNo++;
    const line = stripComments(rawLine).trim();
    if (!line) continue;

    try {
      if (line.startsWith("@diagram")) {
        // @diagram v0.1
        const parts = line.split(/\s+/).filter(Boolean);
        diagram.meta.version = parts[1] ? String(parts[1]).trim() : diagram.meta.version;
        continue;
      }

      if (line.startsWith("@meta")) {
        // @meta title:"X" grid:10 theme:"dark"
        const kv = parseKeyValues(line.slice(5).trim(), { allowBare: true });
        applyMeta(diagram, kv, warnings);
        continue;
      }

      if (line.startsWith("@layout")) {
        // @layout mode:"manual" flowDir:"LR" spacingX:180 spacingY:96
        const kv = parseKeyValues(line.slice(7).trim(), { allowBare: true });
        applyLayout(diagram, kv, warnings);
        continue;
      }

      if (line.startsWith("@style")) {
        // @style .state { fill:#fff; stroke:#000; }
        // @style edge.default { stroke:#cbd5e1; strokeWidth:2; }
        const st = parseStyleDirective(line);
        if (!st) {
          warnings.push(fmt(lineNo, "Unrecognized @style directive (ignored)."));
          diagram.meta._unknown.directives.push({ kind: "style", raw: rawLine });
        } else {
          // store under styles.classes[name] with _scope
          const name = st.name;
          diagram.styles.classes[name] = { ...st.props, _scope: st.scope };
        }
        continue;
      }

      if (line.startsWith("node ")) {
        const node = parseNodeLine(line);
        if (!node) {
          errors.push(fmt(lineNo, "Invalid node statement."));
          continue;
        }
        diagram.nodes[node.id] = node;
        continue;
      }

      if (line.startsWith("edge ")) {
        const edge = parseEdgeLine(line);
        if (!edge) {
          errors.push(fmt(lineNo, "Invalid edge statement."));
          continue;
        }
        diagram.edges[edge.id] = edge;
        continue;
      }

      // Unknown directive / line
      warnings.push(fmt(lineNo, `Unknown statement ignored: ${line.slice(0, 40)}${line.length > 40 ? "…" : ""}`));
      diagram.meta._unknown.directives.push({ kind: "unknown", raw: rawLine });
    } catch (e) {
      errors.push(fmt(lineNo, String(e?.message || e)));
    }
  }

  // Normalize + validate references
  const normalized = ensureDefaults(diagram);

  // Basic validation: drop edges with missing endpoints (ensureDefaults already drops)
  // Add warnings for dropped edges (best-effort)
  for (const id of Object.keys(diagram.edges)) {
    if (!normalized.edges[id]) {
      warnings.push(`Dropped edge "${id}" because its endpoints are missing.`);
    }
  }

  return { diagram: normalized, warnings, errors };
}

export function stringifyDGSL(diagram) {
  const d = ensureDefaults(structuredClone(diagram));

  const out = [];

  out.push(`@diagram ${d.meta.version || "v0.1"}`);

  // META
  const metaParts = [];
  if (d.meta.title) metaParts.push(`title:${q(d.meta.title)}`);
  if (d.meta.gridSize != null) metaParts.push(`grid:${num(d.meta.gridSize)}`);
  if (d.meta.theme) metaParts.push(`theme:${q(d.meta.theme)}`);
  if (d.meta.background) metaParts.push(`background:${q(d.meta.background)}`);
  out.push(`@meta ${metaParts.join(" ")}`.trim());

  // LAYOUT
  const layoutParts = [];
  if (d.layout.mode) layoutParts.push(`mode:${q(d.layout.mode)}`);
  if (d.layout.flowDir) layoutParts.push(`flowDir:${q(d.layout.flowDir)}`);
  if (d.layout.spacingX != null) layoutParts.push(`spacingX:${num(d.layout.spacingX)}`);
  if (d.layout.spacingY != null) layoutParts.push(`spacingY:${num(d.layout.spacingY)}`);
  out.push(`@layout ${layoutParts.join(" ")}`.trim());
  out.push("");

  // STYLES (stable order)
  const styleKeys = Object.keys(d.styles.classes || {}).sort((a, b) => a.localeCompare(b));
  for (const key of styleKeys) {
    const st = d.styles.classes[key] || {};
    const scope = st._scope === "edge" ? "edge" : "node"; // default node-ish
    const header = scope === "edge" ? `edge.${key}` : `.${key}`;
    const body = stringifyStyleProps(st);
    out.push(`@style ${header} { ${body} }`);
  }
  if (styleKeys.length) out.push("");

  // NODES
  const nodeIds = Object.keys(d.nodes).sort((a, b) => a.localeCompare(b));
  for (const id of nodeIds) {
    const n = d.nodes[id];
    out.push(stringifyNode(n));
  }
  if (nodeIds.length) out.push("");

  // EDGES
  const edgeIds = Object.keys(d.edges).sort((a, b) => a.localeCompare(b));
  for (const id of edgeIds) {
    const e = d.edges[id];
    out.push(stringifyEdge(e));
  }

  // Unknown directives preservation (best-effort): append as comments
  if (d.meta._unknown?.directives?.length) {
    out.push("");
    out.push(`# ---- preserved (unknown directives) ----`);
    for (const u of d.meta._unknown.directives) {
      const raw = String(u.raw ?? "").trimEnd();
      if (raw) out.push(`# ${raw}`);
    }
  }

  return out.join("\n").trimEnd() + "\n";
}

/* Optional: future migrations hook */
export function migrate(diagramOrAst) {
  return ensureDefaults(diagramOrAst);
}

/* ------------------------------ Parsing Helpers ------------------------------ */

function stripComments(line) {
  // remove # ... or // ... comments (but keep inside quotes)
  let s = String(line);
  s = stripCommentToken(s, "#");
  s = stripCommentToken(s, "//");
  return s;
}

function stripCommentToken(line, token) {
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") inQ = !inQ;

    if (!inQ) {
      if (token === "#" && ch === "#") return line.slice(0, i);
      if (token === "//" && ch === "/" && line[i + 1] === "/") return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Parse key:value pairs where values may be:
 * - quoted strings: title:"Hello world"
 * - numbers: grid:10
 * - booleans: snap:true
 *
 * Also supports allowBare = true to treat tokens like `v0.1` as {_bare:[...]}.
 */
function parseKeyValues(s, { allowBare = false } = {}) {
  const tokens = tokenize(s);
  const kv = {};
  const bare = [];
  for (const t of tokens) {
    const idx = t.indexOf(":");
    if (idx === -1) {
      if (allowBare) bare.push(unquote(t));
      continue;
    }
    const k = t.slice(0, idx).trim();
    const v = t.slice(idx + 1).trim();
    kv[k] = parseAtom(v);
  }
  if (allowBare && bare.length) kv._bare = bare;
  return kv;
}

/**
 * Tokenize a line segment into tokens while respecting quotes.
 * Example: `title:"Hello world" grid:10` => ["title:\"Hello world\"", "grid:10"]
 */
function tokenize(s) {
  const out = [];
  let cur = "";
  let inQ = false;

  const push = () => {
    const t = cur.trim();
    if (t) out.push(t);
    cur = "";
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];

    if (ch === '"' && s[i - 1] !== "\\") {
      inQ = !inQ;
      cur += ch;
      continue;
    }

    if (!inQ && /\s/.test(ch)) {
      push();
      continue;
    }

    cur += ch;
  }

  push();
  return out;
}

function parseAtom(v) {
  const s = unquote(v);

  // boolean
  if (s === "true") return true;
  if (s === "false") return false;

  // number
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);

  return s;
}

function unquote(v) {
  const s = String(v ?? "").trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"');
  }
  return s;
}

/* ------------------------------ @meta / @layout ------------------------------ */

function applyMeta(diagram, kv, warnings) {
  for (const [k, v] of Object.entries(kv)) {
    if (k === "_bare") continue;
    if (k === "title") diagram.meta.title = String(v);
    else if (k === "grid") diagram.meta.gridSize = Number(v);
    else if (k === "theme") diagram.meta.theme = String(v);
    else if (k === "background") diagram.meta.background = String(v);
    else {
      // unknown meta key
      diagram.meta._unknown.directives.push({ kind: "meta", raw: `@meta ${k}:${String(v)}` });
      warnings.push(`Unknown @meta key "${k}" preserved.`);
    }
  }
}

function applyLayout(diagram, kv, warnings) {
  for (const [k, v] of Object.entries(kv)) {
    if (k === "_bare") continue;
    if (k === "mode") diagram.layout.mode = String(v);
    else if (k === "flowDir") diagram.layout.flowDir = String(v);
    else if (k === "spacingX") diagram.layout.spacingX = Number(v);
    else if (k === "spacingY") diagram.layout.spacingY = Number(v);
    else {
      diagram.layout._unknown[k] = v;
      warnings.push(`Unknown @layout key "${k}" preserved.`);
    }
  }
}

/* ------------------------------ @style directive ------------------------------ */

function parseStyleDirective(line) {
  // line: @style <selector> { ... }
  const m = line.match(/^@style\s+(.+?)\s*\{\s*(.+?)\s*\}\s*$/);
  if (!m) return null;

  const selector = m[1].trim();   // ".state" or "edge.default" or ".hot"
  const body = m[2].trim();       // "fill:#fff; stroke:#000;"

  const props = parseStyleBody(body);

  // Determine scope + name
  if (selector.startsWith(".")) {
    return { scope: "node", name: selector.slice(1).trim(), props };
  }

  if (selector.startsWith("edge.")) {
    return { scope: "edge", name: selector.slice(5).trim(), props };
  }

  // fallback: treat as class name, any scope
  return { scope: "node", name: selector.replace(/^\./, "").trim(), props };
}

function parseStyleBody(body) {
  // expects "k:v; k:v; ..." (semicolon separated, commas also tolerated)
  const props = {};
  const parts = body
    .split(";")
    .map(s => s.trim())
    .filter(Boolean);

  for (const p of parts) {
    const idx = p.indexOf(":");
    if (idx === -1) continue;
    const k = p.slice(0, idx).trim();
    const v = p.slice(idx + 1).trim();
    props[k] = parseAtom(v);
  }
  return props;
}

/* ------------------------------ Node / Edge Lines ------------------------------ */

function parseNodeLine(line) {
  // node A : state "Idle" @pos(120,120) @size(140,70) @class(state hot) @style(fill:#fff stroke:#000)
  const rest = line.slice(4).trim();
  // split by annotations '@' but keep quoted parts
  const { head, annos } = splitHeadAndAnnotations(rest);

  // head pattern: <id> : <type> <label?>
  // label may be quoted string or bare token
  const headTokens = tokenizeHead(head);

  if (headTokens.length < 1) return null;

  const id = safeId(headTokens[0]);
  if (!id) return null;

  let type = "state";
  let label = "";

  // Detect ":"
  // headTokens example: ["A", ":", "state", "\"Idle\""]
  const colonIdx = headTokens.indexOf(":");
  if (colonIdx !== -1 && headTokens[colonIdx + 1]) {
    type = headTokens[colonIdx + 1];
    const labelToken = headTokens.slice(colonIdx + 2).join(" ").trim();
    if (labelToken) label = unquote(labelToken);
  } else {
    // no type specified => treat remaining as label
    const labelToken = headTokens.slice(1).join(" ").trim();
    if (labelToken) label = unquote(labelToken);
  }

  const node = {
    id,
    type: String(type || "state"),
    label: String(label ?? ""),
    geom: { x: 0, y: 0, w: 150, h: 70, rotation: 0 },
    align: "center",
    ports: null,
    style: { classList: [String(type || "state")], inline: {} },
    data: {},
    _unknown: {},
  };

  for (const a of annos) applyNodeAnno(node, a);
  return node;
}

function parseEdgeLine(line) {
  // edge e1 A -> B : "label" @route(elbow) @arrow(end:triangle size:10) @class(default)
  const rest = line.slice(4).trim();
  const { head, annos } = splitHeadAndAnnotations(rest);

  // head: <id> <from> -> <to> : <label?>
  const ht = tokenizeHead(head);

  if (ht.length < 4) return null;

  const id = safeId(ht[0]);
  if (!id) return null;

  const from = safeId(ht[1]);
  const arrowIdx = ht.indexOf("->");
  if (!from || arrowIdx === -1 || !ht[arrowIdx + 1]) return null;

  const to = safeId(ht[arrowIdx + 1]);
  if (!to) return null;

  let label = "";
  const colonIdx = ht.indexOf(":");
  if (colonIdx !== -1) {
    const labelToken = ht.slice(colonIdx + 1).join(" ").trim();
    if (labelToken) label = unquote(labelToken);
  }

  const edge = {
    id,
    from,
    to,
    label,
    route: { kind: "auto", points: null, _unknown: {} },
    arrow: { start: "none", end: "triangle", size: 10, filled: true },
    style: { classList: ["default"], inline: {} },
    data: {},
    _unknown: {},
  };

  for (const a of annos) applyEdgeAnno(edge, a);
  return edge;
}

function tokenizeHead(head) {
  // like tokenize() but keeps ":" and "->" as tokens
  const out = [];
  let cur = "";
  let inQ = false;

  const push = () => {
    const t = cur.trim();
    if (t) out.push(t);
    cur = "";
  };

  for (let i = 0; i < head.length; i++) {
    const ch = head[i];

    if (ch === '"' && head[i - 1] !== "\\") {
      inQ = !inQ;
      cur += ch;
      continue;
    }

    if (!inQ) {
      // handle -> token
      if (ch === "-" && head[i + 1] === ">") {
        push();
        out.push("->");
        i++;
        continue;
      }
      if (ch === ":") {
        push();
        out.push(":");
        continue;
      }
      if (/\s/.test(ch)) {
        push();
        continue;
      }
    }

    cur += ch;
  }

  push();
  return out;
}

/**
 * Split `rest` into head and annotations:
 * - head: everything until first ' @'
 * - annos: array of { name, rawArgs } from @name(...) or @name token
 */
function splitHeadAndAnnotations(rest) {
  // We scan and split at @ outside quotes
  let inQ = false;
  let headEnd = rest.length;

  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '"' && rest[i - 1] !== "\\") inQ = !inQ;
    if (!inQ && ch === "@") { headEnd = i; break; }
  }

  const head = rest.slice(0, headEnd).trim();
  const tail = rest.slice(headEnd).trim();

  const annos = [];
  if (!tail) return { head, annos };

  // parse annotations sequentially: @name(...) or @name
  let i = 0;
  while (i < tail.length) {
    while (i < tail.length && /\s/.test(tail[i])) i++;
    if (i >= tail.length) break;
    if (tail[i] !== "@") break;

    i++; // skip @
    const nameStart = i;
    while (i < tail.length && /[A-Za-z0-9_]/.test(tail[i])) i++;
    const name = tail.slice(nameStart, i);

    while (i < tail.length && /\s/.test(tail[i])) i++;

    let rawArgs = null;
    if (tail[i] === "(") {
      const { content, nextIndex } = readParenContent(tail, i);
      rawArgs = content;
      i = nextIndex;
    }

    annos.push({ name, rawArgs });

    // continue
  }

  return { head, annos };
}

function readParenContent(s, openIdx) {
  // openIdx points at '('
  let i = openIdx + 1;
  let depth = 1;
  let inQ = false;
  let buf = "";

  for (; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && s[i - 1] !== "\\") inQ = !inQ;

    if (!inQ) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (depth === 0) break;
    }

    buf += ch;
  }

  return { content: buf.trim(), nextIndex: i + 1 };
}

/* ------------------------------ Apply Annotations ------------------------------ */

function applyNodeAnno(node, anno) {
  const name = anno.name;

  if (name === "pos" && anno.rawArgs) {
    const [x, y] = parseNumberList(anno.rawArgs);
    if (isFinite(x)) node.geom.x = x;
    if (isFinite(y)) node.geom.y = y;
    return;
  }

  if (name === "size" && anno.rawArgs) {
    const [w, h] = parseNumberList(anno.rawArgs);
    if (isFinite(w)) node.geom.w = w;
    if (isFinite(h)) node.geom.h = h;
    return;
  }

  if (name === "class" && anno.rawArgs != null) {
    const list = anno.rawArgs.split(/\s+/).map(s => s.trim()).filter(Boolean);
    node.style.classList = list;
    return;
  }

  if (name === "style" && anno.rawArgs != null) {
    // @style(fill:#fff stroke:#000 strokeWidth:2)
    const kv = parseKeyValues(anno.rawArgs.replace(/;/g, " "), { allowBare: false });
    node.style.inline = { ...(node.style.inline || {}), ...kv };
    return;
  }

  if (name === "align" && anno.rawArgs != null) {
    node.align = String(anno.rawArgs).trim();
    return;
  }

  if (name === "data" && anno.rawArgs != null) {
    const kv = parseKeyValues(anno.rawArgs.replace(/;/g, " "), { allowBare: false });
    node.data = { ...(node.data || {}), ...kv };
    return;
  }

  // unknown annotation
  node._unknown = node._unknown || {};
  node._unknown[name] = anno.rawArgs ?? true;
}

function applyEdgeAnno(edge, anno) {
  const name = anno.name;

  if (name === "route" && anno.rawArgs != null) {
    const kind = String(anno.rawArgs).trim();
    edge.route.kind = kind;
    return;
  }

  if (name === "class" && anno.rawArgs != null) {
    const list = anno.rawArgs.split(/\s+/).map(s => s.trim()).filter(Boolean);
    edge.style.classList = list;
    return;
  }

  if (name === "style" && anno.rawArgs != null) {
    const kv = parseKeyValues(anno.rawArgs.replace(/;/g, " "), { allowBare: false });
    edge.style.inline = { ...(edge.style.inline || {}), ...kv };
    return;
  }

  if (name === "arrow" && anno.rawArgs != null) {
    // @arrow(end:triangle size:10 filled:true start:none)
    const kv = parseKeyValues(anno.rawArgs.replace(/,/g, " "), { allowBare: true });
    // allow shorthand like @arrow(vee) => _bare:["vee"]
    if (kv._bare?.length === 1) {
      edge.arrow.end = String(kv._bare[0]);
    }
    if (kv.start != null) edge.arrow.start = String(kv.start);
    if (kv.end != null) edge.arrow.end = String(kv.end);
    if (kv.size != null) edge.arrow.size = Number(kv.size);
    if (kv.filled != null) edge.arrow.filled = !!kv.filled;
    return;
  }

  if (name === "data" && anno.rawArgs != null) {
    const kv = parseKeyValues(anno.rawArgs.replace(/;/g, " "), { allowBare: false });
    edge.data = { ...(edge.data || {}), ...kv };
    return;
  }

  edge._unknown = edge._unknown || {};
  edge._unknown[name] = anno.rawArgs ?? true;
}

function parseNumberList(s) {
  // handles "120,120" or "120 120"
  return String(s)
    .split(/[, ]+/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(Number);
}

/* ------------------------------ Serialization Helpers ------------------------------ */

function stringifyNode(n) {
  const parts = [];
  parts.push(`node ${n.id} : ${n.type} ${q(n.label || "")}`.trim());

  // geometry
  parts.push(`@pos(${num(n.geom.x)},${num(n.geom.y)})`);
  parts.push(`@size(${num(n.geom.w)},${num(n.geom.h)})`);

  // classes
  const cls = (n.style?.classList || []).filter(Boolean);
  if (cls.length) parts.push(`@class(${cls.join(" ")})`);

  // inline style
  const inline = n.style?.inline || {};
  const inlineStr = stringifyInlineKV(inline);
  if (inlineStr) parts.push(`@style(${inlineStr})`);

  // align (optional)
  if (n.align && n.align !== "center") parts.push(`@align(${n.align})`);

  // data (optional)
  const dataStr = stringifyInlineKV(n.data || {});
  if (dataStr) parts.push(`@data(${dataStr})`);

  // unknown annotations (best-effort)
  if (n._unknown && typeof n._unknown === "object") {
    for (const [k, v] of Object.entries(n._unknown)) {
      if (v === true) parts.push(`@${k}`);
      else parts.push(`@${k}(${escapeParen(String(v))})`);
    }
  }

  return parts.join(" ");
}

function stringifyEdge(e) {
  const parts = [];
  parts.push(`edge ${e.id} ${e.from} -> ${e.to}`);
  if (e.label && String(e.label).trim()) parts.push(`: ${q(e.label)}`);

  // route
  if (e.route?.kind) parts.push(`@route(${e.route.kind})`);

  // arrow
  if (e.arrow) {
    const a = [];
    if (e.arrow.start && e.arrow.start !== "none") a.push(`start:${e.arrow.start}`);
    if (e.arrow.end) a.push(`end:${e.arrow.end}`);
    if (e.arrow.size != null) a.push(`size:${num(e.arrow.size)}`);
    if (e.arrow.filled != null) a.push(`filled:${e.arrow.filled ? "true" : "false"}`);
    parts.push(`@arrow(${a.join(" ")})`);
  }

  // classes
  const cls = (e.style?.classList || []).filter(Boolean);
  if (cls.length) parts.push(`@class(${cls.join(" ")})`);

  // inline style
  const inline = e.style?.inline || {};
  const inlineStr = stringifyInlineKV(inline);
  if (inlineStr) parts.push(`@style(${inlineStr})`);

  // data
  const dataStr = stringifyInlineKV(e.data || {});
  if (dataStr) parts.push(`@data(${dataStr})`);

  // unknown annotations
  if (e._unknown && typeof e._unknown === "object") {
    for (const [k, v] of Object.entries(e._unknown)) {
      if (v === true) parts.push(`@${k}`);
      else parts.push(`@${k}(${escapeParen(String(v))})`);
    }
  }

  return parts.join(" ");
}

function stringifyStyleProps(styleObj) {
  const props = { ...(styleObj || {}) };
  delete props._scope;

  const keys = Object.keys(props).sort((a, b) => a.localeCompare(b));
  const parts = [];
  for (const k of keys) {
    parts.push(`${k}:${atom(props[k])};`);
  }
  return parts.join(" ");
}

function stringifyInlineKV(obj) {
  const keys = Object.keys(obj || {}).filter(k => obj[k] !== undefined).sort((a, b) => a.localeCompare(b));
  if (!keys.length) return "";
  const parts = [];
  for (const k of keys) {
    parts.push(`${k}:${atom(obj[k])}`);
  }
  return parts.join(" ");
}

function atom(v) {
  if (typeof v === "number") return num(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  return q(String(v));
}

function q(s) {
  // Always quote strings for stability
  const t = String(s ?? "").replace(/"/g, '\\"');
  return `"${t}"`;
}

function num(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return "0";
  // keep small decimals readable
  return String(Math.round(x * 1000) / 1000);
}

function fmt(lineNo, msg) {
  return `Line ${lineNo}: ${msg}`;
}

function escapeParen(s) {
  // minimal escaping for annotation round-trip
  return s.replace(/\)/g, "\\)");
}

function safeId(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  if (!/^[A-Za-z][A-Za-z0-9_\-]*$/.test(s)) return null;
  return s;
}
