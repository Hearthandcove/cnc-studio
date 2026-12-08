/* CNC Studio Lite - UI, canvas and interaction */
(function () {
  "use strict";

  const G = window.CAM.Geom;
  const POST = window.CAM.Post;

  const $ = s => document.querySelector(s);
  const canvas = $("#canvas");
  const ctx = canvas.getContext("2d");

  const state = {
    shapes: [],
    ops: [],
    nextId: 1,
    selection: [],
    nextGroupId: 1,
    selectedOp: null,
    tool: "select",
    view: { scale: 4, ox: 60, oy: 400 },
    drag: null,
    poly: null,
    mouse: { x: 0, y: 0 },
    plan: null,
    cache: null,
    settings: { safeZ: 5, clearanceZ: 1, maxFeed: 800, dwell: 2, returnHome: false, startAt: "center" },
    sim: { active: false, playing: false, time: 0, total: 0, data: [], idx: 0, speed: 3 },
    viewTouched: false,
    snap: true,
    material: false,
    materialImg: null,
    editShape: null,
    tools: []
  };

  /* ------------------------------------------------------------------ */
  /* helpers                                                             */
  /* ------------------------------------------------------------------ */

  const nf = (v, d) => (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toFixed(d);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function toast(msg, ms) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), ms || 2600);
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m ? m + "m " + String(s).padStart(2, "0") + "s" : s + "s";
  }

  /* ------------------------------------------------------------------ */
  /* view <-> world                                                      */
  /* ------------------------------------------------------------------ */

  function screenToWorld(px, py) {
    const v = state.view;
    return { x: (px - v.ox) / v.scale, y: (v.oy - py) / v.scale };
  }
  function worldToScreen(p) {
    const v = state.view;
    return { x: v.ox + p.x * v.scale, y: v.oy - p.y * v.scale };
  }

  function contentBounds() {
    if (state.plan && state.plan.stats && state.plan.stats.bounds) {
      const b = state.plan.stats.bounds;
      return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
    }
    const paths = [];
    for (const s of state.shapes) for (const c of s.contours) paths.push(c);
    return G.bbox(paths);
  }

  function fit() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w < 10 || h < 10) return;
    const bb = contentBounds();
    const pad = 56;
    if (!bb) {
      const s = Math.min((w - pad * 2) / 300, (h - pad * 2) / 180);
      state.view = { scale: Math.max(0.8, s), ox: pad, oy: h - pad };
      draw();
      return;
    }
    const bw = Math.max(1, bb.maxX - bb.minX);
    const bh = Math.max(1, bb.maxY - bb.minY);
    const s = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh, 18);
    const scale = Math.max(0.25, s);
    const left = (w - bw * scale) / 2;
    const top = (h - bh * scale) / 2;
    state.view.scale = scale;
    state.view.ox = left - bb.minX * scale;
    state.view.oy = top + bb.maxY * scale;
    draw();
  }

  /* ------------------------------------------------------------------ */
  /* canvas sizing                                                       */
  /* ------------------------------------------------------------------ */

  let dpr = 1;
  function resize() {
    dpr = Math.min(3, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    if (!state.viewTouched) fit();
    else draw();
  }

  /* ------------------------------------------------------------------ */
  /* shapes                                                              */
  /* ------------------------------------------------------------------ */

  function addShape(name, contours) {
    const clean = contours
      .map(c => c.map(p => ({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 })))
      .filter(c => c.length >= 3);
    if (!clean.length) return null;
    const shape = { id: state.nextId++, name: name || "Vector " + state.nextId, contours: clean, groupId: null };
    state.shapes.push(shape);
    state.selection = [shape.id];
    $("#empty").style.display = "none";
    compile();
    if (state.shapes.length === 1) fit();
    renderVectors();
    renderOps();
    draw();
    pushHistory();
    return shape;
  }

  function removeShapes(ids) {
    if (!ids.length) return;
    const drop = new Set(ids);
    state.shapes = state.shapes.filter(s => !drop.has(s.id));
    for (const op of state.ops) op.shapeIds = op.shapeIds.filter(x => !drop.has(x));
    state.ops = state.ops.filter(op => op.shapeIds.length > 0);
    state.selection = state.selection.filter(id => !drop.has(id));
    compile();
    renderVectors();
    renderOps();
    draw();
  }

  function groupMembers(shape) {
    if (!shape) return [];
    if (shape.groupId == null) return [shape];
    return state.shapes.filter(s => s.groupId === shape.groupId);
  }

  function selectShape(shape, additive) {
    if (!shape) { if (!additive) state.selection = []; return; }
    const ids = groupMembers(shape).map(s => s.id);
    if (additive) {
      const allIn = ids.every(id => state.selection.indexOf(id) >= 0);
      if (allIn) state.selection = state.selection.filter(id => ids.indexOf(id) < 0);
      else for (const id of ids) if (state.selection.indexOf(id) < 0) state.selection.push(id);
    } else {
      state.selection = ids.slice();
    }
  }

  function selectedShapes() {
    if (state.selection.length) {
      return state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
    }
    return state.shapes.slice();
  }

  function groupSelection() {
    const shapes = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
    if (shapes.length < 2) { toast("Shift-click to select two or more vectors, then group"); return; }
    const gid = state.nextGroupId++;
    for (const s of shapes) s.groupId = gid;
    renderVectors();
    draw();
    toast("Grouped " + shapes.length + " vectors");
  }

  function ungroupSelection() {
    const shapes = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0 && s.groupId != null);
    if (!shapes.length) { toast("The selection is not grouped"); return; }
    const gids = new Set(shapes.map(s => s.groupId));
    for (const s of state.shapes) if (gids.has(s.groupId)) s.groupId = null;
    renderVectors();
    draw();
    toast("Ungrouped");
  }

  function centreSelection(axis) {
    const shapes = selectedShapes();
    if (!shapes.length) { toast("Draw or import a vector first"); return; }

    const paths = [].concat.apply([], shapes.map(s => s.contours));
    const bb = G.bbox(paths);
    if (!bb) return;

    const dx = axis === "v" ? 0 : 150 - (bb.minX + bb.maxX) / 2;
    const dy = axis === "h" ? 0 : 90 - (bb.minY + bb.maxY) / 2;

    for (const s of shapes) s.contours = G.translatePaths(s.contours, dx, dy);

    compile();
    renderVectors();
    draw();
    const w = bb.maxX - bb.minX, h = bb.maxY - bb.minY;
    if (w > 300 || h > 180) toast("Centred — the vector is larger than the 300 × 180 mm bed", 4000);
    else toast("Centred " + (axis === "h" ? "horizontally" : axis === "v" ? "vertically" : "on the bed"));
  }

  /* ------------------------------------------------------------------ */
  /* history, project files, transforms, combine, points, material       */
  /* ------------------------------------------------------------------ */

  const history = { stack: [], index: -1, lock: false };

  function projectData() {
    return {
      v: 1,
      shapes: state.shapes,
      ops: state.ops,
      settings: state.settings,
      nextId: state.nextId,
      nextGroupId: state.nextGroupId,
      selection: state.selection
    };
  }

  function pushHistory() {
    if (history.lock) return;
    const snap = JSON.stringify(projectData());
    if (history.index >= 0 && history.stack[history.index] === snap) return;
    history.stack = history.stack.slice(0, history.index + 1);
    history.stack.push(snap);
    if (history.stack.length > 60) history.stack.shift();
    history.index = history.stack.length - 1;
    syncHistoryButtons();
  }

  function syncHistoryButtons() {
    const u = $("#btn-undo"), r = $("#btn-redo");
    if (u) u.disabled = history.index <= 0;
    if (r) r.disabled = history.index >= history.stack.length - 1;
  }

  function applyData(data) {
    history.lock = true;
    state.shapes = JSON.parse(JSON.stringify(data.shapes || []));
    state.ops = JSON.parse(JSON.stringify(data.ops || []));
    state.settings = Object.assign({}, state.settings, data.settings || {});
    state.nextId = data.nextId || 1;
    state.nextGroupId = data.nextGroupId || 1;
    state.selection = (data.selection || []).slice();
    syncMachineInputs();
    compile();
    renderVectors();
    renderOps();
    draw();
    history.lock = false;
  }

  function undo() {
    if (history.index <= 0) return;
    history.index--;
    applyData(JSON.parse(history.stack[history.index]));
    syncHistoryButtons();
  }

  function redo() {
    if (history.index >= history.stack.length - 1) return;
    history.index++;
    applyData(JSON.parse(history.stack[history.index]));
    syncHistoryButtons();
  }

  function syncMachineInputs() {
    const map = { "#m-safe": "safeZ", "#m-clear": "clearanceZ", "#m-feed": "maxFeed", "#m-dwell": "dwell" };
    for (const sel in map) { const el = $(sel); if (el) el.value = state.settings[map[sel]]; }
    const st = $("#m-start"); if (st) st.value = state.settings.startAt || "center";
    const hm = $("#m-home"); if (hm) hm.checked = !!state.settings.returnHome;
  }

  function saveProject() {
    const blob = new Blob([JSON.stringify(projectData(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "project.cncproj";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast("Project saved");
  }

  function loadProjectFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (!Array.isArray(data.shapes) || !Array.isArray(data.ops)) throw new Error("not a project file");
        pushHistory();
        applyData(data);
        pushHistory();
        fit();
        toast("Project loaded");
      } catch (err) {
        toast("Could not read that project: " + err.message, 4200);
      }
    };
    reader.readAsText(file);
  }

  function selectedForEdit() {
    return state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
  }

  function transformSelection(fn, label) {
    const shapes = selectedForEdit();
    if (!shapes.length) { toast("Select a vector first"); return; }
    pushHistory();
    for (const s of shapes) s.contours = G.transformPaths(s.contours, fn);
    compile(); renderVectors(); draw();
    pushHistory();
    toast(label);
  }

  function selectionCentre() {
    const paths = [].concat.apply([], selectedForEdit().map(s => s.contours));
    const bb = G.bbox(paths);
    return bb ? { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 } : null;
  }

  function applyMove(dx, dy) {
    if (!dx && !dy) return;
    transformSelection(p => ({ x: p.x + dx, y: p.y + dy }), "Moved " + dx + " / " + dy + " mm");
  }

  function applyScale(pct) {
    const c = selectionCentre();
    if (!c || !pct || pct === 100) return;
    const s = pct / 100;
    transformSelection(p => ({ x: c.x + (p.x - c.x) * s, y: c.y + (p.y - c.y) * s }), "Scaled to " + pct + " %");
  }

  function applyRotate(deg) {
    const c = selectionCentre();
    if (!c || !deg) return;
    transformSelection(p => {
      const a = deg * Math.PI / 180;
      return {
        x: c.x + (p.x - c.x) * Math.cos(a) - (p.y - c.y) * Math.sin(a),
        y: c.y + (p.x - c.x) * Math.sin(a) + (p.y - c.y) * Math.cos(a)
      };
    }, "Rotated " + deg + "°");
  }

  function applyMirror(axis) {
    const c = selectionCentre();
    if (!c) return;
    transformSelection(p => axis === "x" ? { x: 2 * c.x - p.x, y: p.y } : { x: p.x, y: 2 * c.y - p.y },
      "Mirrored " + (axis === "x" ? "horizontally" : "vertically"));
  }

  function duplicateSelection(copies, dx, dy) {
    const shapes = selectedForEdit();
    if (!shapes.length) return;
    const n = Math.max(1, Math.min(50, Math.round(copies || 1)));
    const created = [];
    pushHistory();
    for (let k = 1; k <= n; k++) {
      for (const s of shapes) {
        const copy = {
          id: state.nextId++,
          name: s.name + " copy",
          groupId: null,
          contours: s.contours.map(c => c.map(p => ({ x: p.x + dx * k, y: p.y + dy * k })))
        };
        state.shapes.push(copy);
        created.push(copy.id);
      }
    }
    state.selection = created;
    compile(); renderVectors(); draw();
    pushHistory();
    toast(n * shapes.length + " copies added");
  }

  function combineSelection(op, label) {
    const shapes = selectedForEdit();
    if (shapes.length < 2) { toast("Select two or more vectors (Shift-click)"); return; }

    const ordered = state.selection.map(id => state.shapes.find(s => s.id === id)).filter(Boolean);
    const base = ordered[0];
    const rest = ordered.slice(1);
    const restPaths = [].concat.apply([], rest.map(s => s.contours));

    let result;
    try {
      result = G.booleanOp(base.contours, restPaths, op);
    } catch (err) {
      toast("Combine failed: " + err.message);
      return;
    }
    if (!result.length) { toast("The result is empty"); return; }

    pushHistory();
    const ids = ordered.map(s => s.id);
    state.shapes = state.shapes.filter(s => ids.indexOf(s.id) < 0);
    const shape = {
      id: state.nextId++,
      name: label || (op === "union" ? "Union" : op === "subtract" ? "Subtract" : "Intersect"),
      groupId: null,
      contours: result
    };
    state.shapes.push(shape);
    for (const o of state.ops) o.shapeIds = o.shapeIds.filter(id => ids.indexOf(id) < 0);
    state.ops = state.ops.filter(o => o.shapeIds.length);
    state.selection = [shape.id];
    compile(); renderVectors(); renderOps(); draw();
    pushHistory();
    toast("Combined " + ordered.length + " vectors");
  }

  function weldSelection() {
    if (selectedForEdit().length < 2) {
      toast("Shift-click to select two or more vectors, then weld");
      return;
    }
    combineSelection("union", "Weld");
  }

  function explodeSelection() {
    const shapes = selectedForEdit();
    if (!shapes.length) { toast("Select a vector first"); return; }

    let split = 0;
    const newSelection = [];
    pushHistory();

    for (const s of shapes) {
      if (s.contours.length <= 1) { newSelection.push(s.id); continue; }
      const at = state.shapes.indexOf(s);
      if (at < 0) continue;
      state.shapes.splice(at, 1);

      const pieces = [];
      s.contours.forEach((c, i) => {
        const piece = {
          id: state.nextId++,
          name: s.name + " " + (i + 1),
          groupId: null,
          contours: [c.map(p => ({ x: p.x, y: p.y }))]
        };
        state.shapes.push(piece);
        pieces.push(piece.id);
      });

      for (const op of state.ops) {
        const k = op.shapeIds.indexOf(s.id);
        if (k >= 0) op.shapeIds.splice(k, 1, ...pieces);
      }

      newSelection.push(...pieces);
      split++;
    }

    if (!split) { toast("Nothing to explode — every selected vector already has one contour"); return; }
    state.selection = newSelection;
    compile(); renderVectors(); renderOps(); draw();
    pushHistory();
    toast("Exploded into " + newSelection.length + " vectors");
  }

  function snapPt(p) {
    if (!state.snap) return p;
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }

  /* ---------------- material preview ---------------- */

  function buildMaterial() {
    state.materialImg = null;
    if (!state.material || !state.plan || !state.plan.moves.length) return;
    const cuts = state.plan.moves.filter(m => m.kind === "cut");
    if (!cuts.length) return;
    const b = state.plan.stats.bounds;
    if (!b) return;

    const pad = 2;
    const x0 = b.minX - pad, y0 = b.minY - pad;
    const w = Math.max(1, b.maxX - b.minX + pad * 2);
    const h = Math.max(1, b.maxY - b.minY + pad * 2);
    const step = Math.max(0.35, Math.max(w, h) / 600);
    const nx = Math.max(2, Math.ceil(w / step));
    const ny = Math.max(2, Math.ceil(h / step));
    const grid = new Float32Array(nx * ny);

    for (const m of cuts) {
      const r = m.r || 1;
      const i0 = Math.max(0, Math.floor((Math.min(m.from.x, m.to.x) - r - x0) / step));
      const i1 = Math.min(nx - 1, Math.ceil((Math.max(m.from.x, m.to.x) + r - x0) / step));
      const j0 = Math.max(0, Math.floor((Math.min(m.from.y, m.to.y) - r - y0) / step));
      const j1 = Math.min(ny - 1, Math.ceil((Math.max(m.from.y, m.to.y) + r - y0) / step));
      if (i1 < i0 || j1 < j0) continue;
      const z = Math.min(m.from.z, m.to.z);
      const ax = m.from.x, ay = m.from.y, bx = m.to.x, by = m.to.y;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1e-9;
      for (let j = j0; j <= j1; j++) {
        const py = y0 + (ny - 1 - j + 0.5) * step;
        for (let i = i0; i <= i1; i++) {
          const px = x0 + (i + 0.5) * step;
          let t = ((px - ax) * dx + (py - ay) * dy) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = ax + dx * t - px, ey = ay + dy * t - py;
          if (ex * ex + ey * ey <= r * r) {
            const k = j * nx + i;
            if (z < grid[k]) grid[k] = z;
          }
        }
      }
    }

    let deepest = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] < deepest) deepest = grid[i];
    const maxD = Math.max(0.5, -deepest);

    const cv = document.createElement("canvas");
    cv.width = nx; cv.height = ny;
    const c2 = cv.getContext("2d");
    const img = c2.createImageData(nx, ny);
    const base = [247, 240, 228], dark = [168, 128, 88];
    for (let i = 0; i < grid.length; i++) {
      const t = Math.min(1, -grid[i] / maxD);
      const k = i * 4;
      img.data[k] = Math.round(base[0] + (dark[0] - base[0]) * t);
      img.data[k + 1] = Math.round(base[1] + (dark[1] - base[1]) * t);
      img.data[k + 2] = Math.round(base[2] + (dark[2] - base[2]) * t);
      img.data[k + 3] = 255;
    }
    c2.putImageData(img, 0, 0);
    state.materialImg = { canvas: cv, x: x0, y: y0, w, h };
  }

  /* ---------------- point editing ---------------- */

  function startPointEdit() {
    if (state.selection.length !== 1) { toast("Select one vector to edit its points"); return; }
    state.tool = "edit";
    state.editShape = state.selection[0];
    setTool("select");
    state.tool = "edit";
    canvas.style.cursor = "crosshair";
    $("#tool-hint").textContent = "Drag a point to move it. Delete removes the point under the cursor.";
    draw();
  }

  function editShapeNow() {
    return state.shapes.find(s => s.id === state.editShape) || null;
  }

  function vertexAt(sx, sy) {
    const s = editShapeNow();
    if (!s) return null;
    let best = null, bestD = 9;
    for (let ci = 0; ci < s.contours.length; ci++) {
      const c = s.contours[ci];
      for (let pi = 0; pi < c.length; pi++) {
        const sp = worldToScreen(c[pi]);
        const d = Math.hypot(sp.x - sx, sp.y - sy);
        if (d < bestD) { bestD = d; best = { ci, pi }; }
      }
    }
    return best;
  }

  /* ---------------- tool library + feeds ---------------- */

  const TOOL_KEY = "cncstudio.tools.v1";

  function defaultTools() {
    return [
      { name: "2 mm flat", dia: 2, type: "flat", feed: 700, plunge: 150, rpm: 10000 },
      { name: "3.175 mm flat", dia: 3.175, type: "flat", feed: 800, plunge: 150, rpm: 10000 },
      { name: "6 mm flat", dia: 6, type: "flat", feed: 800, plunge: 120, rpm: 10000 }
    ];
  }

  function loadTools() {
    try {
      const raw = localStorage.getItem(TOOL_KEY);
      state.tools = raw ? JSON.parse(raw) : defaultTools();
    } catch (e) { state.tools = defaultTools(); }
    if (!Array.isArray(state.tools) || !state.tools.length) state.tools = defaultTools();
  }

  function saveTools() {
    try { localStorage.setItem(TOOL_KEY, JSON.stringify(state.tools)); } catch (e) {}
  }

  function renderTools() {
    const body = $("#tools-rows");
    if (!body) return;
    body.innerHTML = "";
    state.tools.forEach((t, i) => {
      const tr = document.createElement("tr");
      tr.dataset.i = i;
      tr.innerHTML = "<td>" + esc(t.name) + "</td><td>" + nf(t.dia, 2) + "</td><td>" + t.type +
        "</td><td>" + Math.round(t.feed) + "</td><td>" + Math.round(t.plunge) + "</td><td>" + Math.round(t.rpm) +
        '</td><td><button class="icon" data-tool-del="' + i + '" title="Delete">✕</button></td>';
      body.appendChild(tr);
    });
  }

  function applyTool(index) {
    const t = state.tools[index];
    if (!t) return;
    const op = state.ops.find(o => o.id === state.selectedOp) || state.ops[state.ops.length - 1];
    if (!op) { toast("Add an operation first, then pick a tool"); return; }
    op.params.toolDia = t.dia;
    op.params.toolType = t.type;
    op.params.feed = t.feed;
    op.params.plunge = t.plunge;
    op.params.rpm = t.rpm;
    compile(); renderOps(); draw();
    toast(t.name + " → " + op.name);
  }

  function addToolFromForm() {
    const t = {
      name: $("#tool-name").value.trim() || "Tool",
      dia: Math.max(0.2, parseFloat($("#tool-dia").value) || 2),
      type: $("#tool-type").value,
      feed: Math.max(1, parseFloat($("#tool-feed").value) || 700),
      plunge: Math.max(1, parseFloat($("#tool-plunge").value) || 150),
      rpm: Math.max(0, parseFloat($("#tool-rpm").value) || 10000)
    };
    state.tools.push(t);
    saveTools();
    renderTools();
    toast("Tool saved");
  }

  function calcFeeds() {
    const chip = parseFloat($("#calc-mat").value) || 0.04;
    const flutes = Math.max(1, parseInt($("#calc-flutes").value, 10) || 2);
    const rpm = Math.max(1000, parseFloat($("#calc-rpm").value) || 10000);
    const dia = Math.max(0.2, parseFloat($("#calc-dia").value) || 2);
    const feed = Math.round(rpm * flutes * chip);
    const clamped = Math.min(feed, state.settings.maxFeed || 800);
    $("#calc-out").textContent = "Chip load " + chip.toFixed(3) + " mm/tooth → " +
      clamped + " mm/min" + (clamped < feed ? " (limited by Max feed)" : "") +
      " · " + dia + " mm, " + flutes + " flutes at " + rpm + " rpm";
    return clamped;
  }

  function useCalcFeed() {
    const op = state.ops.find(o => o.id === state.selectedOp) || state.ops[state.ops.length - 1];
    if (!op) { toast("Select an operation first"); return; }
    op.params.feed = calcFeeds();
    compile(); renderOps(); draw();
    toast("Feed set to " + op.params.feed + " mm/min");
  }

  function addBorder() {
    const shapes = selectedShapes();
    if (!shapes.length) { toast("Draw or import a vector first"); return; }

    const gap = Math.max(0.1, parseFloat($("#border-gap").value) || 0);
    const paths = [].concat.apply([], shapes.map(s => s.contours));
    const bb = G.bbox(paths);
    if (!bb) return;

    const x0 = bb.minX - gap, y0 = bb.minY - gap;
    const x1 = bb.maxX + gap, y1 = bb.maxY + gap;

    const shape = addShape("Border " + gap + " mm", [[
      { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }
    ]]);
    if (!shape) return;

    if (x0 < 0 || y0 < 0 || x1 > 300 || y1 > 180) {
      toast("Border added at " + gap + " mm — it extends past the 300 × 180 mm bed", 4200);
    } else {
      toast("Border added · " + gap + " mm gap");
    }
    renderVectors();
  }

  /* ------------------------------------------------------------------ */
  /* operations                                                          */
  /* ------------------------------------------------------------------ */

  function defaults(type) {
    const base = {
      toolDia: 2, toolType: "flat", depth: 3, stepdown: 1,
      feed: 700, plunge: 150, rpm: 10000, reverse: false, ramp: true
    };
    if (type === "profile") {
      return Object.assign(base, {
        side: "outside", tabs: false, tabCount: 4, tabWidth: 5, tabHeight: 1, dogbone: false
      });
    }
    if (type === "drill") {
      return { toolDia: 2, depth: 3, peck: 1, feed: 300, plunge: 120, rpm: 10000 };
    }
    return Object.assign(base, { strategy: "offset", stepover: 40, angle: 0, finish: true });
  }

  function addOperation(type) {
    const ids = state.selection.length ? state.selection.slice() : state.shapes.map(s => s.id);
    if (!ids.length) { toast("Draw or import a vector first"); return; }
    const count = state.ops.filter(o => o.type === type).length + 1;
    const op = {
      id: state.nextId++,
      type,
      name: (type === "profile" ? "Profile " : type === "drill" ? "Drill " : "Pocket ") + count,
      shapeIds: ids.slice(),
      params: defaults(type),
      error: null
    };
    state.ops.push(op);
    state.selectedOp = op.id;
    compile();
    renderOps();
    draw();
  }

  function compile() {
    const project = { settings: state.settings, ops: [] };

    for (const op of state.ops) {
      op.error = null;
      const shapes = op.shapeIds.map(id => state.shapes.find(s => s.id === id)).filter(Boolean);
      const contours = [].concat.apply([], shapes.map(s => s.contours));
      if (!contours.length) { op.error = "No vector assigned"; continue; }

      const p = op.params;
      let chains, region = null;

      if (op.type === "drill") {
        const holes = G.drillPoints(contours);
        if (!holes.length) { op.error = "No circular holes in this vector"; continue; }
        project.ops.push({ name: op.name, type: "drill", params: p, holes, levels: [] });
        continue;
      }

      if (op.type === "profile") {
        chains = G.profileChains(contours, p.toolDia, p.side);
        if (p.dogbone && p.side === "inside") {
          chains = chains.concat(G.dogboneChains(contours, p.toolDia));
        }
      } else {
        region = G.pocketRegion(contours, p.toolDia);
        if (!region.length) { op.error = "Tool too large for this area"; continue; }
        const step = p.toolDia * Math.max(1, Math.min(90, p.stepover)) / 100;
        chains = p.strategy === "raster"
          ? G.rasterChains(region, step, p.angle, p.finish)
          : G.offsetChains(region, step, p.finish);
      }

      if (!chains.length) { op.error = "No toolpath produced"; continue; }
      if (p.reverse) chains = chains.map(c => ({ pts: c.pts.slice().reverse(), closed: c.closed }));

      const levels = G.depthLevels(p.depth, p.stepdown).map(z => ({ z, chains, region }));
      project.ops.push({ name: op.name, type: op.type, params: p, levels });
    }

    state.plan = POST.plan(project);
    buildCache();
    buildMaterial();
    updateStatus();
    pushHistory();
  }

  function buildCache() {
    const cut = new Path2D(), rapid = new Path2D(), plunge = new Path2D();
    let maxDepth = 0.001;
    for (const m of state.plan.moves) maxDepth = Math.max(maxDepth, -m.to.z, -m.from.z);
    for (const m of state.plan.moves) {
      const p = m.kind === "rapid" ? rapid
        : (Math.abs(m.to.z - m.from.z) > 0.01 && Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) < 1e-6 ? plunge : cut);
      p.moveTo(m.from.x, m.from.y);
      p.lineTo(m.to.x, m.to.y);
    }
    state.cache = { cut, rapid, plunge, maxDepth };
  }

  /* ------------------------------------------------------------------ */
  /* drawing                                                             */
  /* ------------------------------------------------------------------ */

  function draw() {
    if (!canvas.width) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const v = state.view;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    /* grid */
    let step = 1;
    const candidates = [1, 2, 5, 10, 20, 50, 100];
    for (const c of candidates) { step = c; if (c * v.scale >= 9) break; }
    const left = (0 - v.ox) / v.scale, right = (w - v.ox) / v.scale;
    const top = (v.oy - 0) / v.scale, bottom = (v.oy - h) / v.scale;

    ctx.lineWidth = 1;
    ctx.strokeStyle = "#e4e8ee";
    ctx.beginPath();
    for (let x = Math.ceil(left / step) * step; x <= right; x += step) {
      const sx = Math.round(v.ox + x * v.scale) + 0.5;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
    }
    for (let y = Math.ceil(bottom / step) * step; y <= top; y += step) {
      const sy = Math.round(v.oy - y * v.scale) + 0.5;
      ctx.moveTo(0, sy); ctx.lineTo(w, sy);
    }
    ctx.stroke();

    /* work area */
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = "#b9c2ce";
    ctx.strokeRect(v.ox, v.oy - 180 * v.scale, 300 * v.scale, 180 * v.scale);
    ctx.restore();

    /* axes */
    ctx.strokeStyle = "#aab4c2";
    ctx.beginPath();
    const o = worldToScreen({ x: 0, y: 0 });
    ctx.moveTo(o.x, 0); ctx.lineTo(o.x, h);
    ctx.moveTo(0, o.y); ctx.lineTo(w, o.y);
    ctx.stroke();

    /* world transform */
    ctx.save();
    ctx.setTransform(dpr * v.scale, 0, 0, -dpr * v.scale, dpr * v.ox, dpr * v.oy);
    const px = 1 / v.scale;

    /* material preview */
    if (state.materialImg) {
      const mi = state.materialImg;
      ctx.save();
      ctx.globalAlpha = 0.94;
      ctx.translate(mi.x, mi.y + mi.h);
      ctx.scale(1, -1);
      ctx.drawImage(mi.canvas, 0, 0, mi.w, mi.h);
      ctx.restore();
    }

    /* shapes */
    for (const s of state.shapes) {
      const sel = state.selection.indexOf(s.id) >= 0;
      ctx.beginPath();
      for (const c of s.contours) {
        ctx.moveTo(c[0].x, c[0].y);
        for (let i = 1; i < c.length; i++) ctx.lineTo(c[i].x, c[i].y);
        ctx.closePath();
      }
      ctx.fillStyle = sel ? "rgba(37,99,235,0.10)" : "rgba(37,99,235,0.05)";
      ctx.fill("evenodd");
      ctx.lineWidth = (sel ? 1.9 : 1.35) * px;
      ctx.strokeStyle = sel ? "#1d4ed8" : "#7c93b3";
      ctx.stroke();
    }

    /* selection box for a group or multi-selection */
    if (state.selection.length > 1) {
      const chosen = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
      const bb = G.bbox([].concat.apply([], chosen.map(s => s.contours)));
      if (bb) {
        ctx.save();
        ctx.setLineDash([4 * px, 3 * px]);
        ctx.strokeStyle = "#1d4ed8";
        ctx.lineWidth = 1.1 * px;
        ctx.strokeRect(bb.minX - 2, bb.minY - 2, bb.maxX - bb.minX + 4, bb.maxY - bb.minY + 4);
        ctx.restore();
      }
    }

    /* point handles while editing */
    if (state.tool === "edit") {
      const s = editShapeNow();
      if (s) {
        for (const c of s.contours) {
          for (const p of c) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3 * px, 0, Math.PI * 2);
            ctx.fillStyle = "#fff";
            ctx.fill();
            ctx.lineWidth = 1.2 * px;
            ctx.strokeStyle = "#1d4ed8";
            ctx.stroke();
          }
        }
      }
    }

    /* toolpaths */
    if (state.cache) {
      ctx.lineJoin = "round";
      ctx.lineCap = "round";

      if (!state.sim.active) {
        ctx.setLineDash([3 * px, 3 * px]);
        ctx.strokeStyle = "rgba(148,163,184,0.55)";
        ctx.lineWidth = 0.8 * px;
        ctx.stroke(state.cache.rapid);
        ctx.setLineDash([]);
      }

      const dim = state.sim.active ? 0.18 : 1;
      ctx.strokeStyle = "rgba(214,69,69," + (0.55 * dim) + ")";
      ctx.lineWidth = 1.25 * px;
      ctx.stroke(state.cache.cut);

      ctx.strokeStyle = "rgba(180,83,9," + (0.8 * dim) + ")";
      ctx.lineWidth = 1.1 * px;
      ctx.stroke(state.cache.plunge);
    }

    /* simulation trail */
    if (state.sim.active) {
      const sim = state.sim;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < sim.data.length; i++) {
        const m = sim.data[i].m;
        if (m.kind === "rapid") { started = false; continue; }
        if (sim.data[i].t1 > sim.time) break;
        if (!started) { ctx.moveTo(m.from.x, m.from.y); started = true; }
        ctx.lineTo(m.to.x, m.to.y);
      }
      const pos = simPos(sim.time);
      if (pos && started) ctx.lineTo(pos.x, pos.y);
      ctx.strokeStyle = "rgba(37,99,235,0.72)";
      ctx.lineWidth = 1.15 * px;
      ctx.stroke();

      if (pos) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 2.6 * px, 0, Math.PI * 2);
        ctx.fillStyle = "#ef4444";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 6 * px, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(239,68,68,0.45)";
        ctx.lineWidth = 1 * px;
        ctx.stroke();
      }
    }

    /* draft shapes */
    const d = state.drag;
    if (d && (d.mode === "rect" || d.mode === "circle")) {
      ctx.setLineDash([4 * px, 3 * px]);
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.4 * px;
      if (d.mode === "rect") {
        const x = Math.min(d.a.x, d.b.x), y = Math.min(d.a.y, d.b.y);
        ctx.strokeRect(x, y, Math.abs(d.b.x - d.a.x), Math.abs(d.b.y - d.a.y));
      } else {
        ctx.beginPath();
        ctx.arc(d.a.x, d.a.y, Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    /* polygon in progress */
    if (state.poly && state.poly.pts.length) {
      const pts = state.poly.pts;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.4 * px;
      ctx.stroke();
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.4 * px, 0, Math.PI * 2);
        ctx.fillStyle = "#2563eb";
        ctx.fill();
      }
      const m = state.mouse;
      ctx.beginPath();
      ctx.setLineDash([3 * px, 3 * px]);
      ctx.moveTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.lineTo(m.x, m.y);
      ctx.strokeStyle = "#93b4f5";
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* simulation                                                          */
  /* ------------------------------------------------------------------ */

  function simPos(t) {
    const d = state.sim.data;
    if (!d.length) return null;
    if (t >= state.sim.total) {
      const last = d[d.length - 1].m;
      return last.to;
    }
    let lo = 0, hi = d.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (d[mid].t1 < t) lo = mid + 1; else hi = mid;
    }
    const seg = d[lo];
    const span = Math.max(1e-6, seg.t1 - seg.t0);
    const k = Math.max(0, Math.min(1, (t - seg.t0) / span));
    return {
      x: seg.m.from.x + (seg.m.to.x - seg.m.from.x) * k,
      y: seg.m.from.y + (seg.m.to.y - seg.m.from.y) * k,
      z: seg.m.from.z + (seg.m.to.z - seg.m.from.z) * k
    };
  }

  function startSim() {
    if (!state.plan || !state.plan.moves.length) { toast("Nothing to simulate"); return; }
    let t = 0;
    const data = [];
    for (const m of state.plan.moves) {
      const dist = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y, m.to.z - m.from.z);
      const vertical = Math.abs(m.to.z - m.from.z) > 0.01 && Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) < 1e-6;
      const rate = m.kind === "rapid" ? 3000 : Math.max(1, m.feed || 400);
      const dur = vertical ? Math.abs(m.to.z - m.from.z) / Math.max(1, m.feed || 150) + 0.1 : dist / rate;
      data.push({ m, t0: t, t1: t + dur });
      t += dur;
    }
    state.sim.active = true;
    state.sim.data = data;
    state.sim.total = t;
    state.sim.time = 0;
    state.sim.playing = true;
    state.sim.last = performance.now();
    $("#btn-sim").textContent = "Stop";
    requestAnimationFrame(simTick);
  }

  function stopSim() {
    state.sim.active = false;
    state.sim.playing = false;
    $("#btn-sim").textContent = "Simulate";
    draw();
  }

  function simTick(now) {
    if (!state.sim.playing) return;
    const dt = Math.min(0.1, (now - state.sim.last) / 1000);
    state.sim.last = now;
    state.sim.time += dt * state.sim.speed;
    if (state.sim.time >= state.sim.total) {
      state.sim.time = state.sim.total;
      state.sim.playing = false;
      $("#btn-sim").textContent = "Simulate";
      setTimeout(() => { if (!state.sim.playing) { state.sim.active = false; draw(); } }, 900);
    }
    draw();
    if (state.sim.playing) requestAnimationFrame(simTick);
  }

  /* ------------------------------------------------------------------ */
  /* panels                                                              */
  /* ------------------------------------------------------------------ */

  function selectionBounds() {
    const shapes = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
    if (!shapes.length) return null;
    return G.bbox([].concat.apply([], shapes.map(s => s.contours)));
  }

  function updateSelectionPanel() {
    const bb = selectionBounds();
    const has = !!bb;
    ["#sel-w", "#sel-h", "#sel-apply", "#sel-centre"].forEach(sel => {
      const el = $(sel);
      if (el) el.disabled = !has;
    });
    const count = $("#sel-count");
    if (count) count.textContent = state.selection.length || "";
    if (!bb) {
      ["#sel-x", "#sel-y", "#sel-w", "#sel-h"].forEach(sel => { const el = $(sel); if (el) el.value = ""; });
      const hint = $("#sel-hint");
      if (hint) hint.textContent = "Select a vector to see and change its size.";
      return;
    }
    $("#sel-x").value = nf(bb.minX, 1);
    $("#sel-y").value = nf(bb.minY, 1);
    $("#sel-w").value = nf(bb.maxX - bb.minX, 2);
    $("#sel-h").value = nf(bb.maxY - bb.minY, 2);
    const hint = $("#sel-hint");
    if (hint) {
      hint.textContent = state.selection.length > 1
        ? "Several vectors selected — drag or nudge them together."
        : "Drag to move; type W/H and press Enter to resize. Arrow keys nudge.";
    }
  }

  function applySelectionSize() {
    const bb = selectionBounds();
    if (!bb) return;
    const curW = bb.maxX - bb.minX, curH = bb.maxY - bb.minY;
    if (curW < 1e-6 || curH < 1e-6) return;

    const wantW = Math.max(0.5, parseFloat($("#sel-w").value) || curW);
    const wantH = Math.max(0.5, parseFloat($("#sel-h").value) || curH);
    const lock = $("#sel-lock").checked;

    let sx, sy;
    if (lock) {
      const wChanged = Math.abs(wantW - curW) > 1e-6;
      const k = wChanged ? wantW / curW : wantH / curH;
      sx = sy = k;
    } else {
      sx = wantW / curW;
      sy = wantH / curH;
    }
    if (!isFinite(sx) || !isFinite(sy) || sx <= 0 || sy <= 0) return;

    const shapes = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
    pushHistory();
    for (const s of shapes) {
      s.contours = s.contours.map(c => c.map(p => ({
        x: bb.minX + (p.x - bb.minX) * sx,
        y: bb.minY + (p.y - bb.minY) * sy
      })));
    }
    compile();
    renderVectors();
    draw();
    pushHistory();
    toast("Size " + nf(curW * sx, 1) + " × " + nf(curH * sy, 1) + " mm");
  }

  function nudgeStep() {
    return Math.max(0.1, parseFloat($("#sel-step") && $("#sel-step").value) || 1);
  }

  function nudgeSelection(dx, dy) {
    const shapes = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
    if (!shapes.length) return;
    for (const s of shapes) s.contours = G.translatePaths(s.contours, dx, dy);
    compile();
    renderVectors();
    draw();
  }

  function zoomToBounds(bb) {
    if (!bb) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, pad = 60;
    const bw = Math.max(1, bb.maxX - bb.minX), bh = Math.max(1, bb.maxY - bb.minY);
    const scale = Math.max(0.25, Math.min((w - pad * 2) / bw, (h - pad * 2) / bh, 30));
    state.view.scale = scale;
    state.view.ox = (w - bw * scale) / 2 - bb.minX * scale;
    state.view.oy = (h - bh * scale) / 2 + (bb.minY + bh) * scale;
    state.viewTouched = true;
    draw();
  }

  function zoomToShape(id) {
    const s = state.shapes.find(x => x.id === id);
    if (s) zoomToBounds(G.bbox(s.contours));
  }

  function renderVectors() {
    const list = $("#vector-list");
    list.innerHTML = "";
    $("#vector-count").textContent = state.shapes.length || "";

    const term = ($("#vec-search") && $("#vec-search").value || "").trim().toLowerCase();
    for (const s of state.shapes) {
      if (term && s.name.toLowerCase().indexOf(term) < 0) continue;
      const li = document.createElement("li");
      li.className = "vec" + (state.selection.indexOf(s.id) >= 0 ? " selected" : "");
      li.dataset.id = s.id;
      const group = s.groupId != null ? '<span class="gchip">G' + s.groupId + "</span>" : "";
      const bb = G.bbox(s.contours);
      const dims = bb ? Math.round(bb.maxX - bb.minX) + "×" + Math.round(bb.maxY - bb.minY) : "";
      li.innerHTML =
        '<span class="name">' + esc(s.name) + "</span>" + group +
        '<span class="meta">' + dims + " · " + s.contours.length + "c</span>" +
        '<button class="del" data-del="' + s.id + '" title="Delete">✕</button>';
      list.appendChild(li);
    }
    $("#empty").style.display = state.shapes.length ? "none" : "";

    const grouped = state.shapes.some(s => state.selection.indexOf(s.id) >= 0 && s.groupId != null);
    const many = state.selection.length >= 2;
    const alignH = $("#align-h"), alignV = $("#align-v"), alignB = $("#align-both");
    const gb = $("#group-btn"), ug = $("#ungroup-btn");
    if (alignH) {
      alignH.disabled = alignV.disabled = alignB.disabled = !state.shapes.length;
      gb.disabled = !many;
      ug.disabled = !grouped;
    }
    updateSelectionPanel();
  }

  function field(label, key, type, value, step, extra) {
    return '<label>' + label + '<input data-field="' + key + '" type="' + type + '"' +
      (step ? ' step="' + step + '"' : "") + ' value="' + value + '"' + (extra || "") + "></label>";
  }

  function selectField(label, key, options, value) {
    return '<label>' + label + '<select data-field="' + key + '">' +
      options.map(o => '<option value="' + o[0] + '"' + (o[0] === value ? " selected" : "") + ">" + o[1] + "</option>").join("") +
      "</select></label>";
  }

  function opSub(op) {
    if (op.error) return op.error;
    const p = op.params;
    if (op.type === "drill") {
      return nf(p.toolDia, 2) + " mm drill · " + nf(p.depth, 1) + " mm deep · peck " + nf(p.peck, 1) + " mm";
    }
    const passes = G.depthLevels(p.depth, p.stepdown).length;
    return nf(p.toolDia, 2) + " mm " + p.toolType + " · " + nf(p.depth, 1) + " mm deep · " +
      passes + " pass" + (passes === 1 ? "" : "es");
  }

  function renderOps() {
    const box = $("#op-list");
    box.innerHTML = "";
    if (!state.ops.length) {
      box.innerHTML = '<p class="hint">No operations. Select a vector, then add a profile or area clearance.</p>';
      return;
    }

    for (const op of state.ops) {
      const p = op.params;
      const isP = op.type === "profile";
      const isD = op.type === "drill";
      const card = document.createElement("div");
      card.className = "op-card " + op.type + (state.selectedOp === op.id ? " selected" : "");
      card.dataset.id = op.id;

      const fields = [];

      if (isD) {
        fields.push(field("Drill ⌀ (mm)", "toolDia", "number", p.toolDia, "0.1", ' min="0.2"'));
        fields.push(field("Depth (mm)", "depth", "number", p.depth, "0.5", ' min="0.1"'));
        fields.push(field("Peck (mm)", "peck", "number", p.peck, "0.5", ' min="0.2"'));
        fields.push(field("Feed (mm/min)", "feed", "number", p.feed, "25", ' min="1"'));
        fields.push(field("Plunge (mm/min)", "plunge", "number", p.plunge, "25", ' min="1"'));
        fields.push(field("Spindle", "rpm", "number", p.rpm, "500", ' min="0"'));
      } else {
        fields.push(field("Tool ⌀ (mm)", "toolDia", "number", p.toolDia, "0.05", ' min="0.2"'));
        fields.push(selectField("Type", "toolType", [["flat", "Flat"], ["ball", "Ball"]], p.toolType));
        fields.push(field("Depth (mm)", "depth", "number", p.depth, "0.5", ' min="0.1"'));
        fields.push(field("Stepdown (mm)", "stepdown", "number", p.stepdown, "0.1", ' min="0.05"'));
        fields.push(field("Feed (mm/min)", "feed", "number", p.feed, "50", ' min="1"'));
        fields.push(field("Plunge (mm/min)", "plunge", "number", p.plunge, "25", ' min="1"'));
        fields.push(field("Spindle", "rpm", "number", p.rpm, "500", ' min="0"'));
        fields.push(isP
          ? selectField("Side", "side", [["outside", "Outside"], ["inside", "Inside"], ["on", "On line"]], p.side)
          : selectField("Strategy", "strategy", [["offset", "Offset (contour)"], ["raster", "Raster"]], p.strategy));
        fields.push(isP
          ? selectField("Dir", "reverse", [["0", "Standard"], ["1", "Reversed"]], p.reverse ? "1" : "0")
          : field("Stepover %", "stepover", "number", p.stepover, "5", ' min="1" max="90"'));
        fields.push(selectField("Ramp", "ramp", [["1", "On"], ["0", "Off"]], p.ramp === false ? "0" : "1"));

        if (isP) {
          fields.push(selectField("Tabs", "tabs", [["0", "Off"], ["1", "On"]], p.tabs ? "1" : "0"));
          if (p.tabs) {
            fields.push(field("Tab count", "tabCount", "number", p.tabCount, "1", ' min="1" max="12"'));
            fields.push(field("Tab width (mm)", "tabWidth", "number", p.tabWidth, "0.5", ' min="0.5"'));
            fields.push(field("Tab height (mm)", "tabHeight", "number", p.tabHeight, "0.5", ' min="0.2"'));
          }
          fields.push(selectField("Dogbone", "dogbone", [["0", "Off"], ["1", "On"]], p.dogbone ? "1" : "0"));
        } else {
          fields.push(field("Raster angle (°)", "angle", "number", p.angle, "15"));
          fields.push(selectField("Finish", "finish", [["1", "On"], ["0", "Off"]], p.finish ? "1" : "0"));
        }
      }

      card.innerHTML =
        '<div class="op-head">' +
          '<span class="badge">' + (isD ? "Drill" : isP ? "Profile" : "Area clearance") + "</span>" +
          '<input class="op-name" data-field="name" value="' + esc(op.name) + '">' +
          '<button class="icon del" data-action="del" title="Delete">✕</button>' +
        "</div>" +
        '<div class="op-sub ' + (op.error ? "error" : "") + '">' + esc(opSub(op)) + "</div>" +
        '<div class="fields">' + fields.join("") + "</div>";

      box.appendChild(card);
    }
  }

  function updateStatus() {
    const el = $("#stat-main"), w = $("#stat-warn");
    if (!state.plan || !state.plan.moves.length) {
      el.textContent = "No toolpaths";
      w.textContent = "";
      w.className = "warn";
      return;
    }
    const s = state.plan.stats;
    el.textContent = Math.round(s.cutLength).toLocaleString() + " mm cut · " + fmtTime(s.seconds) +
      " · " + state.plan.moves.length + " moves";
    const warn = state.plan.warnings;
    if (warn.length) {
      w.textContent = "⚠ " + warn[0].replace(/^clamped:[^|]*\|/, "");
      w.title = warn.join("\n");
      w.className = "warn" + (warn.some(x => /exceeds|below/.test(x)) ? " bad" : "");
    } else {
      w.textContent = "";
      w.className = "warn";
    }
  }

  /* ------------------------------------------------------------------ */
  /* DXF / SVG import                                                    */
  /* ------------------------------------------------------------------ */

  const TOL = 0.05;

  /* Ramer-Douglas-Peucker: drops redundant points from imported vectors */
  function simplify(pts, tol) {
    if (pts.length < 4) return pts;
    const sq = tol * tol;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const seg = stack.pop();
      const a = seg[0], b = seg[1];
      const p0 = pts[a], p1 = pts[b];
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      const len2 = dx * dx + dy * dy || 1e-12;
      let maxD = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const p = pts[i];
        const t = ((p.x - p0.x) * dx + (p.y - p0.y) * dy) / len2;
        const d = (p.x - (p0.x + t * dx)) ** 2 + (p.y - (p0.y + t * dy)) ** 2;
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > sq && idx > 0) {
        keep[idx] = 1;
        stack.push([a, idx], [idx, b]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function chainSegments(segs) {
    const used = new Array(segs.length).fill(false);
    const out = [];
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      let chain = segs[i].slice();
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < segs.length; j++) {
          if (used[j]) continue;
          const s = segs[j];
          const a = chain[chain.length - 1];
          if (Math.hypot(a.x - s[0].x, a.y - s[0].y) < TOL) {
            chain = chain.concat(s.slice(1)); used[j] = true; grew = true; break;
          }
          if (Math.hypot(a.x - s[s.length - 1].x, a.y - s[s.length - 1].y) < TOL) {
            chain = chain.concat(s.slice(0, -1).reverse()); used[j] = true; grew = true; break;
          }
        }
      }
      if (chain.length > 3 && Math.hypot(chain[0].x - chain[chain.length - 1].x, chain[0].y - chain[chain.length - 1].y) < TOL) {
        chain.pop();
      }
      if (chain.length >= 3) out.push(chain);
    }
    return out;
  }

  function arcPoints(cx, cy, r, a0, a1, scale) {
    const tol = 0.02 / Math.max(1e-6, scale);
    const step = Math.max(0.02, 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tol / Math.max(r, tol)))));
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += Math.PI * 2;
    const n = Math.max(6, Math.ceil(sweep / step));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + sweep * i / n;
      pts.push({ x: (cx + r * Math.cos(a)) * scale, y: (cy + r * Math.sin(a)) * scale });
    }
    return pts;
  }

  function parseDXF(text) {
    const raw = text.split(/\r?\n/);
    const pairs = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const code = parseInt(raw[i].trim(), 10);
      if (!isFinite(code)) { i -= 1; continue; }
      pairs.push([code, raw[i + 1]]);
    }

    let units = 4;
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === 9 && String(pairs[i][1]).trim() === "$INSUNITS") {
        for (let j = i + 1; j < Math.min(i + 8, pairs.length); j++) {
          if (pairs[j][0] === 70) { units = parseInt(pairs[j][1], 10); break; }
        }
      }
    }
    const unitScale = units === 1 ? 25.4 : units === 2 ? 304.8 : units === 5 ? 10 : units === 6 ? 1000 : 1;

    const ents = [];
    let cur = null;
    for (const [code, val] of pairs) {
      if (code === 0) {
        if (cur) ents.push(cur);
        cur = { type: String(val).trim().toUpperCase(), codes: [] };
      } else if (cur) {
        const n = parseFloat(val);
        if (isFinite(n)) cur.codes.push([code, n]);
      }
    }
    if (cur) ents.push(cur);

    const get = (e, c) => e.codes.filter(x => x[0] === c).map(x => x[1]);
    const segs = [];
    const closed = [];
    const skipped = [];

    for (let i = 0; i < ents.length; i++) {
      const e = ents[i];
      if (e.type === "LINE") {
        const x1 = get(e, 10)[0], y1 = get(e, 20)[0], x2 = get(e, 11)[0], y2 = get(e, 21)[0];
        if ([x1, y1, x2, y2].every(isFinite)) {
          segs.push([{ x: x1 * unitScale, y: y1 * unitScale }, { x: x2 * unitScale, y: y2 * unitScale }]);
        }
      } else if (e.type === "CIRCLE") {
        const cx = get(e, 10)[0], cy = get(e, 20)[0], r = get(e, 40)[0];
        if ([cx, cy, r].every(isFinite) && r > 0) {
          const pts = arcPoints(cx, cy, r, 0, Math.PI * 2, unitScale);
          pts.pop();
          closed.push(pts);
        }
      } else if (e.type === "ARC") {
        const cx = get(e, 10)[0], cy = get(e, 20)[0], r = get(e, 40)[0];
        const a0 = (get(e, 50)[0] || 0) * Math.PI / 180;
        const a1 = (get(e, 51)[0] || 0) * Math.PI / 180;
        if ([cx, cy, r].every(isFinite) && r > 0) segs.push(arcPoints(cx, cy, r, a0, a1, unitScale));
      } else if (e.type === "LWPOLYLINE") {
        const xs = get(e, 10), ys = get(e, 20);
        const flag = get(e, 70)[0] || 0;
        const pts = xs.map((x, k) => ({ x: x * unitScale, y: ys[k] * unitScale })).filter(p => isFinite(p.x) && isFinite(p.y));
        if (pts.length >= 3) {
          if (flag & 1) closed.push(pts); else segs.push(pts);
        }
      } else if (e.type === "POLYLINE") {
        const flag = get(e, 70)[0] || 0;
        const pts = [];
        let j = i + 1;
        for (; j < ents.length; j++) {
          if (ents[j].type === "VERTEX") {
            const x = get(ents[j], 10)[0], y = get(ents[j], 20)[0];
            if (isFinite(x) && isFinite(y)) pts.push({ x: x * unitScale, y: y * unitScale });
          } else break;
        }
        if (pts.length >= 3) {
          if (flag & 1) closed.push(pts); else segs.push(pts);
        }
        i = Math.max(i, j - 1);
      } else if (e.type === "SPLINE" || e.type === "ELLIPSE") {
        skipped.push(e.type);
      }
    }

    const contours = closed.concat(chainSegments(segs))
      .map(c => simplify(c, 0.02))
      .filter(c => c.length >= 3);
    return { contours, skipped };
  }

  function parseSVG(text) {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    if (doc.querySelector("parsererror") || !doc.documentElement) throw new Error("Could not read SVG");

    const host = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    host.setAttribute("width", "1000");
    host.setAttribute("height", "1000");
    host.style.cssText = "position:fixed;left:-4000px;top:0;width:1000px;height:1000px";
    document.body.appendChild(host);

    const src = document.importNode(doc.documentElement, true);
    src.setAttribute("width", "1000");
    src.setAttribute("height", "1000");
    host.appendChild(src);

    const out = [];
    const els = Array.prototype.slice.call(src.querySelectorAll("path,rect,circle,ellipse,polygon,polyline,line"));
    for (const el of els) {
      let len;
      try { len = el.getTotalLength(); } catch (e) { continue; }
      if (!len || !isFinite(len)) continue;

      const tag = el.tagName.toLowerCase();
      const d = (el.getAttribute("d") || "").trim();
      const closed = ["rect", "circle", "ellipse", "polygon"].indexOf(tag) >= 0 || /z\s*$/i.test(d);
      const n = Math.max(8, Math.min(3000, Math.ceil(len / 0.6)));
      const m = el.getCTM();
      const pts = [];
      const count = closed ? n : n + 1;
      for (let i = 0; i < count; i++) {
        const p = el.getPointAtLength(len * i / n);
        const q = m ? { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f } : p;
        pts.push({ x: q.x, y: -q.y });
      }
      if (pts.length >= 3) out.push(simplify(pts, 0.02));
    }

    host.remove();

    /* move into positive space */
    const bb = G.bbox(out);
    if (!bb) return { contours: [] };
    const dx = 10 - bb.minX, dy = 10 - bb.minY;
    return {
      contours: out.map(c => c.map(p => ({ x: p.x + dx, y: p.y + dy })))
    };
  }

  function importFile(file, quiet) {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const text = String(reader.result);
          const isDXF = /\.dxf$/i.test(file.name);
          const res = isDXF ? parseDXF(text) : parseSVG(text);
          if (!res.contours.length) {
            if (!quiet) toast("No closed vectors found in " + file.name);
            resolve(0);
            return;
          }
          const shape = addShape(file.name.replace(/\.[^.]+$/, ""), res.contours);
          if (shape && !quiet) {
            fit();
            const bb = G.bbox(shape.contours);
            toast("Imported " + res.contours.length + " ve" + (res.contours.length === 1 ? "ctor" : "ctors") +
              " · " + nf(bb.maxX - bb.minX, 1) + " × " + nf(bb.maxY - bb.minY, 1) + " mm" +
              (res.skipped && res.skipped.length ? " · skipped " + res.skipped.join(", ") : ""));
          }
          resolve(1);
        } catch (err) {
          if (!quiet) toast("Import failed: " + err.message, 4000);
          resolve(0);
        }
      };
      reader.onerror = () => resolve(0);
      reader.readAsText(file);
    });
  }

  /* ------------------------------------------------------------------ */
  /* text to vector                                                      */
  /* ------------------------------------------------------------------ */

  const Tx = window.CAM.Text;
  const fonts = { families: new Map(), uploaded: [], loaded: null };
  let previewToken = 0;

  /* the fonts that ship with Windows 10/11 — offered up front, no scan needed */
  const COMMON_FONTS = [
    "Arial", "Calibri", "Cambria", "Candara", "Comic Sans MS", "Consolas",
    "Constantia", "Corbel", "Courier New", "Georgia", "Impact", "Lucida Console",
    "Palatino Linotype", "Segoe Print", "Segoe Script", "Segoe UI", "Tahoma",
    "Times New Roman", "Trebuchet MS", "Verdana"
  ];

  const BUNDLED_FONTS = [
    "Inter", "Roboto", "Open Sans", "Lato", "Montserrat",
    "Oswald", "Merriweather", "Playfair Display", "Bebas Neue", "Lobster"
  ];
  function isBundled(fam) { return BUNDLED_FONTS.indexOf(fam) >= 0; }

  function fillCommonFonts() {
    const sel = $("#text-font");
    sel.innerHTML = "";

    const bundled = document.createElement("optgroup");
    bundled.label = "Bundled fonts (work offline)";
    for (const name of BUNDLED_FONTS) {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name;
      bundled.appendChild(o);
    }
    sel.appendChild(bundled);

    const common = document.createElement("optgroup");
    common.label = "Common fonts (this PC)";
    for (const name of COMMON_FONTS) {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name;
      common.appendChild(o);
    }
    sel.appendChild(common);

    const more = document.createElement("optgroup");
    more.label = "More";
    const scanOpt = document.createElement("option");
    scanOpt.value = "";
    scanOpt.textContent = "Scan installed fonts…";
    more.appendChild(scanOpt);
    sel.appendChild(more);

    sel.value = BUNDLED_FONTS[0];
    fillStyles();
  }

  function textPlaceholder(msg) {
    const cv = $("#text-preview");
    const ctx = cv.getContext("2d");
    const w = cv.clientWidth || 300, h = cv.clientHeight || 110;
    cv.width = Math.round(w * 2);
    cv.height = Math.round(h * 2);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(msg, w / 2, h / 2);
  }

  async function ensureFamilies() {
    if (fonts.families.size) return true;
    try {
      fonts.families = Tx.groupFamilies(await Tx.queryInstalled());
      return true;
    } catch (e) {
      return false;
    }
  }

  function openTextDialog() {
    $("#text-modal").hidden = false;
    if (!$("#text-font").querySelector("optgroup")) fillCommonFonts();
    setTimeout(() => $("#text-input").focus(), 40);
    if (fonts.families.size) updateTextPreview();
    else textPlaceholder("Pick a font, then Add — Chrome asks once for font access");
  }

  function closeTextDialog() {
    $("#text-modal").hidden = true;
  }

  async function scanFonts() {
    try {
      const list = await Tx.queryInstalled();
      fonts.families = Tx.groupFamilies(list);
      const sel = $("#text-font");
      sel.innerHTML = "";
      const names = Array.from(fonts.families.keys()).sort((a, b) => a.localeCompare(b));

      const common = document.createElement("optgroup");
      common.label = "Common fonts (this PC)";
      for (const name of COMMON_FONTS) {
        if (!fonts.families.has(name)) continue;
        const o = document.createElement("option");
        o.value = name;
        o.textContent = name;
        common.appendChild(o);
      }
      if (common.children.length) sel.appendChild(common);

      const rest = document.createElement("optgroup");
      rest.label = "All installed (" + names.length + ")";
      for (const name of names) {
        if (COMMON_FONTS.indexOf(name) >= 0) continue;
        const o = document.createElement("option");
        o.value = name;
        o.textContent = name;
        rest.appendChild(o);
      }
      sel.appendChild(rest);

      if (names.length) {
        const preferred = names.indexOf("Arial") >= 0 ? "Arial"
          : names.indexOf("Segoe UI") >= 0 ? "Segoe UI" : names[0];
        sel.value = preferred;
        fillStyles();
        $("#text-hint").textContent = names.length + " font families installed";
        updateTextPreview();
      } else {
        $("#text-hint").textContent = "No fonts were returned. Load a .ttf or .otf file instead.";
      }
    } catch (err) {
      const msg = err && err.code === "unsupported"
        ? "This browser cannot read font files — the 20 common fonts still work by tracing the browser's rendering."
        : (err && err.name === "NotAllowedError")
          ? "Font access was blocked. Allow it in the address bar, or load a font file."
          : "Font scan failed: " + (err.message || err);
      $("#text-hint").textContent = msg;
      toast(msg, 4500);
    }
  }

  function fillStyles() {
    const fam = $("#text-font").value;
    const sel = $("#text-style");
    sel.innerHTML = "";
    if (!fam || fam.indexOf("upload:") === 0) {
      const o = document.createElement("option");
      o.textContent = "Regular";
      sel.appendChild(o);
      return;
    }
    const styles = (fonts.families.get(fam) || []).map(f => f.style);
    const unique = Array.from(new Set(styles.length ? styles : ["Regular"]));
    for (const s of unique) {
      const o = document.createElement("option");
      o.value = s;
      o.textContent = s;
      sel.appendChild(o);
    }
    const bold = unique.indexOf("Bold");
    sel.selectedIndex = bold >= 0 ? bold : 0;
  }

  async function loadSelectedFont() {
    const sel = $("#text-font");
    const v = sel.value;
    if (!v) return null;
    if (isBundled(v)) return null;   // bundled fonts render through CSS and are traced
    if (v.indexOf("upload:") === 0) {
      const entry = fonts.uploaded[parseInt(v.slice(7), 10)];
      return entry ? entry.font : null;
    }
    if (!fonts.families.size) {
      const ok = await ensureFamilies();
      if (!ok) throw new Error("Font access was blocked. Allow it in the address bar, or load a font file.");
      fillStyles();
    }
    const styles = fonts.families.get(v) || [];
    const want = $("#text-style").value;
    const data = styles.find(f => f.style === want) || styles[0];
    if (!data) throw new Error("“" + v + "” is not installed on this PC. Scan, or load a font file.");
    return Tx.fontFromData(data, data.postscriptName + "|" + data.style);
  }

  function drawPreviewCSS(text, size) {
    const cv = $("#text-preview");
    const ctx = cv.getContext("2d");
    const w = cv.clientWidth || 300, h = cv.clientHeight || 110;
    cv.width = Math.round(w * 2);
    cv.height = Math.round(h * 2);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const fam = ($("#text-font").value || "Arial").replace(/"/g, "");
    ctx.fillStyle = "#17202b";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 " + Math.min(46, Math.max(16, size * 1.6)) + 'px "' + fam + '", sans-serif';
    ctx.fillText(text || "SIGN", w / 2, h / 2);
  }

  async function buildTextContours() {
    const text = $("#text-input").value;
    const size = Math.max(2, parseFloat($("#text-size").value) || 25);
    const tracking = parseFloat($("#text-spacing").value) || 0;

    let font = null;
    try { font = await loadSelectedFont(); } catch (e) { font = null; }
    if (font) return Tx.textToContours(font, text, size, 0, 0, tracking);

    /* no font access: trace the browser's own rendering */
    return Tx.fromCanvas(text, $("#text-font").value || "Arial", size, tracking);
  }

  async function updateTextPreview() {
    const token = ++previewToken;
    const text = $("#text-input").value;
    const size = parseFloat($("#text-size").value) || 25;

    let font = null;
    try { font = await loadSelectedFont(); } catch (e) { font = null; }
    if (token !== previewToken) return;

    if (font) {
      fonts.loaded = font;
      Tx.renderPreview($("#text-preview"), font, text, size, "#17202b");
      $("#text-add").disabled = !text.trim();
      $("#text-hint").textContent = "Chrome can list your installed fonts. Anywhere else, load a .ttf, .otf or .woff file.";
    } else {
      fonts.loaded = null;
      drawPreviewCSS(text, size);
      $("#text-add").disabled = !text.trim();
      $("#text-hint").textContent = "Letters are traced from the browser's rendering — works offline, and cuts the same.";
    }
  }

  async function addTextShape() {
    const text = $("#text-input").value;
    if (!text.trim()) return;

    let contours;
    try {
      contours = await buildTextContours();
    } catch (err) {
      toast("Could not outline that text: " + (err.message || err));
      return;
    }
    if (!contours.length) { toast("No outlines for that text"); return; }

    const bb = Tx.measure(contours);
    const centre = screenToWorld(canvas.clientWidth / 2, canvas.clientHeight / 2);
    let cx = centre.x, cy = centre.y;
    if (cx < 0 || cx > 300 || cy < 0 || cy > 180) { cx = 150; cy = 90; }
    if (bb.w < 292) cx = Math.max(bb.w / 2 + 2, Math.min(300 - bb.w / 2 - 2, cx));
    else cx = 150;
    if (bb.h < 172) cy = Math.max(bb.h / 2 + 2, Math.min(180 - bb.h / 2 - 2, cy));
    else cy = 90;

    const dx = cx - (bb.minX + bb.maxX) / 2;
    const dy = cy - (bb.minY + bb.maxY) / 2;

    const shape = addShape("Text: " + text.replace(/\s+/g, " ").slice(0, 20), contours.map(c =>
      c.map(p => ({ x: p.x + dx, y: p.y + dy }))
    ));
    if (shape) {
      renderVectors();
      draw();
      closeTextDialog();
      toast("Text added · " + contours.length + " contours");
    }
  }

  /* ------------------------------------------------------------------ */
  /* interaction                                                         */
  /* ------------------------------------------------------------------ */

  function pickShape(world) {
    for (let i = state.shapes.length - 1; i >= 0; i--) {
      for (const c of state.shapes[i].contours) {
        if (G.pointInPoly(world, c)) return state.shapes[i];
      }
    }
    return null;
  }

  function setTool(tool) {
    if (tool !== "edit") state.editShape = null;
    state.tool = tool;
    state.poly = null;
    document.querySelectorAll(".tool").forEach(b => b.classList.toggle("active", b.dataset.tool === tool));
    const hints = {
      select: "Click a vector to select it. Shift-click adds. Drag to pan, wheel to zoom.",
      rect: "Drag to draw a rectangle. Hold Shift for a square.",
      circle: "Drag from the centre to draw a circle.",
      polygon: "Click to add points. Hold Shift to lock an axis. Double-click or Enter to close.",
      polyline: "Click to add points. Hold Shift to lock an axis. Double-click to finish.",
      edit: "Drag a point to move it. Delete removes the point under the cursor."
    };
    $("#tool-hint").textContent = hints[tool] || hints.select;
    canvas.style.cursor = tool === "select" ? "default" : "crosshair";
    draw();
  }

  function finishPoly() {
    const p = state.poly;
    if (!p || p.pts.length < 3) { state.poly = null; draw(); return; }
    const name = (state.tool === "polygon" ? "Polygon " : "Polyline ") + state.shapes.length;
    state.poly = null;
    addShape(name, [p.pts]);
    setTool("select");
    renderVectors();
  }

  canvas.addEventListener("pointerdown", e => {
    if (e.button === 1 || (e.button === 0 && state.tool === "select" && e.altKey)) {
      state.viewTouched = true;
      state.drag = { mode: "pan", x: e.clientX, y: e.clientY, ox: state.view.ox, oy: state.view.oy };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const world = snapPt(screenToWorld(sx, sy));

    if (state.tool === "edit") {
      const v = vertexAt(sx, sy);
      if (v) {
        state.drag = { mode: "vertex", ci: v.ci, pi: v.pi, moved: false };
        canvas.setPointerCapture(e.pointerId);
      }
      return;
    }

    if (state.tool === "select") {
      const hit = pickShape(world);
      if (!hit) {
        if (!e.shiftKey) selectShape(null);
        renderVectors();
        draw();
        return;
      }
      if (e.shiftKey) {
        selectShape(hit, true);
        renderVectors();
        draw();
        return;
      }
      if (state.selection.indexOf(hit.id) < 0) selectShape(hit, false);
      const chosen = state.shapes.filter(s => state.selection.indexOf(s.id) >= 0);
      state.drag = {
        mode: "move",
        start: world,
        moved: false,
        shapes: chosen.map(s => ({
          s,
          pts: s.contours.map(c => c.map(p => ({ x: p.x, y: p.y })))
        }))
      };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
      renderVectors();
      draw();
      return;
    }

    if (state.tool === "rect" || state.tool === "circle") {
      state.drag = { mode: state.tool, a: world, b: world, shift: e.shiftKey };
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    if (state.tool === "polygon" || state.tool === "polyline") {
      if (!state.poly) state.poly = { pts: [] };
      let p = world;
      const last = state.poly.pts[state.poly.pts.length - 1];
      if (e.shiftKey && last) {
        if (Math.abs(p.x - last.x) > Math.abs(p.y - last.y)) p = { x: p.x, y: last.y };
        else p = { x: last.x, y: p.y };
      }
      state.poly.pts.push(p);
      draw();
      return;
    }
  });

  canvas.addEventListener("pointermove", e => {
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const world = screenToWorld(px, py);
    state.mouse = world;
    $("#hud").textContent = "X " + nf(world.x, 2) + "  Y " + nf(world.y, 2) + " mm";

    if (state.drag) {
      if (state.drag.mode === "pan") {
        state.view.ox = state.drag.ox + (e.clientX - state.drag.x);
        state.view.oy = state.drag.oy + (e.clientY - state.drag.y);
      } else if (state.drag.mode === "vertex") {
        const s = editShapeNow();
        if (s && s.contours[state.drag.ci] && s.contours[state.drag.ci][state.drag.pi]) {
          s.contours[state.drag.ci][state.drag.pi] = snapPt(world);
          state.drag.moved = true;
        }
      } else if (state.drag.mode === "move") {
        const dx = world.x - state.drag.start.x;
        const dy = world.y - state.drag.start.y;
        const mx = state.snap ? Math.round(dx) : dx;
        const my = state.snap ? Math.round(dy) : dy;
        for (const item of state.drag.shapes) {
          item.s.contours = item.pts.map(c => c.map(p => ({ x: p.x + mx, y: p.y + my })));
        }
        state.drag.moved = Math.abs(mx) > 1e-6 || Math.abs(my) > 1e-6;
      } else {
        state.drag.b = snapPt(world);
      }
      draw();
    } else if (state.poly) {
      draw();
    } else if (state.tool === "select") {
      canvas.style.cursor = pickShape(world) ? "move" : "default";
    }
  });

  canvas.addEventListener("pointerup", e => {
    const d = state.drag;
    state.drag = null;
    if (!d) { draw(); return; }
    if (d.mode === "pan") { draw(); return; }

    if (d.mode === "vertex") {
      if (d.moved) { compile(); renderVectors(); }
      draw();
      return;
    }

    if (d.mode === "move") {
      canvas.style.cursor = "default";
      if (d.moved) { compile(); renderVectors(); }
      draw();
      return;
    }

    let a = d.a, b = d.b;
    if (d.shift && d.mode === "rect") {
      const side = Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      b = { x: a.x + (b.x >= a.x ? side : -side), y: a.y + (b.y >= a.y ? side : -side) };
    }
    const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);

    if (d.mode === "rect" && w > 0.4 && h > 0.4) {
      const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
      addShape("Rectangle " + state.shapes.length, [[
        { x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }
      ]]);
      renderVectors();
    } else if (d.mode === "circle") {
      const r = Math.hypot(b.x - a.x, b.y - a.y);
      if (r > 0.3) {
        const pts = [];
        const n = Math.max(24, Math.ceil(r * 6));
        for (let i = 0; i < n; i++) {
          const t = i / n * Math.PI * 2;
          pts.push({ x: a.x + r * Math.cos(t), y: a.y + r * Math.sin(t) });
        }
        addShape("Circle " + state.shapes.length, [pts]);
        renderVectors();
      }
    }
    setTool("select");
  });

  canvas.addEventListener("dblclick", () => {
    if (state.poly) finishPoly();
  });

  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const before = screenToWorld(mx, my);
    const factor = Math.exp(-e.deltaY * 0.0012);
    const s = Math.max(0.15, Math.min(40, state.view.scale * factor));
    state.view.scale = s;
    state.view.ox = mx - before.x * s;
    state.view.oy = my + before.y * s;
    state.viewTouched = true;
    draw();
  }, { passive: false });

  /* ------------------------------------------------------------------ */
  /* panels wiring                                                       */
  /* ------------------------------------------------------------------ */

  document.querySelectorAll(".tool").forEach(b => {
    b.addEventListener("click", () => setTool(b.dataset.tool));
  });

  $("#vector-list").addEventListener("click", e => {
    const del = e.target.closest("[data-del]");
    if (del) {
      const shape = state.shapes.find(s => s.id === parseInt(del.dataset.del, 10));
      if (shape) removeShapes(groupMembers(shape).map(s => s.id));
      return;
    }
    const li = e.target.closest(".vec");
    if (li) {
      const shape = state.shapes.find(s => s.id === parseInt(li.dataset.id, 10));
      selectShape(shape, e.shiftKey);
      renderVectors();
      draw();
    }
  });

  $("#vector-list").addEventListener("dblclick", e => {
    const li = e.target.closest(".vec");
    if (!li) return;
    const id = parseInt(li.dataset.id, 10);
    const shape = state.shapes.find(s => s.id === id);
    if (!shape) return;
    selectShape(shape, false);
    renderVectors();
    draw();
    zoomToShape(id);
  });

  $("#vec-search").addEventListener("input", renderVectors);

  ["#sel-w", "#sel-h"].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("change", applySelectionSize);
    el.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); applySelectionSize(); }
    });
  });
  $("#sel-apply").addEventListener("click", applySelectionSize);
  $("#sel-centre").addEventListener("click", () => centreSelection("both"));

  document.querySelectorAll("[data-nudge]").forEach(btn => {
    btn.addEventListener("click", () => {
      const parts = btn.dataset.nudge.split(",").map(Number);
      const st = nudgeStep();
      nudgeSelection(parts[0] * st, parts[1] * st);
    });
  });

  $("#op-list").addEventListener("click", e => {
    const card = e.target.closest(".op-card");
    if (!card) return;
    const id = parseInt(card.dataset.id, 10);
    const op = state.ops.find(o => o.id === id);
    if (!op) return;
    if (e.target.closest("[data-action=del]")) {
      state.ops = state.ops.filter(o => o.id !== id);
      if (state.selectedOp === id) state.selectedOp = null;
      compile(); renderOps(); draw();
      return;
    }
    state.selectedOp = id;
    document.querySelectorAll(".op-card").forEach(c => c.classList.toggle("selected", c === card));
  });

  $("#op-list").addEventListener("input", e => {
    const card = e.target.closest(".op-card");
    if (!card) return;
    const op = state.ops.find(o => o.id === parseInt(card.dataset.id, 10));
    if (!op) return;
    const key = e.target.dataset.field;
    if (!key) return;

    if (key === "name") {
      op.name = e.target.value;
    } else if (key === "reverse" || key === "finish" || key === "tabs" || key === "ramp" || key === "dogbone") {
      op.params[key] = e.target.value === "1";
      compile(); draw();
      return;
    } else if (key === "side" || key === "strategy" || key === "toolType") {
      op.params[key] = e.target.value;
    } else {
      const v = parseFloat(e.target.value);
      if (!isFinite(v)) return;
      op.params[key] = v;
    }
    compile();
    draw();
    const sub = card.querySelector(".op-sub");
    if (sub) { sub.textContent = opSub(op); sub.classList.toggle("error", !!op.error); }
  });

  $("#op-list").addEventListener("change", e => {
    const card = e.target.closest(".op-card");
    if (!card) return;
    const op = state.ops.find(o => o.id === parseInt(card.dataset.id, 10));
    if (!op) return;
    const key = e.target.dataset.field;
    if (key === "reverse" || key === "finish" || key === "ramp" || key === "tabs" || key === "dogbone") {
      op.params[key] = e.target.value === "1";
    } else if (key === "side" || key === "strategy" || key === "toolType") op.params[key] = e.target.value;
    compile(); renderOps(); draw();
  });

  $("#add-profile").addEventListener("click", () => addOperation("profile"));
  $("#add-pocket").addEventListener("click", () => addOperation("pocket"));

  $("#align-h").addEventListener("click", () => centreSelection("h"));
  $("#align-v").addEventListener("click", () => centreSelection("v"));
  $("#align-both").addEventListener("click", () => centreSelection("both"));
  $("#group-btn").addEventListener("click", groupSelection);
  $("#ungroup-btn").addEventListener("click", ungroupSelection);
  $("#border-btn").addEventListener("click", addBorder);

  function bindMachine() {
    const map = { "#m-safe": "safeZ", "#m-clear": "clearanceZ", "#m-feed": "maxFeed", "#m-dwell": "dwell" };
    for (const sel in map) {
      const el = $(sel);
      el.value = state.settings[map[sel]];
      el.addEventListener("input", () => {
        const v = parseFloat(el.value);
        if (isFinite(v)) { state.settings[map[sel]] = v; compile(); draw(); }
      });
    }
    $("#m-home").addEventListener("change", e => {
      state.settings.returnHome = e.target.checked;
      compile(); draw();
    });
    $("#m-start").value = state.settings.startAt;
    $("#m-start").addEventListener("change", e => {
      state.settings.startAt = e.target.value;
      compile(); draw();
    });
  }

  /* toolbar */

  $("#btn-new").addEventListener("click", () => {
    if (state.shapes.length && !confirm("Clear all vectors and operations?")) return;
    state.shapes = []; state.ops = []; state.selection = []; state.selectedOp = null;
    state.poly = null; stopSim();
    compile(); renderVectors(); renderOps(); fit();
  });

  $("#btn-import").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    let ok = 0;
    for (const f of files) ok += await importFile(f, files.length > 1);
    if (files.length > 1) {
      fit();
      toast(ok + " of " + files.length + " files imported");
    }
  });

  $("#btn-export").addEventListener("click", () => {
    if (!state.plan || !state.plan.moves.length) { toast("Nothing to export"); return; }
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") +
      "-" + String(d.getHours()).padStart(2, "0") + String(d.getMinutes()).padStart(2, "0");
    const blob = new Blob([state.plan.text.replace(/\n/g, "\r\n")], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "part-" + stamp + ".nc";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast("G-code exported · " + fmtTime(state.plan.stats.seconds) + " estimated");
  });

  $("#btn-fit").addEventListener("click", fit);
  $("#btn-help").addEventListener("click", () => window.open("kb.html", "_blank"));

  /* project files, history, previews */
  $("#btn-save").addEventListener("click", saveProject);
  $("#btn-open").addEventListener("click", () => $("#project-file").click());
  $("#project-file").addEventListener("change", e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (f) loadProjectFile(f);
  });
  $("#btn-undo").addEventListener("click", undo);
  $("#btn-redo").addEventListener("click", redo);
  $("#btn-material").addEventListener("click", () => {
    state.material = !state.material;
    $("#btn-material").classList.toggle("on", state.material);
    buildMaterial();
    draw();
  });
  $("#snap").addEventListener("change", e => { state.snap = e.target.checked; });

  /* arrange tools */
  $("#add-drill").addEventListener("click", () => addOperation("drill"));
  $("#bool-union").addEventListener("click", () => combineSelection("union"));
  $("#bool-sub").addEventListener("click", () => combineSelection("subtract"));
  $("#bool-intersect").addEventListener("click", () => combineSelection("intersect"));
  $("#points-btn").addEventListener("click", startPointEdit);

  $("#transform-btn").addEventListener("click", () => { $("#xform-modal").hidden = false; });
  $("#xform-close").addEventListener("click", () => { $("#xform-modal").hidden = true; });
  $("#xform-modal").addEventListener("click", e => {
    if (e.target === $("#xform-modal")) $("#xform-modal").hidden = true;
  });
  $("#x-move").addEventListener("click", () =>
    applyMove(parseFloat($("#x-dx").value) || 0, parseFloat($("#x-dy").value) || 0));
  $("#x-scale-btn").addEventListener("click", () => applyScale(parseFloat($("#x-scale").value) || 100));
  $("#x-rotate-btn").addEventListener("click", () => applyRotate(parseFloat($("#x-rotate").value) || 0));
  $("#x-mirror-x").addEventListener("click", () => applyMirror("x"));
  $("#x-mirror-y").addEventListener("click", () => applyMirror("y"));
  $("#x-dup").addEventListener("click", () => duplicateSelection(
    parseFloat($("#x-copies").value) || 1,
    parseFloat($("#x-stepx").value) || 0,
    parseFloat($("#x-stepy").value) || 0));

  /* weld / explode */
  $("#weld-btn").addEventListener("click", weldSelection);
  $("#explode-btn").addEventListener("click", explodeSelection);

  /* tool library */
  $("#tools-btn").addEventListener("click", () => {
    renderTools();
    calcFeeds();
    $("#tools-modal").hidden = false;
  });
  $("#tools-close").addEventListener("click", () => { $("#tools-modal").hidden = true; });
  $("#tools-modal").addEventListener("click", e => {
    if (e.target === $("#tools-modal")) $("#tools-modal").hidden = true;
  });
  $("#tool-add").addEventListener("click", addToolFromForm);
  $("#tools-rows").addEventListener("click", e => {
    const del = e.target.closest("[data-tool-del]");
    if (del) {
      state.tools.splice(parseInt(del.dataset.toolDel, 10), 1);
      saveTools();
      renderTools();
      return;
    }
    const tr = e.target.closest("tr[data-i]");
    if (tr) applyTool(parseInt(tr.dataset.i, 10));
  });
  ["#calc-mat", "#calc-dia", "#calc-flutes", "#calc-rpm"].forEach(s => {
    const el = $(s);
    if (el) el.addEventListener("input", calcFeeds);
  });
  $("#calc-use").addEventListener("click", useCalcFeed);

  /* text dialog */
  $("#tool-text").addEventListener("click", openTextDialog);
  $("#text-close").addEventListener("click", closeTextDialog);
  $("#text-modal").addEventListener("click", e => {
    if (e.target === $("#text-modal")) closeTextDialog();
  });
  $("#text-scan").addEventListener("click", scanFonts);
  $("#text-upload").addEventListener("click", () => $("#text-file").click());
  $("#text-file").addEventListener("change", async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const font = await Tx.fontFromFile(file);
      fonts.uploaded.push({ name: file.name, font });
      const idx = fonts.uploaded.length - 1;
      const sel = $("#text-font");
      const o = document.createElement("option");
      o.value = "upload:" + idx;
      o.textContent = file.name + " (loaded)";
      sel.appendChild(o);
      sel.value = o.value;
      fillStyles();
      $("#text-hint").textContent = "Loaded " + file.name;
      updateTextPreview();
    } catch (err) {
      toast("Unsupported font file. Use .ttf, .otf or .woff (not .woff2).", 4500);
      $("#text-hint").textContent = "Could not read " + file.name + ": " + (err.message || err);
    }
  });
  $("#text-font").addEventListener("change", () => { fillStyles(); updateTextPreview(); });
  $("#text-style").addEventListener("change", updateTextPreview);
  $("#text-input").addEventListener("input", updateTextPreview);
  $("#text-size").addEventListener("input", updateTextPreview);
  $("#text-spacing").addEventListener("input", updateTextPreview);
  $("#text-add").addEventListener("click", addTextShape);

  /* emergency stop */
  $("#estop").addEventListener("click", () => {
    const c = window.CNC && window.CNC.controller && window.CNC.controller.client;
    if (!c || !c.connected) { toast("Not connected — nothing to stop"); return; }
    c.emergencyStop();
    toast("E-STOP · motion stopped. Turn the spindle off at the machine.", 5000);
  });
  $("#btn-sim").addEventListener("click", () => state.sim.active || state.sim.playing ? stopSim() : startSim());

  $("#btn-gcode").addEventListener("click", () => {
    if (!state.plan || !state.plan.moves.length) { toast("Nothing to show yet"); return; }
    $("#gcode-text").textContent = state.plan.text;
    const s = state.plan.stats;
    $("#gcode-meta").textContent = s.lines + " lines · " + Math.round(s.cutLength).toLocaleString() + " mm · " + fmtTime(s.seconds);
    $("#gcode-modal").hidden = false;
  });
  $("#gcode-close").addEventListener("click", () => { $("#gcode-modal").hidden = true; });
  $("#gcode-modal").addEventListener("click", e => {
    if (e.target === $("#gcode-modal")) $("#gcode-modal").hidden = true;
  });
  $("#gcode-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(state.plan.text);
      toast("G-code copied");
    } catch (e) {
      toast("Copy blocked — select the text manually");
    }
  });

  $("#btn-zoom-in").addEventListener("click", () => {
    state.viewTouched = true;
    const s = Math.min(40, state.view.scale * 1.25);
    const w = canvas.clientWidth / 2, h = canvas.clientHeight / 2;
    const before = screenToWorld(w, h);
    state.view.scale = s;
    state.view.ox = w - before.x * s;
    state.view.oy = h + before.y * s;
    draw();
  });
  $("#btn-zoom-out").addEventListener("click", () => {
    state.viewTouched = true;
    const s = Math.max(0.15, state.view.scale / 1.25);
    const w = canvas.clientWidth / 2, h = canvas.clientHeight / 2;
    const before = screenToWorld(w, h);
    state.view.scale = s;
    state.view.ox = w - before.x * s;
    state.view.oy = h + before.y * s;
    draw();
  });

  /* keyboard */

  window.addEventListener("keydown", e => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "select" || tag === "textarea") return;

    if (state.selection.length && state.tool !== "edit" && e.key.indexOf("Arrow") === 0) {
      const st = nudgeStep() * (e.shiftKey ? 10 : 1);
      const dx = e.key === "ArrowLeft" ? -st : e.key === "ArrowRight" ? st : 0;
      const dy = e.key === "ArrowUp" ? st : e.key === "ArrowDown" ? -st : 0;
      if (dx || dy) {
        e.preventDefault();
        nudgeSelection(dx, dy);
        return;
      }
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); redo(); return; }

    if (mod && (e.key === "g" || e.key === "G")) {
      e.preventDefault();
      if (e.shiftKey) ungroupSelection(); else groupSelection();
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      if (state.tool === "edit") {
        const sp = worldToScreen(state.mouse);
        const v = vertexAt(sp.x, sp.y);
        const s = editShapeNow();
        if (v && s && s.contours[v.ci].length > 3) {
          s.contours[v.ci].splice(v.pi, 1);
          compile(); renderVectors(); draw();
          return;
        }
      }
      if (state.selection.length) removeShapes(state.selection.slice());
    } else if (e.key === "Escape") {
      if (!$("#text-modal").hidden) { closeTextDialog(); return; }
      if (!$("#xform-modal").hidden) { $("#xform-modal").hidden = true; return; }
      state.poly = null; state.drag = null; setTool("select"); draw();
    } else if (e.key === "Enter") {
      if (state.poly) finishPoly();
    } else if (e.key === "f" || e.key === "F") {
      fit();
    } else if (e.key === "v" || e.key === "V") setTool("select");
    else if (e.key === "r" || e.key === "R") setTool("rect");
    else if (e.key === "c" || e.key === "C") setTool("circle");
    else if (e.key === "p" || e.key === "P") setTool("polygon");
    else if (e.key === "l" || e.key === "L") setTool("polyline");
    else if (e.key === "t" || e.key === "T") openTextDialog();
    else if (e.key === "e" || e.key === "E") startPointEdit();
  });

  /* ------------------------------------------------------------------ */
  /* boot                                                                */
  /* ------------------------------------------------------------------ */

  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();
  loadTools();
  renderOps();
  renderVectors();
  bindMachine();
  compile();
  fit();
  renderTools();

  /* test hook */
  window.CNC = {
    state,
    addShape,
    addOperation,
    compile,
    fit,
    parseDXF,
    parseSVG,
    setTool,
    selection: () => state.selection.slice(),
    selectShape,
    groupSelection,
    ungroupSelection,
    centreSelection,
    addBorder,
    toast,
    plan: () => state.plan
  };
})();
