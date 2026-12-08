/* CNC Studio Lite - GRBL post processor for the Genmitsu 3018-MX3 */
(function (global) {
  "use strict";

  const MACHINE = {
    id: "3018-mx3",
    name: "Genmitsu 3018-MX3",
    x: 300, y: 180, z: 45,
    maxFeed: 800,
    rapidFeed: 3000
  };

  function fmt(v) {
    if (Math.abs(v) < 0.0005) v = 0;
    let s = v.toFixed(3);
    if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s === "-0" ? "0" : s;
  }

  function jobCentre(ops) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const op of ops || []) {
      for (const level of op.levels || []) {
        for (const chain of level.chains || []) {
          for (const p of chain.pts) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
          }
        }
      }
    }
    return isFinite(minX) ? { x: (minX + maxX) / 2, y: (minY + maxY) / 2 } : null;
  }

  function signedArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const q = pts[(i + 1) % n];
      a += pts[i].x * q.y - q.x * pts[i].y;
    }
    return a / 2;
  }

  /* true when every point sits on one circle (within tolerance) */
  function circleFit(pts) {
    if (pts.length < 8) return null;
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p.x; cy += p.y; }
    cx /= pts.length; cy /= pts.length;
    let r = 0;
    for (const p of pts) r += Math.hypot(p.x - cx, p.y - cy);
    r /= pts.length;
    if (r < 0.5) return null;
    let dev = 0;
    for (const p of pts) dev = Math.max(dev, Math.abs(Math.hypot(p.x - cx, p.y - cy) - r));
    if (dev > Math.max(0.05, r * 0.004)) return null;
    return { cx, cy, r };
  }

  function plan(project) {
    const st = project.settings;
    const ops = project.ops || [];
    const laser = !!st.laser;
    const arcsOn = st.arcs !== false;

    const lines = [];
    const moves = [];
    const warnings = [];
    const maxFeed = Math.max(1, st.maxFeed || MACHINE.maxFeed);

    let cur = { x: 0, y: 0, z: laser ? 0 : st.safeZ };
    let curFeed = null;
    let spindle = false;
    let curRpm = null;
    let lastTool = null;
    let radius = 1;

    function move(kind, x, y, z, feed) {
      const to = {
        x: x === null || x === undefined ? cur.x : x,
        y: y === null || y === undefined ? cur.y : y,
        z: z === null || z === undefined ? cur.z : z
      };
      if (Math.abs(to.x - cur.x) < 1e-6 &&
          Math.abs(to.y - cur.y) < 1e-6 &&
          Math.abs(to.z - cur.z) < 1e-6) return;

      let line = kind === "rapid" ? "G0" : "G1";
      if (x !== null && x !== undefined) line += " X" + fmt(to.x);
      if (y !== null && y !== undefined) line += " Y" + fmt(to.y);
      if (z !== null && z !== undefined) line += " Z" + fmt(to.z);

      let f = null;
      if (kind !== "rapid" && feed) {
        f = Math.min(feed, maxFeed);
        if (f < feed - 1e-6) {
          const key = "clamped:" + feed;
          if (!warnings.some(w => w.indexOf(key) === 0)) {
            warnings.push(key + "|Feed " + fmt(feed) + " mm/min clamped to " + fmt(f) +
              " (raise GRBL $110/$111 to run faster)");
          }
        }
        if (f !== curFeed) { line += " F" + fmt(f); curFeed = f; }
      }

      lines.push(line);
      moves.push({ kind, from: { x: cur.x, y: cur.y, z: cur.z }, to, feed: f, r: radius });
      cur = to;
    }

    /* polyline that is not emitted to the file but counts for stats/simulation */
    function recordCuts(pts) {
      let prev = { x: cur.x, y: cur.y, z: cur.z };
      for (const p of pts) {
        moves.push({ kind: "cut", from: prev, to: { x: p.x, y: p.y, z: cur.z }, feed: curFeed });
        prev = { x: p.x, y: p.y, z: cur.z };
      }
    }

    /* ---------------- header ---------------- */

    lines.push("; ==============================================");
    lines.push("; CNC Studio Lite");
    lines.push("; Machine: " + MACHINE.name + " (GRBL)" + (laser ? " · laser mode" : ""));
    lines.push("; " + new Date().toISOString().slice(0, 19).replace("T", " "));
    lines.push("; ==============================================");
    lines.push("G21 ; mm");
    lines.push("G90 ; absolute");
    lines.push("G17 ; XY plane");
    lines.push("G94 ; feed per minute");
    if (laser) {
      lines.push("; laser module: M4 dynamic power, no Z movement");
      lines.push("G0 Z0");
      lines.push("M5");
    } else {
      lines.push("G0 Z" + fmt(st.safeZ));
      lines.push("M5");
    }

    /* park at the requested start position before the first cut */
    const startAt = st.startAt || "center";
    if (st.startAt !== "first") {
      let target = null;
      if (startAt === "origin") target = { x: 0, y: 0, label: "work origin" };
      else {
        const c = jobCentre(ops);
        if (c) target = { x: c.x, y: c.y, label: "job centre" };
      }
      if (target) {
        lines.push("; move to " + target.label + " before cutting");
        move("rapid", target.x, target.y, null);
      }
    }

    /* ---------------- chains ---------------- */

    function emitChain(chain, z, tabTop, p) {
      const pts = chain.closed ? chain.pts.concat([chain.pts[0]]) : chain.pts;

      if (!tabTop && arcsOn && chain.closed) {
        const fit = circleFit(chain.pts);
        if (fit) {
          const start = chain.pts[0];
          const dir = signedArea(chain.pts) > 0 ? "G3" : "G2";
          lines.push(dir + " X" + fmt(start.x) + " Y" + fmt(start.y) +
            " I" + fmt(fit.cx - start.x) + " J" + fmt(fit.cy - start.y));
          recordCuts(pts);
          cur = { x: start.x, y: start.y, z: cur.z };
          return;
        }
      }

      if (!tabTop) {
        for (let i = 1; i < pts.length; i++) move("cut", pts[i].x, pts[i].y, null, p.feed);
        return;
      }

      /* --- tabs: lift to the tab top across each span --- */
      const cum = [0];
      for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      }
      const total = cum[cum.length - 1];
      const count = Math.max(1, Math.round(p.tabCount || 4));
      const width = Math.max(0.5, p.tabWidth || 5);
      const spans = [];
      if (total > count * width * 1.6) {
        for (let k = 0; k < count; k++) {
          const c = total * (k + 0.5) / count;
          spans.push([c - width / 2, c + width / 2]);
        }
      }
      if (!spans.length) {
        for (let i = 1; i < pts.length; i++) move("cut", pts[i].x, pts[i].y, null, p.feed);
        return;
      }

      const at = d => {
        for (let i = 1; i < pts.length; i++) {
          if (d <= cum[i] + 1e-9) {
            const len = cum[i] - cum[i - 1] || 1;
            const t = Math.max(0, Math.min(1, (d - cum[i - 1]) / len));
            return {
              x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
              y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t
            };
          }
        }
        return pts[pts.length - 1];
      };

      let cutZ = z;
      for (let i = 1; i < pts.length; i++) {
        const d0 = cum[i - 1], d1 = cum[i];
        const cuts = [d0, d1];
        for (const [a, b] of spans) {
          if (a > d0 && a < d1) cuts.push(a);
          if (b > d0 && b < d1) cuts.push(b);
        }
        cuts.sort((m, n) => m - n);
        for (let k = 1; k < cuts.length; k++) {
          const da = cuts[k - 1], db = cuts[k];
          if (db - da < 1e-6) continue;
          const mid = (da + db) / 2;
          const inside = spans.some(([a, b]) => mid >= a && mid <= b);
          const want = inside ? tabTop : z;
          if (Math.abs(want - cutZ) > 1e-6) {
            move("cut", null, null, want, p.plunge);
            cutZ = want;
          }
          const q = at(db);
          move("cut", q.x, q.y, null, p.feed);
        }
      }
    }

    /* descend while moving, instead of plunging straight down */
    function emitRamp(chain, z, p) {
      const pts = chain.closed ? chain.pts.concat([chain.pts[0]]) : chain.pts;
      const rampLen = Math.max(3, Math.min(18, (p.toolDia || 2) * 6));
      const z0 = cur.z;
      if (z0 <= z + 1e-6) { emitChain(chain, z, null, p); return; }

      let dist = 0, i = 1;
      for (; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        dist += Math.hypot(b.x - a.x, b.y - a.y);
        const t = Math.min(1, dist / rampLen);
        const zz = z0 + (z - z0) * t;
        move("cut", b.x, b.y, zz, p.feed);
        if (dist >= rampLen) { i++; break; }
      }
      if (cur.z > z + 1e-6) move("cut", null, null, z, p.plunge);
      for (; i < pts.length; i++) move("cut", pts[i].x, pts[i].y, null, p.feed);
    }

    /* ---------------- operations ---------------- */

    let opIndex = 0;
    for (const op of ops) {
      if (op.type === "drill") {
        if (!op.holes || !op.holes.length) continue;
        opIndex++;
        emitHeader(op, opIndex, laser);
        startSpindle(op.params);
        radius = (op.params.toolDia || 2) / 2;
        for (const h of op.holes) {
          if (cur.z < -1e-6) move("rapid", null, null, st.safeZ);
          move("rapid", h.x, h.y, null);
          move("rapid", null, null, st.clearanceZ);
          let d = 0;
          const peck = Math.max(0.2, op.params.peck || 2);
          while (d < op.params.depth - 1e-9) {
            d = Math.min(op.params.depth, d + peck);
            move("cut", null, null, -d, op.params.plunge);
            if (d < op.params.depth - 1e-9) move("rapid", null, null, st.clearanceZ);
          }
          move("rapid", null, null, st.clearanceZ);
        }
        move("rapid", null, null, st.safeZ);
        if (spindle) { lines.push("M5"); spindle = false; }
        continue;
      }

      if (!op.levels || !op.levels.length) continue;
      opIndex++;

      const p = op.params;
      const toolKey = (p.toolDia || 2) + "|" + (p.toolType || "flat");

      if (!laser && lastTool && lastTool !== toolKey) {
        lines.push("");
        lines.push("; >>> TOOL CHANGE: " + fmt(p.toolDia) + " mm " + (p.toolType || "flat"));
        move("rapid", null, null, st.safeZ);
        if (spindle) { lines.push("M5"); spindle = false; }
      }
      lastTool = toolKey;

      emitHeader(op, opIndex, laser);
      if (!laser) startSpindle(p);
      radius = (p.toolDia || 2) / 2;

      const tabTopFor = z => {
        if (!p.tabs) return null;
        const top = -Math.abs(p.tabHeight || 1);
        return z < top - 1e-6 ? top : null;
      };

      for (const level of op.levels) {
        const z = level.z;
        if (z < -MACHINE.z) warnings.push("Depth " + fmt(z) + " mm is below machine travel");
        const region = level.region;
        let firstAtLevel = true;

        for (const chain of level.chains) {
          if (!chain.pts.length) continue;

          if (laser) {
            const start = chain.pts[0];
            if (cur.z > 1e-6) move("rapid", null, null, 0);
            move("rapid", start.x, start.y, null);
            lines.push("M4 S" + Math.round(p.power === undefined ? 600 : p.power));
            const pts = chain.closed ? chain.pts.concat([chain.pts[0]]) : chain.pts;
            for (let i = 1; i < pts.length; i++) move("cut", pts[i].x, pts[i].y, null, p.feed);
            lines.push("M5");
            continue;
          }

          const start = chain.pts[0];
          const canLink = region &&
            Math.abs(cur.z - z) < 1e-6 && cur.z < -1e-6 &&
            global.CAM.Geom.linkInside(cur, start, region);

          if (canLink) {
            move("cut", start.x, start.y, null, p.feed);
          } else {
            if (cur.z > 0.0001) move("rapid", null, null, st.safeZ);
            move("rapid", start.x, start.y, null);
            if (st.clearanceZ < st.safeZ) move("rapid", null, null, st.clearanceZ);
          }

          const tabTop = chain.dogbone ? null : tabTopFor(z);
          const circular = arcsOn && chain.closed && !tabTop && !chain.dogbone && !!circleFit(chain.pts);

          if (p.ramp !== false && firstAtLevel && !tabTop && !chain.dogbone && !circular) {
            if (!canLink) {
              const z0 = cur.z;
              move("cut", null, null, z0, p.plunge);
            }
            emitRamp(chain, z, p);
          } else {
            if (!canLink) move("cut", null, null, z, p.plunge);
            emitChain(chain, z, tabTop, p);
          }
          firstAtLevel = false;
        }
      }

      move("rapid", null, null, st.safeZ);
    }

    function startSpindle(p) {
      if (laser) return;
      if (!spindle || p.rpm !== curRpm) {
        const sVal = Math.max(0, Math.min(1000, Math.round(p.rpm / 10)));
        lines.push("M3 S" + sVal + " ; spindle " + Math.round(p.rpm) + " rpm (set the dial)");
        if (st.dwell > 0) lines.push("G4 P" + fmt(st.dwell));
        spindle = true;
        curRpm = p.rpm;
      }
    }

    function emitHeader(op, index, isLaser) {
      const p = op.params;
      lines.push("");
      lines.push("; ----------------------------------------------");
      lines.push("; Op " + index + ": " + (op.type === "profile" ? "Profile" :
        op.type === "drill" ? "Drilling" : "Area clearance") + " - " + op.name);
      if (op.type === "drill") {
        lines.push("; Tool: " + fmt(p.toolDia) + " mm drill, depth " + fmt(p.depth) +
          " mm, peck " + fmt(p.peck));
      } else {
        lines.push("; Tool: " + fmt(p.toolDia) + " mm " + (p.toolType || "flat") +
          ", depth " + fmt(p.depth) + " mm, stepdown " + fmt(p.stepdown) + " mm");
        if (p.tabs) lines.push("; Tabs: " + (p.tabCount || 4) + " × " + fmt(p.tabWidth) +
          " mm wide, " + fmt(p.tabHeight) + " mm high");
        if (isLaser) lines.push("; Laser power S" + Math.round(p.power === undefined ? 600 : p.power));
      }
      lines.push("; ----------------------------------------------");
    }

    /* ---------------- tail ---------------- */

    lines.push("");
    if (spindle) lines.push("M5");
    else lines.push("M5");
    if (st.returnHome) {
      lines.push("G0 Z" + fmt(laser ? 0 : st.safeZ));
      lines.push("G0 X0 Y0");
    }
    lines.push("; end of program");
    lines.push("");

    /* ---------------- stats ---------------- */

    let cutLen = 0, rapidLen = 0, seconds = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, minZ = 0;
    let plungeCount = 0;

    for (const m of moves) {
      const d = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y, m.to.z - m.from.z);
      if (m.kind === "rapid") {
        rapidLen += d;
        seconds += d / MACHINE.rapidFeed;
      } else {
        const dz = Math.abs(m.to.z - m.from.z);
        if (dz > 0.01 && Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) < 1e-6) {
          seconds += dz / Math.max(1, m.feed || 100) + 0.15;
          plungeCount++;
        } else {
          cutLen += d;
          seconds += d / Math.max(1, m.feed || 400);
        }
        if (m.to.x < minX) minX = m.to.x;
        if (m.to.y < minY) minY = m.to.y;
        if (m.to.x > maxX) maxX = m.to.x;
        if (m.to.y > maxY) maxY = m.to.y;
        if (m.to.z < minZ) minZ = m.to.z;
      }
    }

    if (isFinite(minX)) {
      if (minX < 0 || minY < 0 || maxX > MACHINE.x || maxY > MACHINE.y) {
        warnings.push("Toolpath XY " + fmt(minX) + "," + fmt(minY) + " to " +
          fmt(maxX) + "," + fmt(maxY) + " exceeds the " +
          MACHINE.x + " x " + MACHINE.y + " mm work area");
      }
      if (minZ < -MACHINE.z) warnings.push("Toolpath Z reaches " + fmt(minZ) + " mm");
    }

    return {
      text: lines.join("\n"),
      moves,
      warnings,
      stats: {
        lines: lines.length,
        cutLength: cutLen,
        rapidLength: rapidLen,
        seconds,
        plunges: plungeCount,
        bounds: isFinite(minX) ? { minX, minY, maxX, maxY, minZ } : null
      }
    };
  }

  function validate(text, maxFeed) {
    const errs = [];
    const seen = { units: false, abs: false, spindle: false, end: false };
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw || raw.startsWith(";")) continue;
      const ln = raw.toUpperCase();
      if (/^G21\b/.test(ln)) seen.units = true;
      if (/^G90\b/.test(ln)) seen.abs = true;
      if (/^M3\b/.test(ln) || /^M4\b/.test(ln)) seen.spindle = true;
      if (/^M5\b/.test(ln)) seen.end = true;
      if (/^G[0-3]\b/.test(ln)) {
        if (!/^G[0-3](\s+[XYZIJ]-?\d+(\.\d+)?)*(\s+F-?\d+(\.\d+)?)?$/.test(ln)) {
          errs.push("line " + (i + 1) + ": unparsable command " + raw);
        }
        const fm = ln.match(/F(-?\d+(?:\.\d+)?)/);
        if (fm && parseFloat(fm[1]) > maxFeed + 1e-6) {
          errs.push("line " + (i + 1) + ": feed " + fm[1] + " above limit");
        }
      }
    }
    if (!seen.units) errs.push("missing G21");
    if (!seen.abs) errs.push("missing G90");
    if (!seen.spindle) errs.push("missing M3/M4");
    if (!seen.end) errs.push("missing M5");
    return errs;
  }

  global.CAM = global.CAM || {};
  global.CAM.Post = { MACHINE, plan, validate, fmt, circleFit };
})(window);
