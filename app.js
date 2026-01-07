/* app.js — Drap (Diagram + Graph) v1.2
   Main entrypoint (ES module). No external dependencies.
*/

import {
  createDiagram,
  ensureDefaults,
  addNode,
  addEdge,
  updateNode,
  updateEdge,
  removeNode,
  removeEdge,
  duplicateSelection,
  getBounds,
} from "./model.js";

import { parseDGSL, stringifyDGSL } from "./dsl.js";
import { createRenderer } from "./renderer.js";
import { layoutFlow } from "./layout.js";

/* ------------------------------ Constants ------------------------------ */

const APP_NAME = "Drap";
const APP_SUB = "v1.2 — Diagram + Graph";

const STORAGE = {
  theme: "drap:theme",
  dgsl: "drap:v1.2:dgsl",
};

const DEFAULT_DGSL = `@diagram v0.1
@meta title:"Untitled Diagram" grid:10 theme:"dark"
@layout mode:"manual"

@style .state { fill:#ffffff; stroke:#2563eb; radius:14; shadow:soft; textColor:#0b1220; }
@style .process { fill:#ffffff; stroke:#64748b; radius:10; shadow:soft; textColor:#0b1220; }
@style .decision { fill:#ffffff; stroke:#f59e0b; radius:10; shadow:soft; textColor:#0b1220; }
@style .start { fill:#ffffff; stroke:#22c55e; radius:999; shadow:soft; textColor:#0b1220; }
@style .end { fill:#ffffff; stroke:#ef4444; radius:999; shadow:soft; textColor:#0b1220; }
@style .note { fill:#ffffff; stroke:#ec4899; radius:12; shadow:soft; textColor:#0b1220; }
@style edge.default { stroke:#334155; strokeWidth:2; arrowEnd:triangle; arrowSize:10; }


node A : start "Start" @pos(160,160) @size(120,60) @class(start)
node B : state "Idle"  @pos(380,160) @size(150,70) @class(state)
node C : end   "End"   @pos(620,160) @size(120,60) @class(end)

edge e1 A -> B : "begin"  @class(default) @route(elbow) @arrow(end:triangle size:10)
edge e2 B -> C : "finish" @class(default) @route(curve) @arrow(end:vee size:11)
`;

