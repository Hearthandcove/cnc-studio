/* CNC Studio Lite - 2D geometry and toolpath generation
 * All units are millimetres.
 */
(function (global) {
  "use strict";

  const CL = global.ClipperLib;
  const S = 1000;            // clipper integer scale (microns)
  const ARC_TOL = 0.02;      // mm

  /* ---------- basic polygon maths ---------- */

  function area(p) {
    let a = 0;
    for (let i = 0, n = p.length; i < n; i++) {
      const q = p[(i + 1) % n];
      a += p[i].x * q.y - q.x * p[i].y;
    }
    return a / 2;
  }

  function pointInPoly(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > pt.y) !== (b.y > pt.y)) {
        const x = (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x;
        if (pt.x < x) inside = !inside;
      }
    }
    return inside;
  }

  function pointInRegion(pt, paths) {
    let c = 0;
    for (const p of paths) if (pointInPoly(pt, p)) c ^= 1;
    return c === 1;
  }

  function bbox(paths) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) for (const q of p) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    return isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }

  function clean(paths, minArea) {
    const lim = minArea === undefined ? 1e-6 : minArea;
    return paths
      .map(p => p.slice())
      .filter(p => p.length >= 3 && Math.abs(area(p)) > lim);
  }

  function nestDepth(path, paths) {
    let d = 0;
    const pt = path[0];
    for (const q of paths) {
      if (q === path) continue;
      if (pointInPoly(pt, q)) d++;
    }
    return d;
  }

  /* Outer contours CCW, holes CW, so clipper treats them as one region. */
  function normalizeRegion(paths) {
    const src = clean(paths, 1e-7);
    return src.map(p => {
      const hole = nestDepth(p, src) % 2 === 1;
      const ccw = area(p) > 0;
      if (hole === ccw) p.reverse();
      return p;
    });
  }

  function toClipper(paths) {
    return paths.map(p => p.map(q => ({ X: Math.round(q.x * S), Y: Math.round(q.y * S) })));
  }

  function fromClipper(paths) {
    return paths.map(p => p.map(q => ({ x: q.X / S, y: q.Y / S })));
  }

  function offsetPaths(paths, delta) {
    if (!paths.length) return [];
    const co = new CL.ClipperOffset(10.0, ARC_TOL * S);
    co.AddPaths(toClipper(paths), CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    const sol = new CL.Paths();
    co.Execute(sol, delta * S);
    return clean(fromClipper(sol), 1e-6);
  }

  /* ---------- depth levels ---------- */

  function depthLevels(depth, stepdown) {
    const out = [];
    let d = 0;
    const step = Math.max(0.01, stepdown);
    let guard = 0;
    while (d + step < depth - 1e-9 && guard++ < 2000) {
      d += step;
      out.push(-round3(d));
    }
    out.push(-round3(depth));
    return out;
  }

  function round3(v) { return Math.round(v * 1000) / 1000; }

  /* ---------- profile ----------
   * side: 'outside' keeps the part (tool away from material)
   *       'inside'  keeps the hole/part size, tool on material side
   *       'on'      centre line
   */
  function profileChains(contours, toolDia, side) {
    const r = toolDia / 2;
    const norm = normalizeRegion(contours);
    const chains = [];

    for (const p of norm) {
      if (side === "on" || r <= 1e-6) {
        chains.push({ pts: p.slice(), closed: true });
        continue;
      }
      const hole = nestDepth(p, norm) % 2 === 1;
      const ccw = p.slice();
      if (area(ccw) < 0) ccw.reverse();

      const outward = side === "outside";
      const delta = (outward !== hole) ? r : -r;

      const res = offsetPaths([ccw], delta);
      for (const q of res) chains.push({ pts: q, closed: true });
    }
    return chains;
  }

  /* ---------- pocket ---------- */

  function pocketRegion(contours, toolDia) {
    const r = toolDia / 2;
    return offsetPaths(normalizeRegion(contours), -r);
  }

  function offsetChains(region, stepover, finish) {
    const step = Math.max(0.05, stepover);
    const rings = [];
    let cur = region;
    let guard = 0;

    while (cur && cur.length && guard++ < 2000) {
      rings.push(cur);
      cur = offsetPaths(cur, -step);
    }

    // inner -> outer when a finishing pass is wanted, so the wall is last
    if (finish) rings.reverse();

    const chains = [];
    for (const ring of rings) {
      for (const p of ring) chains.push({ pts: p.slice(), closed: true });
    }
    return chains;
  }

  function rasterChains(region, stepover, angle, finish) {
    const step = Math.max(0.05, stepover);
    const a = (angle || 0) * Math.PI / 180;
    const ca = Math.cos(-a), sa = Math.sin(-a);
    const cb = Math.cos(a), sb = Math.sin(a);

    const rot = p => ({ x: p.x * ca - p.y * sa, y: p.x * sa + p.y * ca });
    const unrot = p => ({ x: p.x * cb - p.y * sb, y: p.x * sb + p.y * cb });

    const rp = region.map(p => p.map(rot));
    const bb = bbox(rp);
    if (!bb) return [];

    const chains = [];
    let flip = false;

    for (let y = bb.minY + step * 0.5; y < bb.maxY; y += step) {
      const xs = [];
      for (const poly of rp) {
        for (let i = 0; i < poly.length; i++) {
          const p0 = poly[i], p1 = poly[(i + 1) % poly.length];
          if ((p0.y <= y && p1.y > y) || (p1.y <= y && p0.y > y)) {
            const t = (y - p0.y) / (p1.y - p0.y);
            xs.push(p0.x + t * (p1.x - p0.x));
          }
        }
      }
      if (xs.length < 2) { flip = !flip; continue; }
      xs.sort((m, n) => m - n);

      for (let i = 0; i + 1 < xs.length; i += 2) {
        let x0 = xs[i], x1 = xs[i + 1];
        if (x1 - x0 < 1e-6) continue;
        if (flip) { const t = x0; x0 = x1; x1 = t; }
        chains.push({
          pts: [unrot({ x: x0, y }), unrot({ x: x1, y })],
          closed: false
        });
      }
      flip = !flip;
    }

    if (finish) {
      for (const p of region) chains.push({ pts: p.slice(), closed: true });
    }
    return chains;
  }

  /* ---------- helpers used by the post ---------- */

  function segLength(a, b) { return Math.hypot(b.x - a.x, b.y - a.y); }

  function chainLength(c) {
    let L = 0;
    const p = c.pts;
    for (let i = 1; i < p.length; i++) L += segLength(p[i - 1], p[i]);
    if (c.closed) L += segLength(p[p.length - 1], p[0]);
    return L;
  }

  function reverseChain(c) {
    return { pts: c.pts.slice().reverse(), closed: c.closed };
  }

  /* true when the straight link a->b stays inside the machined region */
  function linkInside(a, b, region) {
    if (!region || !region.length) return false;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(2, Math.ceil(d / 1.5));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (!pointInRegion(p, region)) return false;
    }
    return true;
  }

  function transformPaths(paths, fn) {
    return paths.map(p => p.map(fn));
  }

  function translatePaths(paths, dx, dy) {
    if (!dx && !dy) return paths;
    return paths.map(p => p.map(q => ({ x: q.x + dx, y: q.y + dy })));
  }

  /* move a set of contours so its bounding box is centred on (cx, cy) */
  function centrePaths(paths, cx, cy) {
    const bb = bbox(paths);
    if (!bb) return paths;
    return translatePaths(paths, cx - (bb.minX + bb.maxX) / 2, cy - (bb.minY + bb.maxY) / 2);
  }

  /* ---------------- circles, drilling, dogbones ---------------- */

  function fitCircle(pts) {
    if (!pts || pts.length < 8) return null;
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p.x; cy += p.y; }
    cx /= pts.length; cy /= pts.length;
    let r = 0;
    for (const p of pts) r += Math.hypot(p.x - cx, p.y - cy);
    r /= pts.length;
    if (r < 0.3) return null;
    let dev = 0;
    for (const p of pts) dev = Math.max(dev, Math.abs(Math.hypot(p.x - cx, p.y - cy) - r));
    if (dev > Math.max(0.06, r * 0.006)) return null;
    return { x: cx, y: cy, r, dev };
  }

  /* centres of circular contours, for drilling */
  function drillPoints(contours) {
    const out = [];
    for (const c of contours || []) {
      const f = fitCircle(c);
      if (!f) continue;
      if (out.some(o => Math.hypot(o.x - f.x, o.y - f.y) < 0.5)) continue;
      out.push({ x: f.x, y: f.y, r: f.r });
    }
    return out;
  }

  /* small relief circles at concave corners of the material */
  function dogboneChains(contours, toolDia) {
    const r = Math.max(0.2, toolDia / 2);
    const out = [];
    const norm = normalizeRegion(contours);
    for (const p of norm) {
      const ccw = area(p) > 0;
      for (let i = 0; i < p.length; i++) {
        const a = p[(i - 1 + p.length) % p.length];
        const b = p[i];
        const c = p[(i + 1) % p.length];
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        const reflex = ccw ? cross < -1e-9 : cross > 1e-9;
        if (!reflex) continue;
        const pts = [];
        const n = Math.max(16, Math.ceil(r * 8));
        for (let k = 0; k < n; k++) {
          const t = k / n * Math.PI * 2;
          pts.push({ x: b.x + r * Math.cos(t), y: b.y + r * Math.sin(t) });
        }
        out.push({ pts, closed: true, dogbone: true });
      }
    }
    return out;
  }

  /* ---------------- booleans / transforms ---------------- */

  function booleanOp(a, b, op) {
    const c = new CL.Clipper();
    c.AddPaths(toClipper(normalizeRegion(a)), CL.PolyType.ptSubject, true);
    c.AddPaths(toClipper(normalizeRegion(b)), CL.PolyType.ptClip, true);
    const sol = new CL.Paths();
    const type = op === "union" ? CL.ClipType.ctUnion
      : op === "subtract" ? CL.ClipType.ctDifference
      : CL.ClipType.ctIntersection;
    c.Execute(type, sol, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftEvenOdd);
    return clean(fromClipper(sol), 1e-6);
  }

  function transformPaths(paths, fn) {
    return paths.map(p => p.map(fn));
  }

  function rotatePaths(paths, cx, cy, deg) {
    const a = deg * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    return transformPaths(paths, p => ({
      x: cx + (p.x - cx) * ca - (p.y - cy) * sa,
      y: cy + (p.x - cx) * sa + (p.y - cy) * ca
    }));
  }

  function scalePaths(paths, cx, cy, sx, sy) {
    return transformPaths(paths, p => ({ x: cx + (p.x - cx) * sx, y: cy + (p.y - cy) * sy }));
  }

  function mirrorPaths(paths, cx, cy, axis) {
    return transformPaths(paths, p => axis === "x"
      ? { x: 2 * cx - p.x, y: p.y }
      : { x: p.x, y: 2 * cy - p.y });
  }

  global.CAM = global.CAM || {};
  global.CAM.Geom = {
    area, pointInPoly, pointInRegion, bbox, clean, normalizeRegion,
    offsetPaths, depthLevels, profileChains, pocketRegion,
    offsetChains, rasterChains, chainLength, segLength, reverseChain,
    linkInside, transformPaths, translatePaths, centrePaths, round3,
    fitCircle, drillPoints, dogboneChains, booleanOp,
    rotatePaths, scalePaths, mirrorPaths
  };
})(window);
