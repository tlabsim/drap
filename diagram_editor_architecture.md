# Diagram Editor (State/Flow) — Architecture & Roadmap (No-Dependency Web App)

> A self-contained browser app (HTML/CSS/JS + SVG) to build **state diagrams** and **flowcharts** via drag-and-drop, with a **shareable code format** that can fully regenerate diagrams (structure + style + positions + routing).

---

## 1) Objectives

### Primary goals (v1)
- Create/edit **nodes** and **edges** visually.
- Drag to move nodes; drag-connect to create edges.
- A **properties pane** for editing geometry, labels, routing, arrowheads, and styling.
- **Stunning visuals** using pure SVG + CSS (themes, shadows, rounded corners, crisp typography).
- A **diagram code** (DGSL) that can:
  - Reconstruct the full diagram exactly.
  - Encode **positions/sizes**, **styles**, **labels**, **edge routing**, **arrow styles**, and **layout directives**.

### Non-goals (v1)
- No external libraries, no build step, no server requirement.
- No real-time collaborative editing (future).

---

## 2) Key Design Principles

1. **Single Source of Truth**: Diagram model is authoritative; renderer reflects it.
2. **Round-trip Safety**: Import DGSL → edit → export DGSL without losing supported fields.
3. **Extensibility**:
   - Diagram types are pluggable (state/flow now; sequence/ERD later).
   - DGSL parser is tolerant: unknown directives preserved (forward compatible).
4. **Separation of Concerns**:
   - Model, DSL, rendering, and UI interactions are separate modules.
5. **No Dependency**: Vanilla JS + modern browser APIs only.

---

## 3) High-Level System Overview

### UI Layout
- **Toolbar**: New / Import / Export / Undo / Redo / Zoom / Grid / Theme / Export SVG.
- **Palette**: Node types (State, Process, Decision, Start, End, Note).
- **Canvas**: SVG-based editor with pan/zoom and snapping.
- **Properties Pane**: Context-sensitive properties for selected items.
- **DGSL Panel (optional)**: View/edit code, validate, and re-render.

### Runtime Pipeline
1. User action (drag, click, edit property)
2. UI dispatches an **intent/command**
3. Model updates (validated)
4. Renderer updates SVG
5. Selection/inspector reflects updated state
6. (Optional) Autosave to localStorage

---

## 4) File & Module Structure (3–4 JS Files)

Recommended 4-file structure (still small, no build tools):

### 4.1 `model.js` — Data Model & Core Ops
Responsibilities:
- Diagram/Node/Edge structures
- ID generation & indexing
- Validation rules (unique IDs, edge endpoints exist, etc.)
- CRUD operations:
  - add/remove/update nodes/edges
  - connect/disconnect edges
  - selection helpers (hit-test keys)
- Command layer (future): undo/redo stack via immutable diffs or command objects

Exports:
- `createDiagram()`
- `addNode(diagram, nodeSpec)`
- `addEdge(diagram, edgeSpec)`
- `updateNode(diagram, id, patch)`
- `updateEdge(diagram, id, patch)`
- `removeNode/Edge`
- `cloneDiagram` (for undo/redo)

### 4.2 `dsl.js` — DGSL Parser/Serializer & Migrations
Responsibilities:
- Parse DGSL text into Diagram model
- Serialize Diagram model into DGSL text
- Schema versioning & migrations
- Tolerant parsing:
  - Unknown directives are stored under `diagram.meta._unknown` or `entity.data._unknown`
  - On export, unknown blocks can be re-emitted (best-effort round-trip)

Exports:
- `parseDGSL(text) -> { diagram, warnings, errors }`
- `stringifyDGSL(diagram) -> text`
- `migrate(diagramOrAst) -> normalizedDiagram`

### 4.3 `renderer.js` — SVG Rendering & Geometry
Responsibilities:
- Build/update SVG DOM for:
  - nodes (shapes + labels)
  - edges (paths + labels + arrowheads)
  - selection outlines, handles, ports, hover highlights
- Style resolution:
  - defaults → type styles → class styles → inline overrides
- Edge routing/path generation:
  - straight, elbow, curve, auto
- View transforms (support): apply pan/zoom to main viewport group

Exports:
- `render(diagram, viewState, svgRoot)`
- `measureText` (optional fallback estimation)
- `computeEdgePath(edge, nodes, layoutHints)`

### 4.4 `app.js` — UI Orchestration & Interaction Controller
Responsibilities:
- Initialize UI, bind events, manage selection, manage properties pane
- Pointer interactions:
  - select, drag node, connect edge, drag control points (future)
  - pan/zoom wheel/drag
- Clipboard import/export
- LocalStorage autosave/load
- Keyboard shortcuts (future): delete, undo, redo, duplicate, align

Exports:
- none (entrypoint)

---

## 5) Core Data Model (Single Source of Truth)