/* ------------------------------ DOM Helpers ------------------------------ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

function toast(type, title, msg) {
  const host = $("#toasts");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast toast--${type}`;
  el.innerHTML = `
    <div class="toast__title"></div>
    <div class="toast__msg"></div>
  `;
  el.querySelector(".toast__title").textContent = title;
  el.querySelector(".toast__msg").textContent = msg || "";
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; el.style.transform = "translateY(4px)"; }, 2600);
  setTimeout(() => el.remove(), 3200);
}

function setStatus(text, kind = "ok") {
  const el = $("#statusText");
  if (el) el.textContent = text;
  const dot = $(".status__dot");
  if (dot) {
    dot.style.background = kind === "err" ? "var(--danger)" : kind === "warn" ? "var(--warn)" : "var(--acc-1)";
    dot.style.boxShadow =
      kind === "err" ? "0 0 0 4px rgba(239,68,68,.12)" :
      kind === "warn" ? "0 0 0 4px rgba(245,158,11,.12)" :
      "0 0 0 4px rgba(34,197,94,.12)";
  }
}

function toggleSidebar(side) {
  const root = $("#appRoot");
  if (!root) return;
  if (side === "left") root.classList.toggle("app--left-collapsed");
  if (side === "right") root.classList.toggle("app--right-collapsed");
}

/* ------------------------------ Hash Share ------------------------------ */

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(b64url) {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function setHashDGSL(dgslText) {
  const encoded = base64UrlEncode(dgslText);
  const url = new URL(location.href);
  url.hash = `dgsl=${encoded}`;
  history.replaceState(null, "", url);
  return url.toString();
}

function getHashDGSL() {
  const h = (location.hash || "").replace(/^#/, "");
  if (!h.startsWith("dgsl=")) return null;
  const encoded = h.slice("dgsl=".length);
  try { return base64UrlDecode(encoded); } catch { return null; }
}

/* ------------------------------ History (Undo/Redo) ------------------------------ */

class History {
  constructor(limit = 80) {
    this.limit = limit;
    this.stack = [];
    this.index = -1;
  }
  push(state) {
    if (this.index < this.stack.length - 1) this.stack.splice(this.index + 1);
    this.stack.push(state);
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }
  canUndo() { return this.index > 0; }
  canRedo() { return this.index < this.stack.length - 1; }
  undo() { if (!this.canUndo()) return null; this.index--; return this.stack[this.index]; }
  redo() { if (!this.canRedo()) return null; this.index++; return this.stack[this.index]; }
}

/* ------------------------------ App State ------------------------------ */

const state = {
  diagram: null,
  selection: { type: "none", id: null },
  tool: "select", // select | connect | pan
  view: { panX: 0, panY: 0, scale: 1 },
  flags: {
    grid: true,
    snap: true,
    showPorts: true,
    showLabels: true,
    showGridDots: true,
  },
  interaction: {
    pointerId: null,
    kind: "none", // dragNode | connectEdge | pan | none
    startClient: { x: 0, y: 0 },
    startPan: { x: 0, y: 0 },
    dragNodeId: null,
    nodeStart: { x: 0, y: 0 },
    startWorld: { x: 0, y: 0 },
    connectFromId: null,
  },
  history: new History(120),
  renderer: null,
};

/* ------------------------------ Init ------------------------------ */

boot();

function boot() {
  document.title = APP_NAME;
  const titleEl = $(".brand__title");
  const subEl = $(".brand__subtitle");
  if (titleEl) titleEl.textContent = APP_NAME;
  if (subEl) subEl.textContent = APP_SUB;

  const savedTheme = localStorage.getItem("drap:theme");
  if (savedTheme) $("#appRoot")?.setAttribute("data-theme", savedTheme);

  const svg = $("#svgCanvas");
  state.renderer = createRenderer(svg);

  // Restore right inspector width (pixels) if previously saved
  const savedRight = Number(localStorage.getItem("drap:ui:sidebarRightWidth"));
  if (Number.isFinite(savedRight) && savedRight > 0) {
    document.documentElement.style.setProperty("--sidebar-right-w", `${Math.round(savedRight)}px`);
  }

  const fromHash = getHashDGSL();
  const fromStorage = localStorage.getItem(STORAGE.dgsl);
  const initialDGSL = fromHash || fromStorage || DEFAULT_DGSL;

  const parsed = parseDGSL(initialDGSL);
  if (parsed.errors?.length) {
    toast("err", "DGSL parse error", parsed.errors[0]);
    state.diagram = ensureDefaults(createDiagram());
  } else {
    state.diagram = ensureDefaults(parsed.diagram);
  }

  $("#dgslText").value = stringifyDGSL(state.diagram);

  state.history.push(stringifyDGSL(state.diagram));

  fitToContent(true);
  renderAll();

  bindUI();

  setStatus("Ready", "ok");
}

/* ------------------------------ Rendering ------------------------------ */

function renderAll() {
  const svg = $("#svgCanvas");
  if (!svg) return;

  $("#zoomPill").textContent = `${Math.round(state.view.scale * 100)}%`;
  $("#modePill").textContent = state.tool[0].toUpperCase() + state.tool.slice(1);

  const t = state.diagram?.meta?.title || "Untitled Diagram";
  $("#diagramTitle").textContent = t;

  state.renderer.render({
    diagram: state.diagram,
    view: state.view,
    selection: state.selection,
    flags: state.flags,
  });

  updateInspector();
  updateButtons();
}

function updateButtons() {
  $("#btnUndo").disabled = !state.history.canUndo();
  $("#btnRedo").disabled = !state.history.canRedo();
  $("#btnDelete").disabled = state.selection.type === "none";
  $("#btnDuplicate").disabled = state.selection.type === "none";
}

/* ------------------------------ Persistence ------------------------------ */

function saveToLocalStorage() {
  const dgsl = stringifyDGSL(state.diagram);
  localStorage.setItem(STORAGE.dgsl, dgsl);
}

function commitHistory(label = "Change") {
  const dgsl = stringifyDGSL(state.diagram);
  const last = state.history.stack[state.history.index];
  if (dgsl !== last) {
    state.history.push(dgsl);
    saveToLocalStorage();
    $("#dgslText").value = dgsl;
    setStatus(label, "ok");
  }
  updateButtons();
}

/* ------------------------------ Tooling ------------------------------ */

function setTool(tool) {
  state.tool = tool;
  $$(".btn--seg").forEach(b => b.classList.remove("is-active"));
  if (tool === "select") $("#toolSelect")?.classList.add("is-active");
  if (tool === "connect") $("#toolConnect")?.classList.add("is-active");
  if (tool === "pan") $("#toolPan")?.classList.add("is-active");
  renderAll();
}

function setSelection(type, id) {
  state.selection = { type, id };
  renderAll();
}

/* ------------------------------ Coordinate Math ------------------------------ */

function clientToWorld(clientX, clientY) {
  const rect = $("#svgCanvas").getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const x = (sx - state.view.panX) / state.view.scale;
  const y = (sy - state.view.panY) / state.view.scale;
  return { x, y };
}

function snap(n) {
  if (!state.flags.snap) return n;
  const g = Number(state.diagram?.meta?.gridSize || 10);
  return Math.round(n / g) * g;
}

/* ------------------------------ Fit / Zoom ------------------------------ */

function fitToContent(silent = false) {
  const host = $("#canvasHost");
  const rect = host.getBoundingClientRect();

  const b = getBounds(state.diagram);
  if (!b) return;

  const pad = 60;
  const vw = rect.width;
  const vh = rect.height;

  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);

  const scale = clamp(Math.min((vw - pad) / bw, (vh - pad) / bh), 0.15, 2.5);

  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;

  state.view.scale = scale;
  state.view.panX = vw / 2 - cx * scale;
  state.view.panY = vh / 2 - cy * scale;

  if (!silent) commitHistory("Fit view");
  renderAll();
}

function zoomAt(clientX, clientY, factor) {
  const before = clientToWorld(clientX, clientY);
  const newScale = clamp(state.view.scale * factor, 0.10, 3.5);

  const rect = $("#svgCanvas").getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;

  state.view.scale = newScale;
  state.view.panX = sx - before.x * newScale;
  state.view.panY = sy - before.y * newScale;

  renderAll();
}

function zoomAtCenter(factor) {
  const rect = $("#svgCanvas").getBoundingClientRect();
  zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
}

/* ------------------------------ UI Binding ------------------------------ */

function bindUI() {
  $("#btnNew").addEventListener("click", onNew);
  $("#btnImport").addEventListener("click", () => openCodeModal("Import DGSL", $("#dgslText").value, "Load"));
  $("#btnExport").addEventListener("click", () => openCodeModal("Export DGSL", stringifyDGSL(state.diagram), "Copy"));
  $("#btnUndo").addEventListener("click", onUndo);
  $("#btnRedo").addEventListener("click", onRedo);

  $("#toolSelect").addEventListener("click", () => setTool("select"));
  $("#toolConnect").addEventListener("click", () => setTool("connect"));
  $("#toolPan").addEventListener("click", () => setTool("pan"));

  $("#btnGrid").addEventListener("click", () => {
    state.flags.grid = !state.flags.grid;
    $("#btnGrid").setAttribute("aria-pressed", String(state.flags.grid));
    renderAll();
  });
  $("#btnSnap").addEventListener("click", () => {
    state.flags.snap = !state.flags.snap;
    $("#btnSnap").setAttribute("aria-pressed", String(state.flags.snap));
    toast("ok", "Snap", state.flags.snap ? "Snap enabled" : "Snap disabled");
  });

  $("#btnFit").addEventListener("click", () => fitToContent(false));
  $("#btnZoomIn").addEventListener("click", () => zoomAtCenter(1.15));
  $("#btnZoomOut").addEventListener("click", () => zoomAtCenter(1 / 1.15));

  $("#btnAutoLayout").addEventListener("click", onAutoLayout);
  $("#btnShareLink").addEventListener("click", onShareLink);
  $("#btnTheme").addEventListener("click", toggleTheme);

  // NEW: Export buttons
  $("#btnExportSVG").addEventListener("click", () => exportAsSVG({ includeBackground: true, includeGrid: false, padding: 48 }));
  $("#btnExportPNG").addEventListener("click", () => exportAsPNG({ includeBackground: true, includeGrid: false, padding: 48, scale: 2 }));

  $("#btnDelete").addEventListener("click", onDeleteSelection);
  $("#btnDuplicate").addEventListener("click", onDuplicateSelection);

  $("#chkShowPorts").addEventListener("change", (e) => { state.flags.showPorts = e.target.checked; renderAll(); });
  $("#chkShowLabels").addEventListener("change", (e) => { state.flags.showLabels = e.target.checked; renderAll(); });
  $("#chkShowGridDots").addEventListener("change", (e) => { state.flags.showGridDots = e.target.checked; renderAll(); });

  $("#btnApplyCode").addEventListener("click", applyDGSLFromPanel);
  $("#btnCopyCode").addEventListener("click", async () => {
    const text = $("#dgslText").value;
    await navigator.clipboard.writeText(text);
    toast("ok", "Copied", "DGSL copied to clipboard");
  });

  $("#btnToggleLeft")?.addEventListener("click", () => toggleSidebar("left"));
  $("#btnToggleRight")?.addEventListener("click", () => toggleSidebar("right"));

  const svg = $("#svgCanvas");
  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerUp);
  svg.addEventListener("wheel", onWheel, { passive: false });
  svg.addEventListener("dblclick", onDoubleClick);

  $$("#palette .tile").forEach(tile => {
    tile.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", tile.dataset.nodeType);
      e.dataTransfer.effectAllowed = "copy";
    });
  });

  const host = $("#canvasHost");
  host.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  host.addEventListener("drop", (e) => {
    e.preventDefault();
    const type = e.dataTransfer.getData("text/plain");
    if (!type) return;
    const w = clientToWorld(e.clientX, e.clientY);
    createNodeAt(type, w.x, w.y);
  });

  window.addEventListener("keydown", onKeyDown);
  $("#codeModal").addEventListener("close", onModalClose);

  // Resizer for right inspector
  const rightResizer = $("#rightResizer");
  if (rightResizer) {
    let dragging = false;
    let startX = 0;
    let startWidth = 0;
    const MIN_WIDTH = 160;
    const MAX_WIDTH = 720;

    function getRootVarPx(name) {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const n = Number(v.replace(/px/, ""));
      return Number.isFinite(n) ? n : 0;
    }

    function setRightWidth(px, persist = true) {
      const w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(px)));
      document.documentElement.style.setProperty("--sidebar-right-w", `${w}px`);
      if (persist) localStorage.setItem("drap:ui:sidebarRightWidth", String(w));
      renderAll();
    }

    rightResizer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startWidth = getRootVarPx("--sidebar-right-w") || getRootVarPx("--sidebar-w-compact") || 260;
      rightResizer.setPointerCapture(e.pointerId);
      document.body.style.userSelect = "none";
    });

    document.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = startX - e.clientX; // dragging left increases right sidebar width
      setRightWidth(startWidth + dx);
    });

    document.addEventListener("pointerup", (e) => {
      if (!dragging) return;
      dragging = false;
      try { rightResizer.releasePointerCapture(e.pointerId); } catch (err) {}
      document.body.style.removeProperty("user-select");
    });

    // double-click to reset to default
    rightResizer.addEventListener("dblclick", () => {
      setRightWidth(Number(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w-compact").replace(/px/, "")) || 260);
      toast("ok", "Inspector width", "Reset to default");
    });
  }
}

