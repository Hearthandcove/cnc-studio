/* CNC Studio Lite - machine control panel */
(function () {
  "use strict";

  const $ = s => document.querySelector(s);
  const client = new window.CAM.GrblClient({});

  let step = 1;
  let jogFeed = 500;
  let logCount = 0;

  const el = {
    modal: $("#ctl-modal"),
    pill: $("#ctl-pill"),
    hint: $("#ctl-hint"),
    x: $("#dro-x"), y: $("#dro-y"), z: $("#dro-z"),
    state: $("#ctl-state"),
    info: $("#ctl-feed-info"),
    log: $("#ctl-log"),
    input: $("#ctl-input"),
    send: $("#ctl-send"),
    progress: $("#ctl-progress"),
    progressText: $("#ctl-progress-text"),
    sendJob: $("#ctl-send-job"),
    pause: $("#ctl-pause"),
    resume: $("#ctl-resume"),
    stop: $("#ctl-stop"),
    connect: $("#ctl-connect"),
    demo: $("#ctl-demo"),
    disconnect: $("#ctl-disconnect")
  };

  function log(text, cls) {
    if (!el.log) return;
    logCount++;
    const line = document.createElement("div");
    if (cls) line.className = cls;
    line.textContent = text;
    el.log.appendChild(line);
    if (logCount > 400) { el.log.removeChild(el.log.firstChild); logCount--; }
    el.log.scrollTop = el.log.scrollHeight;
  }

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove("show"), 3200);
  }

  function fmt(v) { return (v === undefined || v === null || isNaN(v)) ? "—" : Number(v).toFixed(3); }

  function setEnabled(on) {
    ["#ctl-home", "#ctl-zero-xy", "#ctl-zero-z", "#ctl-unlock", "#ctl-reset",
      "#ctl-override-down", "#ctl-override-up", "#ctl-override-reset"].forEach(sel => {
      const b = $(sel); if (b) b.disabled = !on;
    });
    document.querySelectorAll("[data-jog]").forEach(b => { b.disabled = !on; });
    if (el.sendJob) el.sendJob.disabled = !on;
    el.connect.disabled = on;
    el.demo.disabled = on;
    el.disconnect.disabled = !on;
  }

  function idleButtons() {
    const job = client.job;
    const running = !!(job && job.active);
    if (el.sendJob) el.sendJob.disabled = !client.connected || running;
    el.pause.disabled = !running || job.paused;
    el.resume.disabled = !running || !job.paused;
    el.stop.disabled = !client.connected;
    document.querySelectorAll("[data-jog]").forEach(b => { b.disabled = !client.connected || running; });
    const es = document.getElementById("estop");
    if (es) es.classList.toggle("hot", running);
  }

  function stateClass(state) {
    if (/Alarm/i.test(state)) return "bad";
    if (/Run|Jog/i.test(state)) return "run";
    if (/Hold|Door|Home/i.test(state)) return "hold";
    return "ok";
  }

  function updateLink(info) {
    const on = info.connected;
    el.pill.textContent = on ? (info.version ? "Connected" : "Connected") : "Disconnected";
    el.pill.className = "pill " + (on ? "ok" : "");
    el.hint.textContent = on
      ? (info.version || "GRBL") + " · 115200 baud"
      : "Connect over USB, or run the demo machine to try the controls.";
    setEnabled(on);
    idleButtons();
    const es = document.getElementById("estop");
    if (es) es.classList.toggle("off", !on);
    if (!on) {
      el.state.textContent = "—";
      el.state.className = "pill";
      el.x.textContent = el.y.textContent = el.z.textContent = "0.000";
      el.info.textContent = "Not connected";
    }
  }

  function updateStatus(st) {
    const p = st.WPos || st.MPos || { x: 0, y: 0, z: 0 };
    el.x.textContent = fmt(p.x);
    el.y.textContent = fmt(p.y);
    el.z.textContent = fmt(p.z);
    el.state.textContent = st.state;
    el.state.className = "pill " + stateClass(st.state);
    const parts = ["WPos"];
    if (st.feed !== undefined) parts.push(Math.round(st.feed) + " mm/min");
    if (st.spindle) parts.push(Math.round(st.spindle) + " rpm");
    if (st.ov) parts.push("ov " + st.ov[0] + "%");
    if (st.pins) parts.push("Pn:" + st.pins);
    el.info.textContent = parts.join(" · ");
  }

  function updateJob(job, kind) {
    if (!job) { el.progress.style.width = "0%"; el.progressText.textContent = "No job"; return; }
    const pct = Math.min(100, Math.round(job.acked / Math.max(1, job.total) * 100));
    el.progress.style.width = pct + "%";
    const secs = Math.round((Date.now() - job.startedAt) / 1000);
    const t = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
    const label = kind === "done" ? "Done" : kind === "stop" ? "Stopped" : kind === "error" ? "Error" : "Running";
    el.progressText.textContent = label + " · " + job.acked + " / " + job.total + " lines · " + pct + "% · " + t;
    idleButtons();
    if (kind === "done") toast("Job finished");
    if (kind === "error") toast("Job stopped on a GRBL error");
  }

  client.hooks = {
    onLine: line => {
      if (/^ok\b/.test(line)) return;      // one "ok" per line would flood the console
      log("< " + line);
    },
    onStatus: st => updateStatus(st),
    onLink: info => updateLink(info),
    onJob: (job, kind) => updateJob(job, kind),
    onToolChange: (label) => {
      log("-- " + label + " — paused for a tool change", "sys");
      toast("Tool change: " + label + ". Fit the bit, re-zero Z, then press Resume.", 9000);
      el.progressText.textContent = "Paused — " + label + " · press Resume";
      idleButtons();
    },
    onError: msg => { log("! " + msg, "err"); toast(msg); }
  };

  /* ---------------- machine setup ---------------- */

  let setupValues = null;

  async function readSettings() {
    const lines = [];
    const prev = client.hooks.onLine;
    client.hooks.onLine = l => {
      try { prev && prev(l); } catch (e) {}
      if (/^\$\d+=/.test(l)) lines.push(l);
    };
    try { await client.send("$$"); } finally { client.hooks.onLine = prev; }
    const out = {};
    for (const l of lines) {
      const m = l.match(/^\$(\d+)=([\d.-]+)/);
      if (m) out[m[1]] = parseFloat(m[2]);
    }
    return out;
  }

  function fillSetup(s) {
    setupValues = s;
    const map = { 130: "s130", 131: "s131", 132: "s132", 100: "s100", 101: "s101", 102: "s102",
      140: "s140", 141: "s141", 142: "s142", 23: "s23", 22: "s22", 20: "s20", 21: "s21" };
    for (const k in map) {
      const el = document.getElementById(map[k]);
      if (el && s[k] !== undefined) el.value = (k === "22" || k === "20" || k === "21") ? String(Math.round(s[k])) : s[k];
    }
  }

  async function refreshSetup() {
    if (!client.connected) { $("#setup-status").textContent = "Connect first."; return; }
    try {
      fillSetup(await readSettings());
      $("#setup-status").textContent = "Read from the controller.";
    } catch (err) {
      $("#setup-status").textContent = "Read failed: " + (err.message || err);
    }
  }

  async function writeSetup() {
    if (!client.connected) { $("#setup-status").textContent = "Connect first."; return; }
    const map = { 130: "s130", 131: "s131", 132: "s132", 100: "s100", 101: "s101", 102: "s102",
      140: "s140", 141: "s141", 142: "s142", 23: "s23", 22: "s22", 20: "s20", 21: "s21" };
    const changes = [];
    for (const k in map) {
      const el = document.getElementById(map[k]);
      if (!el || el.value === "") continue;
      const v = parseFloat(el.value);
      if (!isFinite(v)) continue;
      if (!setupValues || setupValues[k] === undefined || Math.abs(setupValues[k] - v) > 1e-9) {
        changes.push([k, v]);
      }
    }
    if (!changes.length) { $("#setup-status").textContent = "Nothing changed."; return; }
    if (!confirm("Write " + changes.length + " setting(s) to GRBL?\n\n" +
      changes.map(c => "$" + c[0] + "=" + c[1]).join("\n"))) return;
    try {
      for (const [k, v] of changes) await client.send("$" + k + "=" + v);
      $("#setup-status").textContent = "Wrote " + changes.length + " setting(s).";
      await refreshSetup();
    } catch (err) {
      $("#setup-status").textContent = "Write failed: " + (err.message || err);
    }
  }

  async function calibrateSteps() {
    if (!setupValues) { $("#setup-status").textContent = "Read the settings first."; return; }
    const commanded = parseFloat($("#cal-command").value) || 0;
    const actual = parseFloat($("#cal-actual").value) || 0;
    if (commanded <= 0 || actual <= 0) { $("#setup-status").textContent = "Enter both distances."; return; }
    const ratio = commanded / actual;
    const changes = [];
    for (const k of ["100", "101", "102"]) {
      if (setupValues[k] === undefined) continue;
      changes.push([k, +(setupValues[k] * ratio).toFixed(3)]);
    }
    if (!changes.length) { $("#setup-status").textContent = "No steps settings read."; return; }
    if (!confirm("Set steps/mm to:\n\n" + changes.map(c => "$" + c[0] + "=" + c[1]).join("\n") + "\n\nApply?")) return;
    try {
      for (const [k, v] of changes) await client.send("$" + k + "=" + v);
      $("#setup-status").textContent = "Steps calibrated (factor " + ratio.toFixed(4) + ").";
      await refreshSetup();
    } catch (err) {
      $("#setup-status").textContent = "Calibration failed: " + (err.message || err);
    }
  }

  const setupBtn = $("#ctl-setup");
  if (setupBtn) {
    setupBtn.addEventListener("click", () => {
      $("#setup-modal").hidden = false;
      refreshSetup();
    });
    $("#setup-close").addEventListener("click", () => { $("#setup-modal").hidden = true; });
    $("#setup-modal").addEventListener("click", e => {
      if (e.target === $("#setup-modal")) $("#setup-modal").hidden = true;
    });
    $("#setup-read").addEventListener("click", refreshSetup);
    $("#setup-write").addEventListener("click", writeSetup);
    $("#cal-steps").addEventListener("click", calibrateSteps);
  }

  /* ---------------- connection ---------------- */

  el.connect.addEventListener("click", async () => {
    try {
      el.connect.disabled = true;
      await client.connectSerial(115200);
      log("-- connected", "sys");
      el.hint.textContent = "Connected. Jog, zero, then send the job.";
    } catch (err) {
      el.connect.disabled = false;
      const msg = err && err.name === "NotFoundError"
        ? "No serial port selected"
        : (err && err.message) || "Could not open the port";
      toast(msg);
      log("! " + msg, "err");
    }
  });

  el.demo.addEventListener("click", async () => {
    try {
      await client.connectDemo();
      log("-- demo machine connected (no hardware)", "sys");
    } catch (err) {
      toast("Demo failed: " + err.message);
    }
  });

  el.disconnect.addEventListener("click", async () => {
    await client.disconnect();
    log("-- disconnected", "sys");
  });

  /* ---------------- commands ---------------- */

  function guard(promise, label) {
    return promise.catch(err => {
      log("! " + label + ": " + err.message, "err");
      toast(label + ": " + err.message);
    });
  }

  $("#ctl-home").addEventListener("click", () => {
    if (!confirm("Run homing ($H)? The machine will move to its limit switches.")) return;
    guard(client.home(), "Homing");
  });
  $("#ctl-zero-xy").addEventListener("click", () => guard(client.zero("xy"), "Zero XY"));
  $("#ctl-zero-z").addEventListener("click", () => guard(client.zero("z"), "Zero Z"));
  $("#ctl-unlock").addEventListener("click", () => guard(client.unlock(), "Unlock"));
  $("#ctl-reset").addEventListener("click", () => { client.reset(); log("-- soft reset", "sys"); });
  $("#ctl-probe").addEventListener("click", async () => {
    const plate = parseFloat($("#ctl-plate").value) || 0;
    if (!confirm("Probe Z? The bit will travel down until the probe plate makes contact.")) return;
    try {
      const safe = (window.CNC && window.CNC.state && window.CNC.state.settings.safeZ) || 5;
      log("-- probing Z on a " + plate + " mm plate", "sys");
      await client.probeZ(plate, 100, 15, safe);
      toast("Z zero set to the probe plate (" + plate + " mm)");
    } catch (err) {
      toast("Probe failed: " + (err.message || err));
      log("! probe failed: " + (err.message || err), "err");
    }
  });
  $("#ctl-override-down").addEventListener("click", () => client.overrideFeed(-1));
  $("#ctl-override-up").addEventListener("click", () => client.overrideFeed(1));
  $("#ctl-override-reset").addEventListener("click", () => client.overrideFeed(0));

  document.querySelectorAll("[data-jog]").forEach(btn => {
    btn.addEventListener("click", () => {
      const axis = btn.dataset.jog[0];
      const dir = btn.dataset.jog[1] === "+" ? 1 : -1;
      guard(client.jog(axis, dir * step, jogFeed), "Jog");
    });
  });

  document.querySelectorAll("[data-step]").forEach(b => {
    b.addEventListener("click", () => {
      step = parseFloat(b.dataset.step);
      document.querySelectorAll("[data-step]").forEach(x => x.classList.toggle("active", x === b));
    });
  });

  $("#ctl-jogfeed").addEventListener("input", e => {
    const v = parseFloat(e.target.value);
    if (isFinite(v) && v > 0) jogFeed = v;
  });

  /* ---------------- job ---------------- */

  el.sendJob.addEventListener("click", () => {
    const plan = window.CNC && window.CNC.plan();
    if (!plan || !plan.moves || !plan.moves.length) { toast("No toolpaths — add an operation first"); return; }
    if (client.job && client.job.active) { toast("A job is already running"); return; }

    /* keep tool-change markers, drop the other comments */
    const lines = plan.text.split(/\r?\n/)
      .map(s => s.trim())
      .filter(s => s && (!s.startsWith(";") || s.startsWith("; >>> TOOL CHANGE")));

    const startAt = Math.max(1, parseInt($("#ctl-start-line").value, 10) || 1);
    let run = lines;
    if (startAt > 1) {
      const safe = (window.CNC && window.CNC.state && window.CNC.state.settings.safeZ) || 5;
      run = ["G21", "G90", "G17", "G0 Z" + safe].concat(lines.slice(startAt - 1));
    }

    if (plan.warnings && plan.warnings.length) {
      if (!confirm("Warnings:\n\n" + plan.warnings.join("\n") + "\n\nSend anyway?")) return;
    }
    if (!confirm("Send " + run.length + " lines to the machine?" +
      (startAt > 1 ? "\n\nStarting at job line " + startAt + "." : "") +
      "\n\nCheck: bit clear, Z0 set, work origin correct.")) return;

    try {
      client.startJob(run);
      log("-- job started: " + run.length + " lines" + (startAt > 1 ? " (from line " + startAt + ")" : ""), "sys");
    } catch (err) {
      toast(err.message);
    }
  });

  el.pause.addEventListener("click", () => { client.pauseJob(); log("-- feed hold", "sys"); });
  el.resume.addEventListener("click", () => { client.resumeJob(); log("-- resume", "sys"); });
  el.stop.addEventListener("click", () => {
    client.stopJob();
    log("-- STOP (soft reset)", "err");
  });

  /* ---------------- console ---------------- */

  function sendConsole() {
    const text = el.input.value.trim();
    if (!text) return;
    el.input.value = "";
    log("> " + text);
    client.send(text).catch(err => log("! " + err.message, "err"));
  }
  el.send.addEventListener("click", sendConsole);
  el.input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); sendConsole(); }
  });

  /* ---------------- open / close ---------------- */

  function open() {
    el.modal.hidden = false;
    if (!window.CAM.GrblClient.serialSupported()) {
      el.hint.textContent = "This browser has no Web Serial support. Use Chrome or Edge, or try the demo machine.";
      el.connect.disabled = true;
    }
    idleButtons();
  }
  function close() { el.modal.hidden = true; }

  $("#btn-control").addEventListener("click", open);
  $("#ctl-close").addEventListener("click", close);
  el.modal.addEventListener("click", e => { if (e.target === el.modal) close(); });

  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && !el.modal.hidden) close();
  });

  window.CNC = window.CNC || {};
  window.CNC.controller = { client, open, close, updateJob };
})();
