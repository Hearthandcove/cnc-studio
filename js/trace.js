/* CNC Studio Lite - raster image tracing (marching squares) */
(function () {
  "use strict";

  const $ = s => document.querySelector(s);

  let source = null;     // { data, w, h }
  let traced = null;     // loops in pixels
  let mmPerPx = 1;

  /* ------------------------------------------------------------------ */
  /* image loading                                                       */
  /* ------------------------------------------------------------------ */

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 720 / Math.max(img.width, img.height));
        const w = Math.max(8, Math.round(img.width * k));
        const h = Math.max(8, Math.round(img.height * k));
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        URL.revokeObjectURL(url);
        resolve({ data, w, h });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read that image")); };
      img.src = url;
    });
  }

  /* ------------------------------------------------------------------ */
  /* ink map                                                             */
  /* ------------------------------------------------------------------ */

  function buildInk(data, w, h, invert, blur) {
    const n = w * h;
    const ink = new Float32Array(n);
    let transparent = 0;
    for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 250) transparent++;
    const useAlpha = transparent > n * 0.02;

    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
      let v;
      if (useAlpha) v = a / 255;
      else v = 1 - (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      ink[i] = invert ? 1 - v : v;
    }

    const r = Math.max(0, Math.min(3, Math.round(blur || 0)));
    if (!r) return ink;

    /* separable box blur */
    const tmp = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) {
          const xx = x + k;
          if (xx >= 0 && xx < w) { s += ink[y * w + xx]; c++; }
        }
        tmp[y * w + x] = s / c;
      }
    }
    const out = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) {
          const yy = y + k;
          if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; c++; }
        }
        out[y * w + x] = s / c;
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* marching squares                                                    */
  /* ------------------------------------------------------------------ */

  function marchingSquares(ink, w, h, t) {
    const W = w + 2, H = h + 2;
    const g = new Float32Array(W * H);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) g[(y + 1) * W + (x + 1)] = ink[y * w + x];
    }

    const segs = [];
    const edge = (x0, y0, v0, x1, y1, v1) => {
      const d = v1 - v0;
      let k = Math.abs(d) < 1e-9 ? 0.5 : (t - v0) / d;
      k = k < 0 ? 0 : k > 1 ? 1 : k;
      return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
    };

    for (let y = 0; y < H - 1; y++) {
      for (let x = 0; x < W - 1; x++) {
        const v00 = g[y * W + x], v10 = g[y * W + x + 1];
        const v11 = g[(y + 1) * W + x + 1], v01 = g[(y + 1) * W + x];
        const idx = (v00 >= t ? 1 : 0) | (v10 >= t ? 2 : 0) | (v11 >= t ? 4 : 0) | (v01 >= t ? 8 : 0);
        if (idx === 0 || idx === 15) continue;

        const top = () => edge(x, y, v00, x + 1, y, v10);
        const right = () => edge(x + 1, y, v10, x + 1, y + 1, v11);
        const bottom = () => edge(x, y + 1, v01, x + 1, y + 1, v11);
        const left = () => edge(x, y, v00, x, y + 1, v01);
        const add = (a, b) => segs.push([a, b]);

        switch (idx) {
          case 1: add(left(), top()); break;
          case 2: add(top(), right()); break;
          case 3: add(left(), right()); break;
          case 4: add(right(), bottom()); break;
          case 5: add(left(), top()); add(right(), bottom()); break;
          case 6: add(top(), bottom()); break;
          case 7: add(left(), bottom()); break;
          case 8: add(bottom(), left()); break;
          case 9: add(top(), bottom()); break;
          case 10: add(top(), right()); add(bottom(), left()); break;
          case 11: add(right(), bottom()); break;
          case 12: add(right(), left()); break;
          case 13: add(top(), right()); break;
          case 14: add(left(), top()); break;
        }
      }
    }

    /* stitch segments into closed loops */
    const key = p => Math.round(p[0] * 1000) / 1000 + "," + Math.round(p[1] * 1000) / 1000;
    const map = new Map();
    segs.forEach((s, i) => {
      for (const p of s) {
        const k = key(p);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(i);
      }
    });

    const used = new Uint8Array(segs.length);
    const loops = [];

    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const loop = [];
      let cur = i;
      let pt = segs[i][0];
      const start = key(pt);

      for (let guard = 0; guard < segs.length + 4; guard++) {
        used[cur] = 1;
        loop.push(pt);
        const next = key(segs[cur][0]) === key(pt) ? segs[cur][1] : segs[cur][0];
        pt = next;
        if (key(pt) === start) break;
        const cands = map.get(key(pt)) || [];
        let nxt = -1;
        for (const c of cands) if (!used[c]) { nxt = c; break; }
        if (nxt < 0) break;
        cur = nxt;
      }

      if (loop.length >= 6) loops.push(loop.map(p => [p[0] - 1, p[1] - 1]));
    }
    return loops;
  }

  /* ------------------------------------------------------------------ */
  /* simplify + measure                                                  */
  /* ------------------------------------------------------------------ */

  function area(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const q = pts[(i + 1) % n];
      a += pts[i][0] * q[1] - q[0] * pts[i][1];
    }
    return Math.abs(a / 2);
  }

  function rdp(pts, tol) {
    if (pts.length < 4) return pts;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const p0 = pts[a], p1 = pts[b];
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const len2 = dx * dx + dy * dy || 1e-12;
      let best = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const t = ((pts[i][0] - p0[0]) * dx + (pts[i][1] - p0[1]) * dy) / len2;
        const px = p0[0] + t * dx, py = p0[1] + t * dy;
        const d = (pts[i][0] - px) ** 2 + (pts[i][1] - py) ** 2;
        if (d > best) { best = d; idx = i; }
      }
      if (best > tol * tol && idx > 0) {
        keep[idx] = 1;
        stack.push([a, idx], [idx, b]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  /* ------------------------------------------------------------------ */
  /* preview                                                             */
  /* ------------------------------------------------------------------ */

  function drawPreview() {
    const cv = $("#trace-canvas");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const w = cv.width, h = cv.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);

    if (!source) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "13px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Choose an image to trace", w / 2, h / 2);
      return;
    }

    const pad = 14;
    const s = Math.min((w - pad * 2) / source.w, (h - pad * 2) / source.h);
    const ox = (w - source.w * s) / 2;
    const oy = (h - source.h * s) / 2;

    const img = ctx.createImageData(source.w, source.h);
    for (let i = 0; i < source.w * source.h; i++) {
      img.data[i * 4] = source.data[i * 4];
      img.data[i * 4 + 1] = source.data[i * 4 + 1];
      img.data[i * 4 + 2] = source.data[i * 4 + 2];
      img.data[i * 4 + 3] = 255;
    }
    const tmp = document.createElement("canvas");
    tmp.width = source.w; tmp.height = source.h;
    tmp.getContext("2d").putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, ox, oy, source.w * s, source.h * s);

    if (traced) {
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = 1.2;
      for (const loop of traced) {
        ctx.beginPath();
        ctx.moveTo(ox + loop[0][0] * s, oy + loop[0][1] * s);
        for (let i = 1; i < loop.length; i++) ctx.lineTo(ox + loop[i][0] * s, oy + loop[i][1] * s);
        ctx.closePath();
        ctx.stroke();
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* run                                                                 */
  /* ------------------------------------------------------------------ */

  function trace() {
    if (!source) return;
    const t = Math.max(0.01, Math.min(0.99, (parseFloat($("#trace-threshold").value) || 50) / 100));
    const invert = $("#trace-invert").checked;
    const blur = parseFloat($("#trace-blur").value) || 0;
    const simplify = parseFloat($("#trace-simplify").value) || 0.3;
    const minArea = parseFloat($("#trace-minarea").value) || 10;
    const widthMm = Math.max(5, parseFloat($("#trace-width").value) || 100);

    const ink = buildInk(source.data, source.w, source.h, invert, blur);
    let loops = marchingSquares(ink, source.w, source.h, t);

    const simplifyPx = Math.max(0.2, simplify / Math.max(0.01, widthMm / source.w));
    loops = loops
      .map(l => rdp(l, simplifyPx))
      .filter(l => l.length >= 3 && area(l) >= minArea / (widthMm / source.w) ** 2);

    traced = loops;
    mmPerPx = widthMm / source.w;

    const pts = loops.reduce((a, l) => a + l.length, 0);
    $("#trace-status").textContent = loops.length
      ? loops.length + " contour" + (loops.length === 1 ? "" : "s") + " · " + pts + " points · " +
        (source.w * mmPerPx).toFixed(0) + " × " + (source.h * mmPerPx).toFixed(0) + " mm"
      : "Nothing found — try a different threshold or invert.";
    $("#trace-add").disabled = !loops.length;
    drawPreview();
  }

  function addToJob() {
    if (!traced || !traced.length) return;
    const widthMm = Math.max(5, parseFloat($("#trace-width").value) || 100);
    const k = widthMm / source.w;
    const totalW = source.w * k, totalH = source.h * k;
    const ox = 150 - totalW / 2;
    const oy = 90 - totalH / 2;

    const contours = traced.map(loop =>
      loop.map(p => ({ x: ox + p[0] * k, y: oy + (source.h - p[1]) * k }))
    );

    if (window.CNC && window.CNC.addShape) {
      window.CNC.addShape("Traced image", contours);
      $("#trace-modal").hidden = true;
      window.CNC.toast && window.CNC.toast("Traced " + contours.length + " contours");
    }
  }

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */

  function init() {
    const modal = $("#trace-modal");
    if (!modal) return;

    $("#tool-trace").addEventListener("click", () => {
      modal.hidden = false;
      drawPreview();
    });
    $("#trace-close").addEventListener("click", () => { modal.hidden = true; });
    modal.addEventListener("click", e => { if (e.target === modal) modal.hidden = true; });

    $("#trace-file").addEventListener("change", async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        source = await loadImage(file);
        traced = null;
        $("#trace-add").disabled = true;
        $("#trace-status").textContent = source.w + " × " + source.h + " px — press Trace preview";
        drawPreview();
      } catch (err) {
        $("#trace-status").textContent = err.message;
      }
    });

    $("#trace-threshold").addEventListener("input", () => {
      $("#trace-thval").textContent = $("#trace-threshold").value;
    });
    ["#trace-threshold", "#trace-invert", "#trace-blur", "#trace-simplify", "#trace-minarea", "#trace-width"]
      .forEach(s => {
        const el = $(s);
        if (el) el.addEventListener("input", () => { if (traced) trace(); });
      });

    $("#trace-run").addEventListener("click", trace);
    $("#trace-add").addEventListener("click", addToJob);

    window.addEventListener("keydown", e => {
      if (e.key === "Escape" && !modal.hidden) modal.hidden = true;
    });
  }

  function bitmapContours(data, w, h, opts) {
    const o = opts || {};
    const ink = buildInk(data, w, h, !!o.invert, o.blur === undefined ? 1 : o.blur);
    let loops = marchingSquares(ink, w, h, o.threshold === undefined ? 0.5 : o.threshold);
    const simplify = o.simplifyPx === undefined ? 1 : o.simplifyPx;
    const minArea = o.minAreaPx === undefined ? 4 : o.minAreaPx;
    loops = loops
      .map(l => rdp(l, simplify))
      .filter(l => l.length >= 3 && area(l) >= minArea);
    return loops;
  }

  window.CAM = window.CAM || {};
  window.CAM.Trace = {
    trace, addToJob, bitmapContours,
    open: () => { const m = $("#trace-modal"); if (m) { m.hidden = false; drawPreview(); } }
  };
  if (document.readyState !== "loading") init();
  else document.addEventListener("DOMContentLoaded", init);
})();