/* ------------------------------ Actions ------------------------------ */

function onNew() {
  const parsed = parseDGSL(DEFAULT_DGSL);
  state.diagram = ensureDefaults(parsed.diagram);
  setSelection("none", null);
  fitToContent(true);
  $("#dgslText").value = stringifyDGSL(state.diagram);
  state.history = new History(120);
  state.history.push(stringifyDGSL(state.diagram));
  saveToLocalStorage();
  renderAll();
  toast("ok", "New diagram", "Created a fresh Drap diagram");
}

function onUndo() {
  const prev = state.history.undo();
  if (!prev) return;
  const parsed = parseDGSL(prev);
  if (parsed.errors?.length) {
    toast("err", "Undo failed", parsed.errors[0]);
    return;
  }
  state.diagram = ensureDefaults(parsed.diagram);
  setSelection("none", null);
  $("#dgslText").value = prev;
  saveToLocalStorage();
  renderAll();
}

function onRedo() {
  const next = state.history.redo();
  if (!next) return;
  const parsed = parseDGSL(next);
  if (parsed.errors?.length) {
    toast("err", "Redo failed", parsed.errors[0]);
    return;
  }
  state.diagram = ensureDefaults(parsed.diagram);
  setSelection("none", null);
  $("#dgslText").value = next;
  saveToLocalStorage();
  renderAll();
}

function onAutoLayout() {
  try {
    layoutFlow(state.diagram, {
      dir: state.diagram?.layout?.flowDir || "LR",
      spacingX: state.diagram?.layout?.spacingX || 180,
      spacingY: state.diagram?.layout?.spacingY || 96,
      respectLocked: true,
    });
    state.diagram.layout = state.diagram.layout || {};
    state.diagram.layout.mode = "flow";
    renderAll();
    commitHistory("Auto-layout");
    toast("ok", "Auto-layout", "Applied flow layout");
  } catch (e) {
    toast("err", "Auto-layout failed", String(e?.message || e));
  }
}

