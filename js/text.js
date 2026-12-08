/* CNC Studio Lite - text to vector outlines (opentype.js) */
(function (global) {
  "use strict";

  const FONT_TOL = 0.05;     // mm flatness for curve flattening
  const cache = new Map();   // postscriptName / file name -> opentype.Font

  function supported() {
    return typeof global.opentype !== "undefined";
  }

  /* ---------------- installed fonts ---------------- */

  async function queryInstalled() {
    if (!navigator.queryLocalFonts) {
      const err = new Error("Local Font Access is not available in this browser");
      err.code = "unsupported";
      throw err;
    }
    return navigator.queryLocalFonts();
  }

  function groupFamilies(list) {
    const map = new Map();
    for (const f of list) {
      if (!map.has(f.family)) map.set(f.family, []);
      map.get(f.family).push(f);
    }
    return map;
  }

  async function fontFromData(data, key) {
    const id = key || data.postscriptName || data.family;
    if (cache.has(id)) return cache.get(id);
    const buf = await (await data.blob()).arrayBuffer();
    const font = global.opentype.parse(buf);
    cache.set(id, font);
    return font;
  }

  async function fontFromFile(file) {
    const id = "file:" + file.name + ":" + file.size;
    if (cache.has(id)) return cache.get(id);
    const buf = await file.arrayBuffer();
    const font = global.opentype.parse(buf);
    cache.set(id, font);
    return font;
  }

  /* ---------------- flattening ---------------- */

  const distLine = (p, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
  };

  function flattenCubic(p0, p1, p2, p3, out, depth) {
    if (depth > 10 || (distLine(p1, p0, p3) < FONT_TOL && distLine(p2, p0, p3) < FONT_TOL)) {
      out.push(p3);
      return;
    }
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const p01 = mid(p0, p1), p12 = mid(p1, p2), p23 = mid(p2, p3);
    const p012 = mid(p01, p12), p123 = mid(p12, p23);
    const p = mid(p012, p123);
    flattenCubic(p0, p01, p012, p, out, depth + 1);
    flattenCubic(p, p123, p23, p3, out, depth + 1);
  }

  function flattenQuad(p0, p1, p2, out, depth) {
    if (depth > 10 || distLine(p1, p0, p2) < FONT_TOL) {
      out.push(p2);
      return;
    }
    const p01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const p12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const m = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };
    flattenQuad(p0, p01, m, out, depth + 1);
    flattenQuad(m, p12, p2, out, depth + 1);
  }

  /* opentype path -> array of closed contours in millimetres, y up */
  function pathToContours(path, scale) {
    const contours = [];
    let cur = null;
    let last = null;

    const start = (x, y) => {
      cur = [{ x: x * scale, y: -y * scale }];
      contours.push(cur);
      last = { x, y };
    };
    const line = (x, y) => {
      if (!cur) return start(x, y);
      cur.push({ x: x * scale, y: -y * scale });
      last = { x, y };
    };

    for (const c of path.commands) {
      if (c.type === "M") {
        start(c.x, c.y);
      } else if (c.type === "L") {
        line(c.x, c.y);
      } else if (c.type === "C") {
        const pts = [];
        flattenCubic(last, { x: c.x1, y: c.y1 }, { x: c.x2, y: c.y2 }, { x: c.x, y: c.y }, pts, 0);
        for (const p of pts) line(p.x, p.y);
      } else if (c.type === "Q") {
        const pts = [];
        flattenQuad(last, { x: c.x1, y: c.y1 }, { x: c.x, y: c.y }, pts, 0);
        for (const p of pts) line(p.x, p.y);
      } else if (c.type === "Z") {
        if (cur && cur.length > 1) {
          const a = cur[0], b = cur[cur.length - 1];
          if (Math.hypot(a.x - b.x, a.y - b.y) < 0.01) cur.pop();
        }
        cur = null;
      }
    }
    return contours.filter(c => c.length >= 3);
  }

  /* draw outlines into a canvas so the dialog can preview the result */
  function renderPreview(canvas, font, text, sizeMm, color) {
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 90;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const contours = textToContours(font, text, sizeMm, 0, 0);
    if (!contours.length) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of contours) for (const p of c) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
    const s = Math.min((w - 24) / bw, (h - 14) / bh);
    const ox = (w - bw * s) / 2 - minX * s;
    const oy = (h + bh * s) / 2 + minY * s;

    ctx.beginPath();
    for (const c of contours) {
      ctx.moveTo(ox + c[0].x * s, oy - c[0].y * s);
      for (let i = 1; i < c.length; i++) ctx.lineTo(ox + c[i].x * s, oy - c[i].y * s);
      ctx.closePath();
    }
    ctx.fillStyle = color || "#17202b";
    ctx.fill("evenodd");
  }

  /* ---------------- text -> contours ---------------- */

  function textToContours(font, text, sizeMm, offsetX, offsetY, tracking) {
    const tr = tracking || 0;
    const contours = [];
    const base = offsetY || 0;
    let x = offsetX || 0;
    const chars = Array.from(text);

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const glyph = font.charToGlyph(ch);
      if (glyph && glyph.name !== ".notdef" && ch !== " " && ch !== "\n") {
        const path = font.getPath(ch, x, 0, sizeMm);
        for (const c of pathToContours(path, 1)) {
          contours.push(c.map(p => ({ x: p.x, y: p.y + base })));
        }
      }
      x += font.getAdvanceWidth(ch, sizeMm);
      if (i < chars.length - 1) {
        x += tr;
        if (font.getKerningValue) {
          const next = font.charToGlyph(chars[i + 1]);
          x += font.getKerningValue(glyph, next) * sizeMm / (font.unitsPerEm || 1000);
        }
      }
    }
    return contours;
  }

  function measure(contours) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of contours) for (const p of c) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return contours.length ? { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY } : null;
  }

  /* ---------------- canvas fallback (no Local Font Access) ---------------- */

  /* Draw the text with the browser's own renderer, then trace the pixels.
     Works in any browser, at the cost of slightly softer corners. */
  async function fromCanvas(text, family, sizeMm, tracking, weight) {
    const px = 240;
    const pad = 24;
    const w = (weight === 700 || weight === "bold") ? 700 : 400;
    const fontSpec = w + " " + px + 'px "' + String(family).replace(/"/g, "") + '", sans-serif';

    try {
      if (document.fonts && document.fonts.load) await document.fonts.load(fontSpec, text);
    } catch (e) { /* fall back to the generic sans */ }

    const c = document.createElement("canvas");
    let g = c.getContext("2d");
    g.font = fontSpec;
    const tr = (tracking || 0) * (px / sizeMm);
    const supportsSpacing = "letterSpacing" in g;
    if (supportsSpacing) g.letterSpacing = tr + "px";
    const measured = g.measureText(text).width + (supportsSpacing ? 0 : tr * Math.max(0, text.length - 1));

    const W = Math.max(8, Math.ceil(measured) + pad * 2);
    const H = Math.ceil(px * 1.7) + pad * 2;
    c.width = W;
    c.height = H;

    g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#000";
    g.font = fontSpec;
    g.textBaseline = "alphabetic";
    if (supportsSpacing) g.letterSpacing = tr + "px";

    const baseline = pad + px * 1.18;
    if (supportsSpacing) {
      g.fillText(text, pad, baseline);
    } else {
      let x = pad;
      for (const ch of Array.from(text)) {
        g.fillText(ch, x, baseline);
        x += g.measureText(ch).width + tr;
      }
    }

    const data = g.getImageData(0, 0, W, H).data;
    const scale = px / sizeMm; // pixels per mm
    const loops = global.CAM.Trace.bitmapContours(data, W, H, {
      threshold: 0.5,
      blur: 1,
      simplifyPx: Math.max(0.5, 0.12 * scale),
      minAreaPx: Math.max(2, 0.5 * scale * scale)
    });

    const k = sizeMm / px;
    return loops.map(loop => loop.map(p => ({
      x: p[0] * k,
      y: (baseline - p[1]) * k
    })));
  }

  global.CAM = global.CAM || {};
  global.CAM.Text = {
    supported, queryInstalled, groupFamilies, fontFromData, fontFromFile,
    textToContours, measure, renderPreview, fromCanvas
  };
})(window);
