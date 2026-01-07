/* renderer.js — Drap (Diagram + Graph) v1.2
   SVG renderer + hit-target attributes + selection overlays + edge preview.
   No external dependencies. ES module.
*/

import { ensureDefaults } from "./model.js";

export function createRenderer(svgRoot) {
  if (!svgRoot) throw new Error("createRenderer: svgRoot is required");

  const els = {
    svg: svgRoot,
    defs: svgRoot.querySelector("#svgDefs") || svgRoot.querySelector("defs"),
    viewport: svgRoot.querySelector("#viewport"),
    edges: svgRoot.querySelector("#edges"),
    nodes: svgRoot.querySelector("#nodes"),
    overlays: svgRoot.querySelector("#overlays"),
    gridRect: svgRoot.querySelector("#gridRect"),
  };

  if (!els.defs || !els.viewport || !els.edges || !els.nodes || !els.overlays) {
    throw new Error("renderer: missing required SVG groups (#svgDefs/#viewport/#edges/#nodes/#overlays).");
  }

  const cache = {
    preview: null,
    markersReady: false,
    filtersReady: false,
    gridReady: false,
  };

  function beginEdgePreview(fromId, toWorld) {
    cache.preview = { fromId, toWorld: { ...toWorld } };
  }

  function updateEdgePreview(toWorld) {
    if (!cache.preview) return;
    cache.preview.toWorld = { ...toWorld };
  }

  function endEdgePreview() {
    cache.preview = null;
  }

  function render(payload) {
    const { diagram, view, selection, flags } = payload;
    const d = ensureDefaults(diagram);

    ensureDefs(d);
    renderGrid(d, view, flags);
    applyViewTransform(view);

    renderEdges(d, selection, flags);
    renderNodes(d, selection, flags);
    renderOverlays(d, selection, flags);
    renderPreview(d);

  }

  /* ---------------------------- Defs: markers & filters ---------------------------- */

  function ensureDefs() {
    if (!cache.filtersReady) {
      addShadowFilters();
      cache.filtersReady = true;
    }
    if (!cache.markersReady) {
      addArrowMarkers();
      cache.markersReady = true;
    }
  }

  function addShadowFilters() {
    const soft = svgEl("filter", { id: "drapShadowSoft", x: "-20%", y: "-20%", width: "140%", height: "140%" });
    soft.appendChild(svgEl("feDropShadow", {
      dx: "0", dy: "8", stdDeviation: "10", "flood-color": "#000000", "flood-opacity": "0.28"
    }));
    els.defs.appendChild(soft);

    const strong = svgEl("filter", { id: "drapShadowStrong", x: "-30%", y: "-30%", width: "160%", height: "160%" });
    strong.appendChild(svgEl("feDropShadow", {
      dx: "0", dy: "14", stdDeviation: "14", "flood-color": "#000000", "flood-opacity": "0.34"
    }));
    els.defs.appendChild(strong);
  }

  function addArrowMarkers() {
    els.defs.appendChild(marker("arrowTriangle", 12, 12, (g) => {
      g.appendChild(svgEl("path", { d: "M 0 0 L 12 6 L 0 12 z", fill: "context-stroke" }));
    }));

    els.defs.appendChild(marker("arrowVee", 14, 14, (g) => {
      g.appendChild(svgEl("path", {
        d: "M 0 2 L 12 7 L 0 12",
        fill: "none", stroke: "context-stroke", "stroke-width": "2",
        "stroke-linecap": "round", "stroke-linejoin": "round"
      }));
    }));

    els.defs.appendChild(marker("arrowOpen", 14, 14, (g) => {
      g.appendChild(svgEl("path", {
        d: "M 0 2 L 12 7 L 0 12",
        fill: "none", stroke: "context-stroke", "stroke-width": "2",
        "stroke-linecap": "round", "stroke-linejoin": "round"
      }));
      g.appendChild(svgEl("path", {
        d: "M 0 2 L 4 7 L 0 12",
        fill: "none", stroke: "context-stroke", "stroke-width": "2",
        "stroke-linecap": "round", "stroke-linejoin": "round", opacity: "0.65"
      }));
    }));

    els.defs.appendChild(marker("capDot", 10, 10, (g) => {
      g.appendChild(svgEl("circle", { cx: "5", cy: "5", r: "3", fill: "context-stroke" }));
    }, { orient: "auto-start-reverse" }));

    els.defs.appendChild(marker("capCircle", 10, 10, (g) => {
      g.appendChild(svgEl("circle", { cx: "5", cy: "5", r: "3.3", fill: "none", stroke: "context-stroke", "stroke-width": "1.8" }));
    }, { orient: "auto-start-reverse" }));
  }

  function marker(id, w, h, draw, extra = {}) {
    const m = svgEl("marker", {
      id,
      markerWidth: String(w),
      markerHeight: String(h),
      refX: String(w),
      refY: String(h / 2),
      orient: extra.orient || "auto",
      markerUnits: "strokeWidth",
      viewBox: `0 0 ${w} ${h}`,
    });
    const g = svgEl("g", {});
    draw(g);
    m.appendChild(g);
    return m;
  }

  /* ---------------------------- Grid + View Transform ---------------------------- */

  function renderGrid(diagram, view, flags) {
    const show = !!flags.grid;
    els.gridRect.style.display = show ? "block" : "none";
    if (!show) return;

    const gridId = flags.showGridDots ? "drapGridDots" : "drapGridLines";
    if (!cache.gridReady) {
      els.defs.appendChild(makeDotPattern("drapGridDots", 10));
      els.defs.appendChild(makeLinePattern("drapGridLines", 40));
      cache.gridReady = true;
    }
    els.gridRect.setAttribute("fill", `url(#${gridId})`);
  }

  function makeDotPattern(id, spacing) {
    const p = svgEl("pattern", { id, patternUnits: "userSpaceOnUse", width: String(spacing), height: String(spacing) });
    p.appendChild(svgEl("circle", { cx: "1", cy: "1", r: "1", fill: "var(--grid-dot)" }));
    return p;
  }

  function makeLinePattern(id, spacing) {
    const p = svgEl("pattern", { id, patternUnits: "userSpaceOnUse", width: String(spacing), height: String(spacing) });
    p.appendChild(svgEl("path", { d: `M ${spacing} 0 L 0 0 0 ${spacing}`, fill: "none", stroke: "var(--grid-line)", "stroke-width": "1" }));
    return p;
  }

  function applyViewTransform(view) {
    const { panX, panY, scale } = view;
    els.viewport.setAttribute("transform", `translate(${panX},${panY}) scale(${scale})`);
  }

  /* ---------------------------- Styles Resolution ---------------------------- */

  function resolveStyle(diagram, entity, scope, defaults) {
    const out = { ...(defaults || {}) };
    if (entity?.type && scope === "node") applyClass(diagram, entity.type, out, "node");
    const cls = entity?.style?.classList || [];
    for (const c of cls) applyClass(diagram, c, out, scope);
    const inline = entity?.style?.inline || {};
    for (const k of Object.keys(inline)) out[k] = inline[k];
    return out;
  }

  function applyClass(diagram, className, out, scope) {
    const st = diagram.styles?.classes?.[className];
    if (!st) return;
    if (st._scope && st._scope !== scope) return;
    for (const [k, v] of Object.entries(st)) {
      if (k === "_scope") continue;
      out[k] = v;
    }
  }

  /* ---------------------------- Nodes Rendering ---------------------------- */

  function renderNodes(diagram, selection, flags) {
    els.nodes.innerHTML = "";

    const nodeIds = Object.keys(diagram.nodes).sort((a, b) => a.localeCompare(b));
    for (const id of nodeIds) {
      const n = diagram.nodes[id];

      const style = resolveStyle(diagram, n, "node", {
        fill: "var(--node-fill, #ffffff)",
        textColor: "var(--node-text, var(--fg-0))",
        stroke: "rgba(203,213,225,.9)",
        strokeWidth: 2,
        radius: 14,
        shadow: "soft",
        opacity: 1,
        dash: null,
      });

      const g = svgEl("g", { "data-entity": "node", "data-id": n.id });

      const shape = drawNodeShape(n, style);
      shape.setAttribute("data-entity", "node");
      shape.setAttribute("data-id", n.id);

      const sh = String(style.shadow || "soft");
      shape.setAttribute("filter", sh === "strong" ? "url(#drapShadowStrong)" : (sh === "none" ? "none" : "url(#drapShadowSoft)"));
      g.appendChild(shape);

      if (flags.showLabels !== false) {
        const label = svgEl("text", {
          x: String(n.geom.x + n.geom.w / 2),
          y: String(n.geom.y + n.geom.h / 2),
          "text-anchor": "middle",
          "dominant-baseline": "middle",
          fill: String(style.textColor || "var(--fg-0)"),
          opacity: String(style.opacity ?? 1),
          "font-size": "13",
          "font-family": "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial, \"Noto Sans\", \"Liberation Sans\", sans-serif",
          "pointer-events": "none",
        });
        label.textContent = n.label || "";
        g.appendChild(label);
      }

      els.nodes.appendChild(g);
    }
  }

  function drawNodeShape(n, style) {
    const { x, y, w, h } = n.geom;
    const stroke = String(style.stroke ?? "rgba(203,213,225,.9)");
    const fill = String(style.fill ?? "#0b1220");
    const sw = num(style.strokeWidth ?? 2);
    const op = num(style.opacity ?? 1);
    const dash = style.dash ? String(style.dash) : null;

    if (n.type === "decision") {
      const pts = [
        [x + w / 2, y],
        [x + w, y + h / 2],
        [x + w / 2, y + h],
        [x, y + h / 2],
      ].map(p => p.join(",")).join(" ");
      const poly = svgEl("polygon", { points: pts, fill, stroke, "stroke-width": sw, opacity: op });
      if (dash) poly.setAttribute("stroke-dasharray", dash);
      return poly;
    }

    if (n.type === "start" || n.type === "end") {
      const r = Math.min(h / 2, w / 2);
      const rect = svgEl("rect", { x, y, width: w, height: h, rx: r, ry: r, fill, stroke, "stroke-width": sw, opacity: op });
      if (dash) rect.setAttribute("stroke-dasharray", dash);
      return rect;
    }

    if (n.type === "note") {
      const r = num(style.radius ?? 12);
      const fold = Math.min(18, Math.max(12, Math.round(Math.min(w, h) * 0.16)));
      const path = [
        `M ${x + r} ${y}`,
        `H ${x + w - fold - r}`,
        `Q ${x + w - fold} ${y} ${x + w - fold} ${y + r}`,
        `V ${y + fold}`,
        `L ${x + w} ${y + fold}`,
        `V ${y + h - r}`,
        `Q ${x + w} ${y + h} ${x + w - r} ${y + h}`,
        `H ${x + r}`,
        `Q ${x} ${y + h} ${x} ${y + h - r}`,
        `V ${y + r}`,
        `Q ${x} ${y} ${x + r} ${y}`,
        "Z"
      ].join(" ");

      const p = svgEl("path", { d: path, fill, stroke, "stroke-width": sw, opacity: op });
      if (dash) p.setAttribute("stroke-dasharray", dash);
      return p;
    }

    const r = num(style.radius ?? 14);
    const rect = svgEl("rect", { x, y, width: w, height: h, rx: r, ry: r, fill, stroke, "stroke-width": sw, opacity: op });
    if (dash) rect.setAttribute("stroke-dasharray", dash);
    return rect;
  }

  /* ---------------------------- Edges Rendering ---------------------------- */

  function renderEdges(diagram, selection, flags) {
    els.edges.innerHTML = "";

    const edgeIds = Object.keys(diagram.edges).sort((a, b) => a.localeCompare(b));
    for (const id of edgeIds) {
      const e = diagram.edges[id];
      const a = diagram.nodes[e.from];
      const b = diagram.nodes[e.to];
      if (!a || !b) continue;

      const style = resolveStyle(diagram, e, "edge", {
        stroke: "rgba(203,213,225,.9)",
        strokeWidth: 2,
        dash: null,
        opacity: 1,
        labelColor: "var(--fg-1)",
      });

      const pathD = edgePath(e, a, b);

      const path = svgEl("path", {
        d: pathD,
        "data-entity": "edge",
        "data-id": e.id,
        fill: "none",
        stroke: String(style.stroke),
        "stroke-width": num(style.strokeWidth ?? 2),
        opacity: num(style.opacity ?? 1),
      });

      const dash = style.dash ? String(style.dash) : null;
      if (dash) path.setAttribute("stroke-dasharray", dash);

      const markerEnd = markerForEdgeEnd(e);
      if (markerEnd) path.setAttribute("marker-end", `url(#${markerEnd})`);

      const markerStart = markerForEdgeStart(e);
      if (markerStart) path.setAttribute("marker-start", `url(#${markerStart})`);

      els.edges.appendChild(path);

      if (flags.showLabels !== false && e.label && String(e.label).trim()) {
        const mid = edgeLabelPoint(e, a, b);
        const t = svgEl("text", {
          x: num(mid.x),
          y: num(mid.y),
          "text-anchor": "middle",
          "dominant-baseline": "middle",
          fill: String(style.labelColor || "var(--fg-1)"),
          "data-entity": "edge",
          "data-id": e.id,
          "font-size": "12",
          "font-family": "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial, \"Noto Sans\", \"Liberation Sans\", sans-serif",
          style: "paint-order: stroke; stroke: rgba(0,0,0,.35); stroke-width: 3px; stroke-linejoin: round; pointer-events: none;",
        });
        t.textContent = String(e.label);
        els.edges.appendChild(t);
      }
    }
  }

  function markerForEdgeEnd(edge) {
    const end = (edge.arrow?.end || "triangle");
    if (end === "none") return null;
    if (end === "triangle") return "arrowTriangle";
    if (end === "vee") return "arrowVee";
    if (end === "arrow") return "arrowOpen";
    return "arrowTriangle";
  }

  function markerForEdgeStart(edge) {
    const start = (edge.arrow?.start || "none");
    if (start === "none") return null;
    if (start === "dot") return "capDot";
    if (start === "circle") return "capCircle";
    if (start === "arrow") return "arrowOpen";
    return null;
  }

  function edgePath(edge, na, nb) {
    const kind = edge.route?.kind || "auto";
    const a = center(na);
    const b = center(nb);

    const sa = boundaryPointToward(na, b);
    const sb = boundaryPointToward(nb, a);

    if (kind === "straight") {
      return `M ${sa.x} ${sa.y} L ${sb.x} ${sb.y}`;
    }

    if (kind === "curve") {
      const dx = sb.x - sa.x;
      const k = 0.35;
      const c1 = { x: sa.x + dx * k, y: sa.y };
      const c2 = { x: sb.x - dx * k, y: sb.y };
      return `M ${sa.x} ${sa.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${sb.x} ${sb.y}`;
    }

    const mid = { x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2 };
    return `M ${sa.x} ${sa.y} L ${mid.x} ${sa.y} L ${mid.x} ${sb.y} L ${sb.x} ${sb.y}`;
  }

  function edgeLabelPoint(edge, na, nb) {
    const a = boundaryPointToward(na, center(nb));
    const b = boundaryPointToward(nb, center(na));
    const kind = edge.route?.kind || "auto";
    if (kind === "curve") return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 8 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 10 };
  }

  /* ---------------------------- Overlays (selection + ports) ---------------------------- */

  function renderOverlays(diagram, selection, flags) {
    els.overlays.innerHTML = "";

    if (selection?.type === "node" && selection.id && diagram.nodes[selection.id]) {
      const n = diagram.nodes[selection.id];
      const outline = svgEl("rect", {
        x: n.geom.x - 6,
        y: n.geom.y - 6,
        width: n.geom.w + 12,
        height: n.geom.h + 12,
        rx: "10",
        ry: "10",
        fill: "none",
        stroke: "rgba(96,165,250,.85)",
        "stroke-width": "2",
        "stroke-dasharray": "6 6",
        "vector-effect": "non-scaling-stroke",
      });
      els.overlays.appendChild(outline);

      if (flags.showPorts !== false) {
        for (const p of portsForNode(n)) {
          const c = svgEl("circle", { cx: p.x, cy: p.y, r: "5", fill: "rgba(34,197,94,.90)", stroke: "rgba(255,255,255,.55)", "stroke-width": "1" });
          els.overlays.appendChild(c);
        }
      }
    }

    if (selection?.type === "edge" && selection.id && diagram.edges[selection.id]) {
      const e = diagram.edges[selection.id];
      const na = diagram.nodes[e.from];
      const nb = diagram.nodes[e.to];
      if (!na || !nb) return;

      const d = edgePath(e, na, nb);
      const hi = svgEl("path", {
        d,
        fill: "none",
        stroke: "rgba(96,165,250,.55)",
        "stroke-width": "8",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        opacity: "0.65",
        "pointer-events": "none",
      });
      els.overlays.appendChild(hi);
    }
  }

  function portsForNode(n) {
    const { x, y, w, h } = n.geom;
    const cx = x + w / 2;
    const cy = y + h / 2;
    return [
      { x: cx, y: y },
      { x: x + w, y: cy },
      { x: cx, y: y + h },
      { x: x, y: cy },
    ];
  }

  /* ---------------------------- Edge Preview (connect tool) ---------------------------- */

  function renderPreview(diagram) {
    const prev = els.overlays.querySelector("[data-preview='1']");
    if (prev) prev.remove();

    if (!cache.preview) return;

    const from = diagram.nodes[cache.preview.fromId];
    if (!from) return;

    const start = boundaryPointToward(from, cache.preview.toWorld);
    const end = cache.preview.toWorld;

    const d = `M ${start.x} ${start.y} L ${end.x} ${end.y}`;

    const p = svgEl("path", {
      d,
      "data-preview": "1",
      fill: "none",
      stroke: "rgba(34,197,94,.85)",
      "stroke-width": "2.5",
      "stroke-dasharray": "6 6",
      "marker-end": "url(#arrowTriangle)",
      opacity: "0.95",
      "pointer-events": "none",
    });

    els.overlays.appendChild(p);
  }

  /* ---------------------------- Geometry Helpers ---------------------------- */

  function center(n) {
    return { x: n.geom.x + n.geom.w / 2, y: n.geom.y + n.geom.h / 2 };
  }

  function boundaryPointToward(node, targetPoint) {
    const c = center(node);
    const dx = targetPoint.x - c.x;
    const dy = targetPoint.y - c.y;

    const w = node.geom.w / 2;
    const h = node.geom.h / 2;

    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return { x: c.x, y: c.y };

    const sx = dx === 0 ? Infinity : Math.abs(w / dx);
    const sy = dy === 0 ? Infinity : Math.abs(h / dy);
    const s = Math.min(sx, sy);

    return { x: c.x + dx * s, y: c.y + dy * s };
  }

  function num(v) {
    const x = Number(v);
    return Number.isFinite(x) ? String(Math.round(x * 1000) / 1000) : "0";
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined) continue;
      el.setAttribute(k, String(v));
    }
    return el;
  }

  return {
    render,
    beginEdgePreview,
    updateEdgePreview,
    endEdgePreview,
  };
}