async function onShareLink() {
  try {
    const dgsl = stringifyDGSL(state.diagram);
    const url = setHashDGSL(dgsl);
    await navigator.clipboard.writeText(url);
    toast("ok", "Share link copied", "URL contains DGSL in the hash");
    setStatus("Share link copied", "ok");
  } catch {
    toast("err", "Share failed", "Could not copy link to clipboard");
  }
}

function toggleTheme() {
  const root = $("#appRoot");
  const cur = root.getAttribute("data-theme") || "dark";
  const next = cur === "dark" ? "light" : "dark";
  root.setAttribute("data-theme", next);
  localStorage.setItem(STORAGE.theme, next);
  state.diagram.meta = state.diagram.meta || {};
  state.diagram.meta.theme = next;
  renderAll();
}

/* ------------------------------ DGSL Panel ------------------------------ */

function applyDGSLFromPanel() {
  const text = $("#dgslText").value;
  const parsed = parseDGSL(text);
  const status = $("#dgslStatus");
  if (parsed.errors?.length) {
    status.textContent = `Error: ${parsed.errors[0]}`;
    status.style.color = "var(--danger)";
    toast("err", "DGSL error", parsed.errors[0]);
    return;
  }
  status.textContent = parsed.warnings?.length ? `Loaded with warnings (${parsed.warnings.length})` : "Loaded";
  status.style.color = parsed.warnings?.length ? "var(--warn)" : "var(--fg-2)";
  state.diagram = ensureDefaults(parsed.diagram);
  setSelection("none", null);
  fitToContent(true);
  renderAll();
  commitHistory("Apply DGSL");
}

/* ------------------------------ Modal Import/Export (DGSL) ------------------------------ */

let modalMode = "export"; // export | import
function openCodeModal(title, text, primaryLabel) {
  const dlg = $("#codeModal");
  $("#codeModalTitle").textContent = title;
  $("#codeModalText").value = text;
  $("#codeModalPrimary").textContent = primaryLabel;
  modalMode = title.toLowerCase().includes("import") ? "import" : "export";
  dlg.showModal();
}

function onModalClose() {
  const dlg = $("#codeModal");
  const returnValue = dlg.returnValue;
  if (returnValue !== "ok") return;

  const text = $("#codeModalText").value;

  if (modalMode === "import") {
    const parsed = parseDGSL(text);
    if (parsed.errors?.length) {
      toast("err", "Import failed", parsed.errors[0]);
      return;
    }
    state.diagram = ensureDefaults(parsed.diagram);
    setSelection("none", null);
    $("#dgslText").value = stringifyDGSL(state.diagram);
    fitToContent(true);
    renderAll();
    commitHistory("Import DGSL");
    toast("ok", "Imported", "DGSL loaded into Drap");
  } else {
    navigator.clipboard.writeText(text).then(() => {
      toast("ok", "Copied", "DGSL copied to clipboard");
    }).catch(() => {
      toast("warn", "Copy failed", "Select and copy manually");
    });
  }
}

/* ------------------------------ Canvas Interaction ------------------------------ */

function findEntityFromEventTarget(target) {
  let el = target;
  while (el && el !== document.documentElement) {
    if (el.dataset && el.dataset.entity && el.dataset.id) {
      return { type: el.dataset.entity, id: el.dataset.id };
    }
    el = el.parentNode;
  }
  return { type: "none", id: null };
}

function onPointerDown(e) {
  const svg = $("#svgCanvas");
  svg.setPointerCapture(e.pointerId);

  state.interaction.pointerId = e.pointerId;
  state.interaction.startClient = { x: e.clientX, y: e.clientY };
  state.interaction.startPan = { x: state.view.panX, y: state.view.panY };

  const hit = findEntityFromEventTarget(e.target);

  const spacePan = e.button === 1 || (e.ctrlKey && e.button === 0);
  const forcePan = state.tool === "pan" || spacePan;

  if (forcePan) {
    state.interaction.kind = "pan";
    return;
  }

  if (hit.type === "node") {
    setSelection("node", hit.id);

    if (state.tool === "connect") {
      state.interaction.kind = "connectEdge";
      state.interaction.connectFromId = hit.id;
      state.renderer.beginEdgePreview(hit.id, clientToWorld(e.clientX, e.clientY));
      return;
    }

    state.interaction.kind = "dragNode";
    state.interaction.dragNodeId = hit.id;
    const n = state.diagram.nodes[hit.id];
    state.interaction.nodeStart = { x: n.geom.x, y: n.geom.y };
    state.interaction.startWorld = clientToWorld(e.clientX, e.clientY);
    return;
  }

  if (hit.type === "edge") {
    setSelection("edge", hit.id);
    return;
  }

  setSelection("none", null);
}

function onPointerMove(e) {
  if (e.pointerId !== state.interaction.pointerId) return;

  const kind = state.interaction.kind;
  if (kind === "none") return;

  if (kind === "pan") {
    const dx = e.clientX - state.interaction.startClient.x;
    const dy = e.clientY - state.interaction.startClient.y;
    state.view.panX = state.interaction.startPan.x + dx;
    state.view.panY = state.interaction.startPan.y + dy;
    renderAll();
    return;
  }

  if (kind === "dragNode") {
    const id = state.interaction.dragNodeId;
    const n = state.diagram.nodes[id];
    if (!n) return;

    const now = clientToWorld(e.clientX, e.clientY);
    const dx = now.x - state.interaction.startWorld.x;
    const dy = now.y - state.interaction.startWorld.y;

    const nx = snap(state.interaction.nodeStart.x + dx);
    const ny = snap(state.interaction.nodeStart.y + dy);

    updateNode(state.diagram, id, { geom: { ...n.geom, x: nx, y: ny } });
    renderAll();
    return;
  }

  if (kind === "connectEdge") {
    const w = clientToWorld(e.clientX, e.clientY);
    state.renderer.updateEdgePreview(w);
    renderAll();
    return;
  }
}

