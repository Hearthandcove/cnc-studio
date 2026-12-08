/* CNC Studio Lite - machine self-test */
(function () {
  "use strict";

  const $ = s => document.querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  let running = false;
  let abort = false;
  let noMotion = false;

  const ICON = { pending: "○", run: "◌", pass: "✓", warn: "!", fail: "✕", info: "i", skip: "–" };

  const CHECK_LIST = [];
  function check(def) { CHECK_LIST.push(def); return def; }

  function client() {
    return window.CNC && window.CNC.controller ? window.CNC.controller.client : null;
  }

  function isDemo(c) {
    return !!(c && c.transport && window.CAM.DemoTransport && c.transport instanceof window.CAM.DemoTransport);
  }

  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error((label || "step") + " timed out after " + Math.round(ms / 1000) + "s")), ms))
    ]);
  }

  async function freshStatus(c, wait) {
    c.raw("?");
    const until = Date.now() + (wait || 700);
    while (Date.now() < until) {
      await sleep(120);
      if (c.status) return c.status;
    }
    return c.status || null;
  }

  async function waitPosition(c, predicate, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      await sleep(100);
      if (c.status && c.status.WPos && predicate(c.status.WPos)) return c.status.WPos;
    }
    return null;
  }

  async function captureLines(c, command, pattern, ms) {
    const lines = [];
    const prev = c.hooks.onLine;
    c.hooks.onLine = line => {
      try { prev && prev(line); } catch (e) {}
      if (pattern.test(line)) lines.push(line);
    };
    try {
      await withTimeout(c.send(command), ms || 3000, command);
    } finally {
      c.hooks.onLine = prev;
    }
    return lines;
  }

  /* ------------------------------------------------------------------ */
  /* checks                                                              */
  /* ------------------------------------------------------------------ */

  check({
    id: "serial",
    title: "Browser can talk to serial ports",
    run: async () => {
      if (!navigator.serial) {
        return { status: "fail", detail: "navigator.serial is missing in this browser.",
          fix: "Use Chrome or Edge. Firefox and Safari cannot drive the machine." };
      }
      return { status: "pass", detail: "Web Serial is available." };
    }
  });

  check({
    id: "secure",
    title: "Page is allowed to open a port",
    run: async () => {
      if (!window.isSecureContext) {
        return { status: "fail", detail: "Not a secure context, so the browser blocks serial access.",
          fix: "Open the file directly in Chrome, or serve the folder over http://localhost." };
      }
      return { status: "pass", detail: "Secure context." };
    }
  });

  check({
    id: "connect",
    title: "Machine is connected",
    run: async () => {
      const c = client();
      if (!c || !c.connected) {
        return { status: "fail", detail: "No open serial connection.",
          fix: "Press Connect… and choose the CH340 port. Close Candle or any other sender first." };
      }
      return { status: "pass", detail: isDemo(c) ? "Demo machine connected." : "Serial port open at 115200 baud." };
    }
  });

  check({
    id: "status",
    title: "Controller answers status requests",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      c.status = null;
      c.raw("?");
      const until = Date.now() + 2200;
      while (Date.now() < until) {
        await sleep(120);
        if (c.status && c.status.state) {
          return { status: "pass", detail: "Reply: <" + c.status.state + ">." };
        }
      }
      return { status: "fail", detail: "Port is open but GRBL did not answer '?'.",
        fix: "Check the baud rate is 115200, press Reset on the board, and try a different USB cable (must be a data cable)." };
    }
  });

  check({
    id: "firmware",
    title: "Firmware identified",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      let version = "";
      try {
        const lines = await captureLines(c, "$I", /^\[VER:/, 2500);
        version = lines.length ? lines[0].replace(/^\[|\]$/g, "") : "";
      } catch (e) {}
      if (!version && c.version) version = c.version;
      if (version) return { status: "pass", detail: version };
      return { status: "warn", detail: "No version string returned.",
        fix: "The board may be running a very old firmware. Update to GRBL 1.1 for jogging and status reports." };
    }
  });

  check({
    id: "settings",
    title: "Settings can be read",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      const lines = await captureLines(c, "$$", /^\$\d+=/, 4000);
      c.settings = {};
      for (const l of lines) {
        const m = l.match(/^\$(\d+)=([\d.-]+)/);
        if (m) c.settings[m[1]] = parseFloat(m[2]);
      }
      if (lines.length < 10) {
        return { status: "fail", detail: "Only " + lines.length + " settings returned.",
          fix: "The controller is not answering '$$'. Reconnect and check the firmware." };
      }
      return { status: "pass", detail: lines.length + " GRBL settings read." };
    }
  });

  check({
    id: "travel",
    title: "Travel limits match the machine",
    run: async () => {
      const c = client();
      if (!c || !c.settings) return { status: "skip", detail: "Settings unavailable." };
      const x = c.settings["130"], y = c.settings["131"], z = c.settings["132"];
      if (x === undefined) return { status: "skip", detail: "No $130 travel setting." };
      const ok = Math.abs(x - 300) <= 2 && Math.abs(y - 180) <= 2 && Math.abs(z - 45) <= 2;
      if (ok) return { status: "pass", detail: x + " × " + y + " × " + z + " mm." };
      return { status: "warn", detail: "Reported travel " + x + " × " + y + " × " + z + " mm.",
        fix: "If this is not a 3018-MX3, update the work-area checks in the guide. If it is, check $130–$132." };
    }
  });

  check({
    id: "feed",
    title: "Feed limits are usable",
    run: async () => {
      const c = client();
      if (!c || !c.settings) return { status: "skip", detail: "Settings unavailable." };
      const x = c.settings["110"], y = c.settings["111"];
      if (x === undefined) return { status: "skip", detail: "No $110 setting." };
      if (x >= 800 && y >= 800) return { status: "pass", detail: "$110/$111 = " + x + "/" + y + " mm/min." };
      return { status: "warn", detail: "$110/$111 = " + x + "/" + y + " mm/min.",
        fix: "Feeds above this are clamped. Either raise $110/$111 or set Max feed to match." };
    }
  });

  check({
    id: "spindle-max",
    title: "Spindle scale is 1000",
    run: async () => {
      const c = client();
      if (!c || !c.settings) return { status: "skip", detail: "Settings unavailable." };
      const s = c.settings["30"];
      if (s === undefined) return { status: "skip", detail: "No $30 setting." };
      if (Math.round(s) === 1000) return { status: "pass", detail: "$30 = 1000, S1000 is full scale." };
      return { status: "warn", detail: "$30 = " + s + ".",
        fix: "The app sends M3 S1000 for full speed. Set $30=1000 or adjust the S value in the post." };
    }
  });

  check({
    id: "homing",
    title: "Homing configured",
    run: async () => {
      const c = client();
      if (!c || !c.settings) return { status: "skip", detail: "Settings unavailable." };
      const h = c.settings["22"];
      if (h === undefined) return { status: "skip", detail: "No $22 setting." };
      if (Math.round(h) === 1) return { status: "pass", detail: "Homing cycle enabled ($22=1)." };
      return { status: "info", detail: "Homing is off ($22=0).",
        fix: "Zero manually at the corner, or enable homing if your machine has working limit switches." };
    }
  });

  check({
    id: "soft-limits",
    title: "Soft limits",
    run: async () => {
      const c = client();
      if (!c || !c.settings) return { status: "skip", detail: "Settings unavailable." };
      const s = c.settings["20"];
      if (s === undefined) return { status: "skip", detail: "No $20 setting." };
      if (Math.round(s) === 1) return { status: "pass", detail: "Soft limits on ($20=1)." };
      return { status: "info", detail: "Soft limits off ($20=0).",
        fix: "The app still checks the 300 × 180 envelope, but the machine will not stop itself at the edges." };
    }
  });

  check({
    id: "alarm",
    title: "No active alarm",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      const st = await freshStatus(c);
      if (!st) return { status: "skip", detail: "No status." };
      if (/alarm/i.test(st.state)) {
        return { status: "fail", detail: "Controller is in " + st.state + ".",
          fix: "Find the cause (limit switch, power, crash), move clear, then press Unlock ($X)." };
      }
      return { status: "pass", detail: "State is " + st.state + "." };
    }
  });

  check({
    id: "pins",
    title: "No stuck limit switch",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      const st = await freshStatus(c);
      if (!st) return { status: "skip", detail: "No status." };
      if (st.pins) {
        return { status: "warn", detail: "Triggered inputs: " + st.pins + ".",
          fix: "A limit or probe input is active. Free the switch or check its wiring before homing." };
      }
      return { status: "pass", detail: "No inputs triggered." };
    }
  });

  check({
    id: "jog",
    title: "Motors move (jog +1 mm and back)",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      if (noMotion) return { status: "skip", detail: "Skipped — motion was declined." };
      const st = await freshStatus(c);
      if (!st) return { status: "skip", detail: "No status." };
      if (!/idle/i.test(st.state)) {
        return { status: "skip", detail: "Machine is " + st.state + ", not Idle." };
      }
      const p0 = { x: st.WPos.x, y: st.WPos.y };
      await withTimeout(c.jog("x", 1, 300), 3000, "jog");
      const moved = await waitPosition(c, p => Math.hypot(p.x - p0.x, p.y - p0.y) > 0.5, 2500);
      await withTimeout(c.jog("x", -1, 300), 3000, "jog back");
      if (!moved) {
        return { status: "fail", detail: "No movement reported after a 1 mm jog.",
          fix: "Check the power supply, the stepper drivers, and that the machine is not in alarm. Try jogging by hand in the panel." };
      }
      const back = await waitPosition(c, p => Math.hypot(p.x - p0.x, p.y - p0.y) < 0.25, 2500);
      if (!back) {
        return { status: "warn", detail: "Machine moved but did not return to the start.",
          fix: "Check for binding, a loose coupler, or lost steps on the X axis." };
      }
      return { status: "pass", detail: "Moved 1 mm and returned — motors and drivers respond." };
    }
  });

  check({
    id: "stream",
    title: "Line streaming handshake",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      const lines = ["G21", "G90", "M5", "G4 P0.2"];
      for (const l of lines) await withTimeout(c.send(l), 3000, l);
      return { status: "pass", detail: lines.length + " lines acknowledged with ok." };
    }
  });

  check({
    id: "spindle",
    title: "Spindle command",
    run: async () => {
      const c = client();
      if (!c || !c.connected) return { status: "skip", detail: "Not connected." };
      if (noMotion) return { status: "skip", detail: "Skipped — motion was declined." };
      await withTimeout(c.send("M3 S1000"), 3000, "M3");
      await sleep(1200);
      const st = await freshStatus(c);
      await withTimeout(c.send("M5"), 3000, "M5");
      if (st && st.spindle > 0) {
        return { status: "pass", detail: "Spindle output reported at " + Math.round(st.spindle) + " rpm." };
      }
      return { status: "warn", detail: "M3 S1000 was sent and M5 followed.",
        fix: "Verify the spindle actually ran. If not, check its power switch and the speed dial — the 775 motor is wired separately from the controller." };
    }
  });

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */

  let els = null;
  let lastResults = [];

  function buildList() {
    const ul = els.list;
    ul.innerHTML = "";
    for (const chk of CHECK_LIST) {
      const li = document.createElement("li");
      li.className = "diag-item pending";
      li.dataset.id = chk.id;
      li.innerHTML = '<span class="diag-ico">' + ICON.pending + "</span>" +
        "<div><b>" + chk.title + "</b><small></small></div>";
      ul.appendChild(li);
    }
  }

  function mark(id, status, detail) {
    const li = els.list.querySelector('[data-id="' + id + '"]');
    if (!li) return;
    li.className = "diag-item " + status;
    li.querySelector(".diag-ico").textContent = ICON[status] || "?";
    if (detail !== undefined) li.querySelector("small").textContent = detail;
  }

  function reset() {
    els.summary.hidden = true;
    els.summary.innerHTML = "";
    lastResults = [];
    for (const li of els.list.children) {
      li.className = "diag-item pending";
      li.querySelector(".diag-ico").textContent = ICON.pending;
      li.querySelector("small").textContent = "";
    }
  }

  function summarize(results) {
    const counts = { pass: 0, warn: 0, fail: 0, info: 0, skip: 0 };
    for (const r of results) counts[r.r.status] = (counts[r.r.status] || 0) + 1;

    const bits = [];
    if (counts.pass) bits.push(counts.pass + " passed");
    if (counts.warn) bits.push(counts.warn + " warning" + (counts.warn > 1 ? "s" : ""));
    if (counts.fail) bits.push(counts.fail + " failed");
    if (counts.info) bits.push(counts.info + " note" + (counts.info > 1 ? "s" : ""));

    const fixes = results.filter(r => r.r.fix && (r.r.status === "fail" || r.r.status === "warn"));
    const head = counts.fail ? "Problems found" : counts.warn ? "Mostly working" : "All checks passed";

    els.summary.hidden = false;
    els.summary.className = "diag-summary " + (counts.fail ? "bad" : counts.warn ? "warn" : "ok");
    els.summary.innerHTML = "<b>" + head + "</b> — " + bits.join(", ") +
      (fixes.length ? "<ul>" + fixes.map(f => "<li><span>" + f.chk.title + ":</span> " + f.r.fix + "</li>").join("") + "</ul>" : "") +
      '<p class="hint">Still stuck? Open the knowledge base → Troubleshooting, or the console and send <code>$$</code> to see every setting.</p>';
    els.summary.scrollIntoView({ block: "nearest" });
  }

  async function run() {
    if (running) return;
    const c = client();
    if (!c) return;

    noMotion = false;
    if (c.connected && !isDemo(c)) {
      const ok = confirm("The self-test jogs X by 1 mm and spins the spindle for about one second.\n\n" +
        "Make sure the bit is clear of the work and it is safe to start.\n\nContinue?");
      if (!ok) noMotion = true;
    } else if (!c.connected) {
      noMotion = true;
    }

    running = true;
    abort = false;
    els.run.disabled = true;
    els.stop.disabled = false;
    els.copy.disabled = true;
    els.hint.textContent = "Running checks…";
    reset();
    const results = [];

    for (const chk of CHECK_LIST) {
      if (abort) break;
      mark(chk.id, "run", "Checking…");
      let r;
      try {
        r = await withTimeout(chk.run(), chk.timeout || 9000, chk.title);
      } catch (e) {
        r = { status: "fail", detail: e.message || String(e), fix: "The check could not complete. Reconnect and try again." };
      }
      if (abort) { mark(chk.id, "skip", "Stopped."); break; }
      mark(chk.id, r.status, r.detail);
      results.push({ chk, r });
      await sleep(90);
    }

    lastResults = results;
    running = false;
    els.run.disabled = false;
    els.stop.disabled = true;
    els.copy.disabled = results.length === 0;
    els.hint.textContent = "Done. Warnings are worth fixing; failures explain why the machine is not responding.";
    summarize(results);
  }

  function reportText() {
    const when = new Date().toISOString().slice(0, 19).replace("T", " ");
    const lines = ["CNC Studio Lite — self-test report", when, ""];
    for (const { chk, r } of lastResults) {
      lines.push("[" + r.status.toUpperCase() + "] " + chk.title);
      if (r.detail) lines.push("       " + r.detail);
      if (r.fix) lines.push("       fix: " + r.fix);
    }
    return lines.join("\n");
  }

  function open() {
    if (!els) return;
    const ctl = document.querySelector("#ctl-modal");
    if (ctl) ctl.hidden = true;
    els.modal.hidden = false;
    updateBadge(client());
  }

  function close() { if (els) els.modal.hidden = true; }

  function updateBadge(c) {
    if (!els) return;
    if (c && c.connected) {
      els.badge.textContent = isDemo(c) ? "Demo" : "Connected";
      els.badge.className = "pill ok";
    } else {
      els.badge.textContent = "Not connected";
      els.badge.className = "pill";
    }
  }

  function init() {
    const modal = $("#diag-modal");
    if (!modal) return;
    els = {
      modal,
      list: $("#diag-list"),
      summary: $("#diag-summary"),
      run: $("#diag-run"),
      stop: $("#diag-stop"),
      copy: $("#diag-copy"),
      hint: $("#diag-hint"),
      badge: $("#diag-badge")
    };

    buildList();

    els.run.addEventListener("click", run);
    els.stop.addEventListener("click", () => { abort = true; els.stop.disabled = true; });
    els.copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(reportText());
        els.hint.textContent = "Report copied to the clipboard.";
      } catch (e) {
        els.hint.textContent = "Copy was blocked by the browser.";
      }
    });
    $("#diag-close").addEventListener("click", close);
    modal.addEventListener("click", e => { if (e.target === modal) close(); });

    async function connect(kind) {
      const c = client();
      if (!c) return;
      if (c.connected) { updateBadge(c); return; }
      try {
        if (kind === "demo") await c.connectDemo();
        else await c.connectSerial(115200);
        updateBadge(c);
        els.hint.textContent = "Connected. Press Run checks.";
      } catch (err) {
        els.hint.textContent = "Connect failed: " + (err.message || err);
      }
    }
    $("#diag-connect").addEventListener("click", () => connect("serial"));
    $("#diag-demo").addEventListener("click", () => connect("demo"));

    const openBtn = $("#btn-diag");
    if (openBtn) openBtn.addEventListener("click", open);

    window.addEventListener("keydown", e => {
      if (e.key === "Escape" && !els.modal.hidden) close();
    });
  }

  window.CAM = window.CAM || {};
  window.CAM.Diagnose = { open, run, checks: CHECK_LIST };
  document.addEventListener("DOMContentLoaded", init);
  if (document.readyState !== "loading") init();
})();