### 5.1 Diagram

```js
diagram = {
  meta: {
    title,
    version,
    theme,
    gridSize,
    background,
    _unknown: { directives: [] } // forward-compat
  },
  layout: {
    mode: "manual" | "flow" | "force",
    flowDir: "LR" | "RL" | "TB" | "BT",
    spacingX,
    spacingY,
    _unknown: {}
  },
  styles: {
    classes: { /* [className]: StyleObject */ },
    selectors: { /* optional future selectors */ },
    _unknown: {}
  },
  nodes: { /* [id]: Node */ },
  edges: { /* [id]: Edge */ }
};
```

### 5.2 Node

```js
node = {
  id,
  type,                 // "state" | "process" | "decision" | ...
  label,                // string (v1)
  geom: { x, y, w, h, rotation: 0 },
  align: "center" | "left" | "right" | "top" | "bottom",
  ports: null | { /* future: named ports or offsets */ },
  style: { classList: [], inline: {} },
  data: { /* extensible payload */ },
  _unknown: {}
};
```

### 5.3 Edge

```js
edge = {
  id,
  from,
  to,                   // node ids
  label,
  route: {
    kind: "auto" | "straight" | "elbow" | "curve",
    points: null | [ { x, y } /* ... */ ], // explicit anchors (future)
    _unknown: {}
  },
  arrow: {
    start: "none" | "dot" | "arrow" | "circle",
    end: "triangle" | "vee" | "arrow" | "none",
    size: 10,
    filled: true
  },
  style: { classList: [], inline: {} },
  data: {},
  _unknown: {}
};
```

---

## 6) Styling System (Predefined + Custom)

### 6.1 Sources of style
1. **Built-in defaults** (per node type, per edge)
2. **Class styles** defined via DGSL `@style .class { ... }`
3. **Inline overrides** on specific node/edge via `@style k:v; ...`

### 6.2 Style priority order
**Defaults** → **Type styles** → **Class styles (stacked in order)** → **Inline overrides**

### 6.3 Supported properties (v1)
Nodes:
- `fill`, `stroke`, `strokeWidth`, `radius`
- `shadow` (none|soft|strong) via SVG filters
- `fontFamily`, `fontSize`, `textColor`, `fontWeight`
- `opacity`, `dash`

Edges:
- `stroke`, `strokeWidth`, `dash`, `opacity`
- `labelColor`, `labelBg` (future)
- `arrowStart`, `arrowEnd`, `arrowSize`, `arrowFilled`

### 6.4 Style library UX
- Properties pane provides a dropdown:
  - **Built-in styles** (Default, Primary, Danger, Muted, ...)
  - **Custom styles** loaded from DGSL
- `classList` is editable as multi-select tags.

---

## 7) DGSL (Diagram Code) — Specification v0.1

### 7.1 Design goals
- Human-editable & diff-friendly
- Stable identifiers
- Versioned header
- Forward compatible (unknown directives preserved)

### 7.2 Example
```txt
@diagram v0.1
@meta title:"Order Flow" grid:10 theme:"light"
@layout mode:"manual"

@style .state { fill:#ffffff; stroke:#1f2937; radius:14; shadow:soft; }
@style .hot   { fill:#fff1f2; stroke:#be123c; }
@style edge.default { stroke:#334155; strokeWidth:2; arrowEnd:triangle; }

node A : state  "Idle"    @pos(120,120) @size(140,70) @class(state)
node B : state  "Cooking" @pos(360,120) @size(160,70) @class(state hot)
node C : end    "Done"    @pos(620,120) @size(120,70) @class(state)

edge e1 A -> B : "start"  @route(elbow) @arrow(end:triangle size:10)
edge e2 B -> C : "finish" @route(curve) @arrow(end:vee)
```

### 7.3 Grammar elements (conceptual)
- Directives: `@diagram`, `@meta`, `@layout`, `@style`
- Statements: `node ...`, `edge ...`
- Annotations: `@pos`, `@size`, `@class`, `@style`, `@route`, `@arrow`, `@data`

### 7.4 Forward compatibility rules
- Unknown `@directive` lines preserved under `diagram.meta._unknown`
- Unknown `@annotation(...)` on nodes/edges preserved under `entity._unknown`
- On export, unknown blocks can be re-emitted (best effort), ensuring future versions don’t break older editors.

### 7.5 Positioning & layout encoding
- Manual positioning uses `@pos(x,y)` and `@size(w,h)`
- Auto-layout uses:
  - `@layout mode:"flow"` and global spacing
  - optional per-node:
    - `@lock(true)` to freeze a node in auto mode
    - `@rank(n)` / `@layer(n)` (future)

---

## 8) Rendering Strategy (SVG)