function onPointerUp(e) {
  if (e.pointerId !== state.interaction.pointerId) return;

  const kind = state.interaction.kind;

  if (kind === "dragNode") {
    state.interaction.kind = "none";
    state.interaction.dragNodeId = null;
    commitHistory("Move node");
    return;
  }

  if (kind === "pan") {
    state.interaction.kind = "none";
    return;
  }

  if (kind === "connectEdge") {
    const fromId = state.interaction.connectFromId;
    state.renderer.endEdgePreview();
    state.interaction.kind = "none";
    state.interaction.connectFromId = null;

    const target = document.elementFromPoint(e.clientX, e.clientY);
    const hit = findEntityFromEventTarget(target);

    if (hit.type === "node" && hit.id && hit.id !== fromId) {
      const id = addEdge(state.diagram, {
        from: fromId,
        to: hit.id,
        label: "",
        route: { kind: "auto" },
        arrow: { start: "none", end: "triangle", size: 10, filled: true },
        style: { classList: ["default"], inline: {} },
      });
      setSelection("edge", id);
      commitHistory("Create edge");
      toast("ok", "Connected", `Edge created: ${fromId} → ${hit.id}`);
    } else {
      toast("warn", "Connect cancelled", "Release on a target node to create an edge");
      renderAll();
    }
    return;
  }

  state.interaction.kind = "none";
}

function onWheel(e) {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
  zoomAt(e.clientX, e.clientY, factor);
}

function onDoubleClick(e) {
  const hit = findEntityFromEventTarget(e.target);
  if (hit.type !== "none") return;
  const w = clientToWorld(e.clientX, e.clientY);
  createNodeAt("state", w.x, w.y);
}

function createNodeAt(type, x, y) {
  const id = addNode(state.diagram, {
    type,
    label: defaultLabelForType(type),
    geom: { x: snap(x), y: snap(y), w: defaultSize(type).w, h: defaultSize(type).h, rotation: 0 },
    style: { classList: [type], inline: {} },
    data: {},
  });
  setSelection("node", id);
  renderAll();
  commitHistory("Create node");
  toast("ok", "Node added", `${type} created`);
}

function defaultLabelForType(type) {
  switch (type) {
    case "start": return "Start";
    case "end": return "End";
    case "decision": return "Decision";
    case "process": return "Process";
    case "note": return "Note";
    default: return "State";
  }
}

function defaultSize(type) {
  switch (type) {
    case "start":
    case "end": return { w: 120, h: 60 };
    case "decision": return { w: 150, h: 110 };
    case "note": return { w: 200, h: 120 };
    case "process": return { w: 170, h: 80 };
    default: return { w: 150, h: 70 };
  }
}

/* ------------------------------ Keyboard ------------------------------ */

function onKeyDown(e) {
  const ctrl = e.ctrlKey || e.metaKey;

  if (!ctrl && e.key.toLowerCase() === "v") { setTool("select"); return; }
  if (!ctrl && e.key.toLowerCase() === "c") { setTool("connect"); return; }
  if (!ctrl && e.key.toLowerCase() === "g") {
    state.flags.grid = !state.flags.grid;
    $("#btnGrid").setAttribute("aria-pressed", String(state.flags.grid));
    renderAll();
    return;
  }
  if (!ctrl && e.key.toLowerCase() === "f") { fitToContent(false); return; }

  if (e.key === "Delete" || e.key === "Backspace") {
    if (state.selection.type !== "none") {
      onDeleteSelection();
      e.preventDefault();
    }
    return;
  }

  if (ctrl && e.key.toLowerCase() === "z") { onUndo(); e.preventDefault(); return; }
  if (ctrl && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) { onRedo(); e.preventDefault(); return; }

  if (ctrl && e.key.toLowerCase() === "d") { onDuplicateSelection(); e.preventDefault(); return; }

  if (ctrl && e.key.toLowerCase() === "s") { openCodeModal("Export DGSL", stringifyDGSL(state.diagram), "Copy"); e.preventDefault(); return; }
  if (ctrl && e.key.toLowerCase() === "o") { openCodeModal("Import DGSL", $("#dgslText").value, "Load"); e.preventDefault(); return; }
  if (ctrl && e.key.toLowerCase() === "n") { onNew(); e.preventDefault(); return; }

  if (!ctrl && (e.key === "+" || e.key === "=")) { zoomAtCenter(1.15); return; }
  if (!ctrl && e.key === "-") { zoomAtCenter(1 / 1.15); return; }

  // Alt+[  Alt+]
  if (e.altKey && e.key === "[") { toggleSidebar("left"); e.preventDefault(); return; }
  if (e.altKey && e.key === "]") { toggleSidebar("right"); e.preventDefault(); return; }

}

/* ------------------------------ Inspector ------------------------------ */

function updateInspector() {
  const form = $("#propsForm");
  const empty = $("#propsEmpty");
  form.innerHTML = "";
  form.appendChild(empty);

  const hint = $("#selHint");
  const sel = state.selection;

  if (sel.type === "none") {
    hint.textContent = "Nothing selected";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  if (sel.type === "node") {
    const n = state.diagram.nodes[sel.id];
    if (!n) return;
    hint.textContent = `Node · ${sel.id}`;

    form.appendChild(sectionTitle("Node"));
    form.appendChild(fieldText("ID", n.id, { readOnly: true }));

    form.appendChild(fieldText("Label", n.label || "", {
      onInput: (v) => { updateNode(state.diagram, n.id, { label: v }); renderAll(); },
      onCommit: () => commitHistory("Edit label"),
    }));

    form.appendChild(fieldSelect("Type", n.type, [
      ["state","state"],["process","process"],["decision","decision"],["start","start"],["end","end"],["note","note"]
    ], {
      onChange: (v) => { updateNode(state.diagram, n.id, { type: v }); renderAll(); },
      onCommit: () => commitHistory("Change type"),
    }));

    form.appendChild(row2(
      fieldNumber("X", n.geom.x, { step: 1, onInput: (v) => { patchGeom(n, { x: snap(v) }); }, onCommit: () => commitHistory("Move node") }),
      fieldNumber("Y", n.geom.y, { step: 1, onInput: (v) => { patchGeom(n, { y: snap(v) }); }, onCommit: () => commitHistory("Move node") }),
    ));

    form.appendChild(row2(
      fieldNumber("W", n.geom.w, { step: 1, min: 40, onInput: (v) => { patchGeom(n, { w: v }); }, onCommit: () => commitHistory("Resize node") }),
      fieldNumber("H", n.geom.h, { step: 1, min: 30, onInput: (v) => { patchGeom(n, { h: v }); }, onCommit: () => commitHistory("Resize node") }),
    ));

    form.appendChild(hr());

    form.appendChild(sectionTitle("Style"));

    form.appendChild(fieldText("Classes (space-separated)", (n.style?.classList || []).join(" "), {
      onInput: (v) => {
        const list = v.split(/\s+/).map(s => s.trim()).filter(Boolean);
        updateNode(state.diagram, n.id, { style: { ...n.style, classList: list } });
        renderAll();
      },
      onCommit: () => commitHistory("Edit classes"),
    }));

    const presets = getStylePresetsFor("node");
    form.appendChild(fieldSelect("Preset", "", [["","(select)"], ...presets.map(x => [x, x])], {
      onChange: (v) => {
        if (!v) return;
        const cls = new Set(n.style?.classList || []);
        cls.add(v);
        updateNode(state.diagram, n.id, { style: { ...n.style, classList: Array.from(cls) } });
        renderAll();
        commitHistory("Apply style preset");
      }
    }));

    form.appendChild(row2(
      fieldColor("Fill", (n.style?.inline?.fill || ""), {
        onChange: (v) => { patchInlineStyleNode(n, { fill: v || undefined }); },
        onCommit: () => commitHistory("Edit fill"),
      }),
      fieldColor("Stroke", (n.style?.inline?.stroke || ""), {
        onChange: (v) => { patchInlineStyleNode(n, { stroke: v || undefined }); },
        onCommit: () => commitHistory("Edit stroke"),
      }),
    ));

    form.appendChild(row2(
      fieldNumber("Stroke width", (n.style?.inline?.strokeWidth ?? ""), { step: 0.5, min: 0, onInput: (v) => patchInlineStyleNode(n, { strokeWidth: v }), onCommit: () => commitHistory("Edit stroke") }),
      fieldNumber("Radius", (n.style?.inline?.radius ?? ""), { step: 1, min: 0, onInput: (v) => patchInlineStyleNode(n, { radius: v }), onCommit: () => commitHistory("Edit radius") }),
    ));

    return;
  }

  if (sel.type === "edge") {
    const ed = state.diagram.edges[sel.id];
    if (!ed) return;
    hint.textContent = `Edge · ${sel.id}`;

    form.appendChild(sectionTitle("Edge"));
    form.appendChild(fieldText("ID", ed.id, { readOnly: true }));

    form.appendChild(fieldText("Label", ed.label || "", {
      onInput: (v) => { updateEdge(state.diagram, ed.id, { label: v }); renderAll(); },
      onCommit: () => commitHistory("Edit edge label"),
    }));

    form.appendChild(row2(
      fieldText("From", ed.from, { readOnly: true }),
      fieldText("To", ed.to, { readOnly: true }),
    ));

    form.appendChild(fieldSelect("Route", ed.route?.kind || "auto", [
      ["auto","auto"],["straight","straight"],["elbow","elbow"],["curve","curve"]
    ], {
      onChange: (v) => { updateEdge(state.diagram, ed.id, { route: { ...(ed.route||{}), kind: v } }); renderAll(); },
      onCommit: () => commitHistory("Change route"),
    }));

    form.appendChild(hr());

    form.appendChild(sectionTitle("Arrow"));

    form.appendChild(row2(
      fieldSelect("End", ed.arrow?.end || "triangle", [
        ["triangle","triangle"],["vee","vee"],["arrow","arrow"],["none","none"]
      ], {
        onChange: (v) => { updateEdge(state.diagram, ed.id, { arrow: { ...(ed.arrow||{}), end: v } }); renderAll(); },
        onCommit: () => commitHistory("Change arrow"),
      }),
      fieldNumber("Size", ed.arrow?.size ?? 10, {
        step: 1, min: 4, max: 40,
        onInput: (v) => { updateEdge(state.diagram, ed.id, { arrow: { ...(ed.arrow||{}), size: v } }); renderAll(); },
        onCommit: () => commitHistory("Change arrow size"),
      }),
    ));

    form.appendChild(hr());

    form.appendChild(sectionTitle("Style"));

    form.appendChild(fieldText("Classes (space-separated)", (ed.style?.classList || []).join(" "), {
      onInput: (v) => {
        const list = v.split(/\s+/).map(s => s.trim()).filter(Boolean);
        updateEdge(state.diagram, ed.id, { style: { ...ed.style, classList: list } });
        renderAll();
      },
      onCommit: () => commitHistory("Edit edge classes"),
    }));

    const presets = getStylePresetsFor("edge");
    form.appendChild(fieldSelect("Preset", "", [["","(select)"], ...presets.map(x => [x, x])], {
      onChange: (v) => {
        if (!v) return;
        const cls = new Set(ed.style?.classList || []);
        cls.add(v);
        updateEdge(state.diagram, ed.id, { style: { ...ed.style, classList: Array.from(cls) } });
        renderAll();
        commitHistory("Apply edge preset");
      }
    }));

    form.appendChild(row2(
      fieldColor("Stroke", (ed.style?.inline?.stroke || ""), {
        onChange: (v) => { patchInlineStyleEdge(ed, { stroke: v || undefined }); },
        onCommit: () => commitHistory("Edit edge stroke"),
      }),
      fieldNumber("Stroke width", (ed.style?.inline?.strokeWidth ?? ""), {
        step: 0.5, min: 0,
        onInput: (v) => { patchInlineStyleEdge(ed, { strokeWidth: v }); },
        onCommit: () => commitHistory("Edit edge stroke"),
      }),
    ));

    return;
  }
}

/* ------------------------------ Inspector UI Helpers ------------------------------ */

function sectionTitle(text) {
  const d = document.createElement("div");
  d.className = "field";
  d.innerHTML = `<label style="font-weight:800;color:var(--fg-0)">${escapeHtml(text)}</label>`;
  return d;
}

function row2(a, b) {
  const d = document.createElement("div");
  d.className = "row2";
  d.appendChild(a);
  d.appendChild(b);
  return d;
}

function hr() {
  const h = document.createElement("hr");
  h.className = "sep";
  return h;
}

function fieldText(label, value, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = `f_${Math.random().toString(16).slice(2)}`;
  wrap.innerHTML = `<label for="${id}">${escapeHtml(label)}</label>`;
  const input = document.createElement("input");
  input.type = "text";
  input.id = id;
  input.value = value ?? "";
  if (opts.readOnly) input.readOnly = true;

  if (opts.onInput) input.addEventListener("input", () => opts.onInput(input.value));
  if (opts.onChange) input.addEventListener("change", () => { opts.onChange(input.value); opts.onCommit?.(); });
  if (opts.onCommit) input.addEventListener("blur", () => opts.onCommit());
  wrap.appendChild(input);
  return wrap;
}

function fieldNumber(label, value, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = `n_${Math.random().toString(16).slice(2)}`;
  wrap.innerHTML = `<label for="${id}">${escapeHtml(label)}</label>`;
  const input = document.createElement("input");
  input.type = "number";
  input.id = id;
  input.value = value === "" || value === undefined || value === null ? "" : String(value);
  if (opts.step != null) input.step = String(opts.step);
  if (opts.min != null) input.min = String(opts.min);
  if (opts.max != null) input.max = String(opts.max);

  const read = () => {
    const v = input.value;
    if (v === "") return "";
    return Number(v);
  };

  if (opts.onInput) input.addEventListener("input", () => opts.onInput(read()));
  if (opts.onChange) input.addEventListener("change", () => { opts.onChange(read()); opts.onCommit?.(); });
  if (opts.onCommit) input.addEventListener("blur", () => opts.onCommit());

  wrap.appendChild(input);
  return wrap;
}

function fieldSelect(label, value, options, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = `s_${Math.random().toString(16).slice(2)}`;
  wrap.innerHTML = `<label for="${id}">${escapeHtml(label)}</label>`;
  const sel = document.createElement("select");
  sel.id = id;
  for (const [val, text] of options) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = text;
    sel.appendChild(opt);
  }
  sel.value = value ?? "";

  sel.addEventListener("change", () => {
    opts.onChange?.(sel.value);
    opts.onCommit?.();
  });

  wrap.appendChild(sel);
  return wrap;
}