### 8.1 SVG structure
- `<svg>`
  - `<defs>`: markers (arrowheads), filters (shadows)
  - `<g id="viewport">` transformed for pan/zoom
    - `<g id="edges">` (paths, labels)
    - `<g id="nodes">` (shapes, labels)
    - `<g id="overlays">` (selection, handles, ports)

### 8.2 Node visuals
- Node type determines base shape:
  - state/process: rounded rect
  - decision: diamond
  - start/end: pill/circle
  - note: rect w/ folded corner (future)
- Text centered or aligned based on `align`

### 8.3 Edge routing
- v1: basic algorithms
  - straight: line between boundary intersection points
  - elbow: orthogonal segments (simple heuristics)
  - curve: quadratic/cubic bezier with control points from heuristics
  - auto: chooses elbow/curve depending on diagram mode
- v1.1+: editable bend points & control points

---

## 9) Interaction Model

### 9.1 Tools / Modes
- Select tool (default)
- Node creation (click to place or drag from palette)
- Edge connect tool (drag from node handle to target)

### 9.2 Selection & handles
- Selected node shows:
  - bounding box
  - resize handles (future v1.1)
  - connect handle (v1)
- Selected edge shows:
  - stroke highlight
  - label edit affordance
  - route handles (future)

### 9.3 Properties pane
Context-sensitive:
- Node: label/type, position/size, styles/classes
- Edge: label, route kind, arrow style, stroke style

---

## 10) Extensibility Points (Planned)

### 10.1 Diagram Type Plugins (v2)
Introduce a registry:
- `DiagramType` interface:
  - supported node types & defaults
  - allowed edge types and validation rules
  - rendering overrides (optional)
  - layout strategy options
  - property schema for inspector UI

This enables:
- Sequence diagrams
- ER diagrams
- UML class diagrams
- Mind maps
- Network topologies

### 10.2 Property Schema System (v2)
- JSON-like schema describing editable properties for each entity type:
  - `label`, `style`, `route`, `data.*`
- Inspector UI generated from schema (reduces manual UI coding)

### 10.3 Layout Engines (v1.2+)
- `layout/flow.js`: DAG-like layered layout (basic)
- `layout/force.js`: force-directed (optional)
- Keep all layout code internal (no external libs)

### 10.4 Rich Text / Labels (v2+)
- Multi-line labels, text wrapping
- Inline formatting tokens (bold/italic) or markdown-lite
- Edge label background bubbles

### 10.5 Ports & Anchors (v1.1+)
- Node ports: N/E/S/W or custom
- Edge attaches to a specific port for clean diagrams

### 10.6 Theming System (v1.1+)
- Themes stored as style classes + meta
- Light/dark + brand palettes
- Export/import theme blocks in DGSL

### 10.7 Export & Integration (v1.2+)
- SVG export (v1)
- PNG export (future)
- JSON export (optional secondary)
- Embed mode (render-only viewer from DGSL)

### 10.8 Collaboration (v3)
- CRDT or OT synchronization using DGSL or normalized JSON
- Presence cursors, comments, version history

---

## 11) Quality Attributes & Constraints

### Performance
- Target 200–500 nodes smoothly
- Incremental rendering:
  - update only changed nodes/edges (future optimization)

### Accessibility
- Keyboard navigation (future)
- Visible focus states
- Contrast-safe themes

### Robustness
- Parser warnings and non-fatal errors
- Version migrations
- Safe handling of malformed DGSL

---

## 12) Path Forward (Milestones)

### Milestone A — MVP (v1)
- SVG renderer + default styles
- Add/move nodes
- Connect edges
- Selection + properties pane edits
- DGSL import/export round-trip
- LocalStorage autosave
- Grid + zoom/pan basic
- Export SVG

### Milestone B — Editor Power (v1.1)
- Undo/redo
- Multi-select
- Snap/grid, align/distribute
- Edge label editing UX polish
- Bend/control point editing for elbow/curve

### Milestone C — Layout & Sharing (v1.2)
- Flow auto-layout (layered)
- URL hash share (DGSL encoded)
- Diagram templates / presets

### Milestone D — Extensible Platform (v2)
- Plugin registry for diagram types
- Schema-driven inspector
- Ports/anchors mature
- Rich labels
- Multiple pages/layers (optional)

---

## 13) Implementation Notes (No-dependency)

- Modern JS (ES6 modules) OR simple IIFE modules (if single-file distribution).
- Prefer ES modules with `<script type="module">` to keep modularity.
- Keep all assets local: no external fonts; use system fonts.
- Avoid heavy DOM churn: use keyed updates or small “diff” updates (later).

---

## 14) Open Decisions (Finalize during v1 build)
- DGSL whitespace & quoting rules (keep minimal strictness)
- Edge ID generation strategy (`e1`, `e2`, uuid-like)
- How much unknown DGSL is re-emitted (best effort vs. stored raw blocks)
- Default routing heuristics for elbow/curve