function fieldColor(label, value, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const id = `c_${Math.random().toString(16).slice(2)}`;
  wrap.innerHTML = `<label for="${id}">${escapeHtml(label)}</label>`;

  const input = document.createElement("input");
  input.type = "color";
  input.id = id;

  const safe = isHexColor(value) ? value : "#000000";
  input.value = safe;

  input.title = "Double-click to clear (unset)";
  input.addEventListener("dblclick", () => {
    opts.onChange?.("");
    opts.onCommit?.();
    toast("ok", "Unset", `${label} cleared`);
  });

  input.addEventListener("change", () => {
    opts.onChange?.(input.value);
    opts.onCommit?.();
  });

  wrap.appendChild(input);
  return wrap;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    c === "&" ? "&amp;" :
    c === "<" ? "&lt;" :
    c === ">" ? "&gt;" :
    c === '"' ? "&quot;" : "&#39;"
  ));
}

function isHexColor(s) {
  return typeof s === "string" && /^#([0-9a-fA-F]{6})$/.test(s);
}

/* ------------------------------ Inspector Patch Helpers ------------------------------ */

function patchGeom(node, patch) {
  updateNode(state.diagram, node.id, { geom: { ...node.geom, ...patch } });
  renderAll();
}

function patchInlineStyleNode(node, patch) {
  const inline = { ...(node.style?.inline || {}) };
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v === undefined || v === "") delete inline[k];
    else inline[k] = v;
  }
  updateNode(state.diagram, node.id, { style: { ...(node.style || {}), inline } });
  renderAll();
}

function patchInlineStyleEdge(edge, patch) {
  const inline = { ...(edge.style?.inline || {}) };
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v === undefined || v === "") delete inline[k];
    else inline[k] = v;
  }
  updateEdge(state.diagram, edge.id, { style: { ...(edge.style || {}), inline } });
  renderAll();
}

function getStylePresetsFor(kind) {
  const builtIn = kind === "edge"
    ? ["default", "dashed", "muted", "danger"]
    : ["state", "process", "decision", "start", "end", "note", "hot", "muted", "danger", "success"];
  const custom = Object.keys(state.diagram?.styles?.classes || {});
  const set = new Set([...builtIn, ...custom]);
  return Array.from(set);
}

/* ------------------------------ Delete / Duplicate ------------------------------ */

function onDeleteSelection() {
  const sel = state.selection;
  if (sel.type === "node") {
    removeNode(state.diagram, sel.id);
    setSelection("none", null);
    renderAll();
    commitHistory("Delete node");
    return;
  }
  if (sel.type === "edge") {
    removeEdge(state.diagram, sel.id);
    setSelection("none", null);
    renderAll();
    commitHistory("Delete edge");
  }
}

function onDuplicateSelection() {
  const created = duplicateSelection(state.diagram, state.selection, { dx: 24, dy: 24 });
  if (created) {
    setSelection(created.type, created.id);
    renderAll();
    commitHistory("Duplicate");
    toast("ok", "Duplicated", `${created.type} duplicated`);
  }
}

/* ------------------------------ EXPORT: SVG + PNG ------------------------------ */

function safeFileBaseName() {
  const t = String(state.diagram?.meta?.title || "diagram").trim() || "diagram";
  return t
    .replace(/[\\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getThemeVarsForExport() {
  // Resolve CSS variables (so exported SVG looks identical)
  const app = $("#appRoot");
  const cs = getComputedStyle(app);
  const pick = (name) => cs.getPropertyValue(name).trim();

  return {
    fg0: pick("--fg-0") || "#e5e7eb",
    fg1: pick("--fg-1") || "#cbd5e1",
    fg2: pick("--fg-2") || "#94a3b8",
    bg0: pick("--bg-0") || "#0b1220",
    bg1: pick("--bg-1") || "#0f172a",
    canvasBg: pick("--canvas-bg") || "#070d18",
    gridDot: pick("--grid-dot") || "rgba(148,163,184,.14)",
    gridLine: pick("--grid-line") || "rgba(148,163,184,.10)",
  };
}

function buildExportSVG({ includeBackground = true, includeGrid = false, padding = 48 } = {}) {
  const svg = $("#svgCanvas");
  const d = ensureDefaults(state.diagram);

  // Clone
  const clone = svg.cloneNode(true);

  // Ensure xmlns
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");

  // Remove overlays (selection, ports, preview)
  const overlays = clone.querySelector("#overlays");
  if (overlays) overlays.innerHTML = "";

  // Hide grid unless requested
  const gridRect = clone.querySelector("#gridRect");
  if (gridRect) gridRect.style.display = includeGrid ? "block" : "none";

  // Compute bounds in WORLD coords and make a fit export at scale 1
  const b = getBounds(d);
  const w = Math.max(1, (b.maxX - b.minX) + padding * 2);
  const h = Math.max(1, (b.maxY - b.minY) + padding * 2);

  clone.setAttribute("width", String(Math.round(w)));
  clone.setAttribute("height", String(Math.round(h)));
  clone.setAttribute("viewBox", `0 0 ${Math.round(w)} ${Math.round(h)}`);

  // Set viewport transform to map world->export
  const viewport = clone.querySelector("#viewport");
  if (viewport) {
    const tx = -b.minX + padding;
    const ty = -b.minY + padding;
    viewport.setAttribute("transform", `translate(${tx},${ty}) scale(1)`);
  }

  // Inject export styles + theme vars directly into SVG
  const defs = clone.querySelector("#svgDefs") || clone.querySelector("defs");
  const theme = getThemeVarsForExport();
  const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");

  styleEl.textContent = `
    :root{
      --fg-0:${theme.fg0};
      --fg-1:${theme.fg1};
      --fg-2:${theme.fg2};
      --canvas-bg:${theme.canvasBg};
      --grid-dot:${theme.gridDot};
      --grid-line:${theme.gridLine};
    }
    text{ font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial, "Noto Sans", "Liberation Sans", sans-serif; }
  `.trim();

  defs?.appendChild(styleEl);

  // Add background rect (behind everything)
  if (includeBackground) {
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("x", "0");
    bg.setAttribute("y", "0");
    bg.setAttribute("width", String(Math.round(w)));
    bg.setAttribute("height", String(Math.round(h)));
    bg.setAttribute("fill", theme.canvasBg || "#070d18");

    // Insert before gridRect (or first child)
    const first = clone.firstChild;
    clone.insertBefore(bg, first);
  }

  // Serialize
  const xml = new XMLSerializer().serializeToString(clone);
  const header = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  return { xml: header + xml, width: Math.round(w), height: Math.round(h) };
}

function exportAsSVG(opts = {}) {
  try {
    const { xml } = buildExportSVG(opts);
    const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    downloadBlob(blob, `${safeFileBaseName()}.svg`);
    toast("ok", "Exported SVG", "Downloaded .svg");
  } catch (e) {
    toast("err", "SVG export failed", String(e?.message || e));
  }
}

async function exportAsPNG({ includeBackground = true, includeGrid = false, padding = 48, scale = 2 } = {}) {
  try {
    const { xml, width, height } = buildExportSVG({ includeBackground, includeGrid, padding });

    const svgBlob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.decoding = "async";
    // Important for drawing; same-origin blob is OK
    img.onload = async () => {
      try {
        const s = Math.max(1, Number(scale) || 2);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * s);
        canvas.height = Math.round(height * s);
        const ctx = canvas.getContext("2d");

        // High quality scaling
        ctx.setTransform(s, 0, 0, s, 0, 0);

        // Background already in SVG, but keep a fallback:
        if (includeBackground) {
          const theme = getThemeVarsForExport();
          ctx.fillStyle = theme.canvasBg || "#070d18";
          ctx.fillRect(0, 0, width, height);
        }

        ctx.drawImage(img, 0, 0, width, height);

        await new Promise((resolve) => {
          canvas.toBlob((pngBlob) => {
            if (!pngBlob) throw new Error("Failed to produce PNG blob");
            downloadBlob(pngBlob, `${safeFileBaseName()}.png`);
            resolve();
          }, "image/png");
        });

        toast("ok", "Exported PNG", `Downloaded .png (${s}x)`);
      } catch (e) {
        toast("err", "PNG export failed", String(e?.message || e));
      } finally {
        URL.revokeObjectURL(url);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast("err", "PNG export failed", "Could not render SVG to image");
    };

    img.src = url;
  } catch (e) {
    toast("err", "PNG export failed", String(e?.message || e));
  }
}
