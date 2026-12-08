/* CNC Studio Lite - GRBL controller (Web Serial) with protocol + demo transport */
(function (global) {
  "use strict";

  const BAUD = 115200;
  const POLL_MS = 200;
  const JOB_AHEAD = 8;          // lines queued beyond the one in flight

  /* ------------------------------------------------------------------ */
  /* transports                                                          */
  /* ------------------------------------------------------------------ */

  class SerialTransport {
    constructor(port) {
      this.port = port;
      this.reader = null;
      this.writer = null;
      this.cb = null;
      this.decoder = new TextDecoder();
    }
    onData(fn) {
      this.cb = fn;
      this._loop();
    }
    async open() { /* port is opened by connectSerial */ }
    async _loop() {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && this.cb) this.cb(this.decoder.decode(value, { stream: true }));
        }
      } catch (e) { /* device unplugged */ }
      if (this.onClosed) this.onClosed();
    }
    write(data) {
      return this.writer.write(typeof data === "string" ? new TextEncoder().encode(data) : data);
    }
    async close() {
      try { if (this.reader) await this.reader.cancel(); } catch (e) {}
      try { if (this.writer) this.writer.releaseLock(); } catch (e) {}
      try { await this.port.close(); } catch (e) {}
    }
  }

  /* A small GRBL emulator so the controls can be used without the machine. */
  class DemoTransport {
    constructor() {
      this.cb = null;
      this.pos = { x: 0, y: 0, z: 0 };
      this.target = null;
      this.motions = [];
      this.wco = { x: 0, y: 0, z: 0 };
      this.state = "Idle";
      this.feed = 0;
      this.spindle = 0;
      this.spindleOn = false;
      this.ovF = 100;
      this.abs = true;
      this.timer = null;
      this.last = 0;
      this.openAt = 0;
      this.gen = 0;
    }
    onData(fn) { this.cb = fn; }
    emit(s) { if (this.cb) this.cb(s); }
    async open() {
      this.openAt = Date.now();
      this.last = Date.now();
      setTimeout(() => this.emit("Grbl 1.1h ['$' for help]\r\n"), 250);
      this.timer = setInterval(() => this.tick(), 40);
    }
    async close() { clearInterval(this.timer); }

    tick() {
      if (!this.target) {
        if (this.state === "Run" || this.state === "Jog") this.state = "Idle";
        return;
      }
      const now = Date.now();
      const dt = Math.min(0.2, (now - this.last) / 1000);
      this.last = now;
      const rate = (this.feed || 500) / 60;          // mm per second
      const d = { x: this.target.x - this.pos.x, y: this.target.y - this.pos.y, z: this.target.z - this.pos.z };
      const dist = Math.hypot(d.x, d.y, d.z);
      const step = rate * dt;
      if (dist <= step || dist < 0.005) {
        this.pos = { ...this.target };
        this._nextMotion();
      } else {
        const k = step / dist;
        this.pos.x += d.x * k;
        this.pos.y += d.y * k;
        this.pos.z += d.z * k;
        this.state = this.target.mode || "Run";
      }
    }

    _enqueue(t, mode, feed) {
      t.mode = mode;
      t.feed = feed;
      this.motions.push(t);
      if (!this.target) this._nextMotion();
    }

    _nextMotion() {
      this.target = this.motions.shift() || null;
      if (this.target) {
        this.state = this.target.mode || "Run";
        if (this.target.feed) this.feed = this.target.feed;
      } else {
        this.state = "Idle";
        this.feed = 0;
      }
    }

    /* end point of the last queued motion, for incremental commands */
    _base() {
      if (this.motions.length) return { ...this.motions[this.motions.length - 1] };
      if (this.target) return { ...this.target };
      return { ...this.pos };
    }

    status() {
      this.tick();
      const p = this.pos;
      const w = this.wco;
      const wp = { x: p.x - w.x, y: p.y - w.y, z: p.z - w.z };
      return "<" + this.state +
        "|MPos:" + p.x.toFixed(3) + "," + p.y.toFixed(3) + "," + p.z.toFixed(3) +
        "|WCO:" + w.x.toFixed(3) + "," + w.y.toFixed(3) + "," + w.z.toFixed(3) +
        "|FS:" + Math.round(this.feed) + "," + Math.round(this.spindleOn ? this.spindle : 0) +
        "|Ov:" + this.ovF + ",100,100>\r\n";
    }

    async write(data) {
      if (typeof data !== "string") return this.writeBytes(data);
      for (const ch of data) {
        if (ch === "?") { this.emit(this.status()); continue; }
        if (ch === "!") { this.state = "Hold"; this.emit("ok\r\n"); continue; }
        if (ch === "~") { if (this.state === "Hold") this.state = this.target ? "Run" : "Idle"; continue; }
        if (ch === "\x18") {
          this.gen++;
          this.pos = { x: 0, y: 0, z: 0 };
          this.target = null;
          this.motions = [];
          this.state = "Idle";
          this.feed = 0;
          this.emit("Grbl 1.1h ['$' for help]\r\n");
          continue;
        }
      }
      const lines = data.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const gen = this.gen;
      for (const line of lines) {
        if (line === "?" || line === "!" || line === "~") continue;
        setTimeout(() => { if (gen === this.gen) this.handleLine(line); }, 6);
      }
    }

    async writeBytes(bytes) {
      for (const b of bytes) {
        if (b === 0x90) this.ovF = 100;
        else if (b === 0x91) this.ovF = Math.min(200, this.ovF + 10);
        else if (b === 0x92) this.ovF = Math.max(10, this.ovF - 10);
        else if (b === 0x18) {
          this.gen++;
          this.pos = { x: 0, y: 0, z: 0 };
          this.target = null;
          this.motions = [];
          this.state = "Idle";
        }
      }
    }

    handleLine(line) {
      const ack = (s) => this.emit((s ? s + "\r\n" : "") + "ok\r\n");
      const up = line.toUpperCase();

      if (up === "$H") {
        this.state = "Home";
        this.emit("ok\r\n");
        setTimeout(() => {
          this.pos = { x: 0, y: 0, z: 0 };
          this.target = null;
          this.motions = [];
          this.state = "Idle";
        }, 700);
        return;
      }
      if (up === "$X") { this.state = "Idle"; return ack(); }
      if (up.startsWith("G38.2")) { this.emit("[PRB:0,0,-1:1]\r\n"); return ack(); }
      if (up === "$$") {
        const s = ["$0=10", "$1=25", "$2=0", "$3=0", "$4=0", "$5=0", "$6=0", "$10=1", "$11=0.010",
          "$20=0", "$21=0", "$22=1", "$23=3", "$24=25.000", "$25=500.000", "$26=250", "$27=1.000",
          "$30=1000", "$31=0", "$32=0", "$100=800.000", "$101=800.000", "$102=800.000",
          "$110=800.000", "$111=800.000", "$112=600.000", "$120=10.000", "$121=10.000", "$122=10.000",
          "$130=300.000", "$131=180.000", "$132=45.000"];
        return this.emit(s.join("\r\n") + "\r\nok\r\n");
      }
      if (up.startsWith("$J=")) {
        const m = line.match(/X(-?[\d.]+)|Y(-?[\d.]+)|Z(-?[\d.]+)/g) || [];
        const t = this._base();
        for (const part of m) {
          const k = part[0].toLowerCase();
          t[k] += parseFloat(part.slice(1));
        }
        const f = line.match(/F([\d.]+)/);
        this._enqueue(t, "Jog", f ? parseFloat(f[1]) : null);
        return ack();
      }
      if (/^(G0|G1|G2|G3)\b/.test(up)) {
        const t = this._base();
        const mx = up.match(/X(-?[\d.]+)/), my = up.match(/Y(-?[\d.]+)/), mz = up.match(/Z(-?[\d.]+)/);
        if (mx) t.x = parseFloat(mx[1]);
        if (my) t.y = parseFloat(my[1]);
        if (mz) t.z = parseFloat(mz[1]);
        const f = up.match(/F([\d.]+)/);
        this._enqueue(t, "Run", f ? parseFloat(f[1]) : null);
        return ack();
      }
      if (up.startsWith("G91")) { this.abs = false; return ack(); }
      if (up.startsWith("G90")) { this.abs = true; return ack(); }
      if (up.startsWith("G10")) {
        const b = this._base();
        const mx = up.match(/X(-?[\d.]+)/), my = up.match(/Y(-?[\d.]+)/), mz = up.match(/Z(-?[\d.]+)/);
        if (mx) this.wco.x = b.x - parseFloat(mx[1]);
        if (my) this.wco.y = b.y - parseFloat(my[1]);
        if (mz) this.wco.z = b.z - parseFloat(mz[1]);
        return ack();
      }
      if (up.startsWith("G92")) {
        const b = this._base();
        const mx = up.match(/X(-?[\d.]+)/), my = up.match(/Y(-?[\d.]+)/), mz = up.match(/Z(-?[\d.]+)/);
        if (mx) this.wco.x = b.x - parseFloat(mx[1]);
        if (my) this.wco.y = b.y - parseFloat(my[1]);
        if (mz) this.wco.z = b.z - parseFloat(mz[1]);
        return ack();
      }
      const m3 = up.match(/^M3\s*S([\d.]+)/);
      if (m3) { this.spindleOn = true; this.spindle = parseInt(m3[1], 10); return ack(); }
      if (up === "M5") { this.spindleOn = false; return ack(); }
      if (up.startsWith("G4")) return ack();
      return ack();
    }
  }

  /* ------------------------------------------------------------------ */
  /* client                                                              */
  /* ------------------------------------------------------------------ */

  class GrblClient {
    constructor(hooks) {
      this.hooks = hooks || {};
      this.transport = null;
      this.connected = false;
      this.buf = "";
      this.queue = [];
      this.current = null;
      this.writes = Promise.resolve();
      this.poll = null;
      this.status = null;
      this.job = null;
      this.alarm = null;
      this.version = "";
    }

    static serialSupported() {
      return typeof navigator !== "undefined" && !!navigator.serial;
    }

    async connectSerial(baud) {
      if (!GrblClient.serialSupported()) throw new Error("Web Serial is not available in this browser");
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: baud || BAUD });
      await this._attach(new SerialTransport(port));
    }

    async connectDemo() {
      await this._attach(new DemoTransport());
    }

    async _attach(transport) {
      this.transport = transport;
      transport.onData(chunk => this._onData(chunk));
      transport.onClosed = () => {
        if (!this.connected) return;
        this.disconnect();
        if (this.hooks.onError) this.hooks.onError("Serial connection lost");
      };
      await transport.open();
      this.connected = true;
      this.poll = setInterval(() => this.raw("?"), POLL_MS);
      this._emit();
      setTimeout(() => { if (this.connected) this.raw("\r\n\r\n"); }, 150);
    }

    async disconnect() {
      clearInterval(this.poll);
      this.poll = null;
      this.connected = false;
      this.queue = [];
      this.current = null;
      this.job = null;
      const t = this.transport;
      this.transport = null;
      if (t) await t.close();
      this._emit();
    }

    raw(text) {
      if (!this.connected || !this.transport) return Promise.resolve();
      this.writes = this.writes
        .then(() => this.transport.write(text))
        .catch(() => {});
      return this.writes;
    }

    rawBytes(bytes) {
      if (!this.connected || !this.transport) return Promise.resolve();
      const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.writes = this.writes
        .then(() => this.transport.write(arr))
        .catch(() => {});
      return this.writes;
    }

    /* queue one line and wait for ok/error */
    send(text) {
      return new Promise((resolve, reject) => {
        this.queue.push({ text, resolve, reject, meta: null });
        this._pump();
      });
    }

    _pump() {
      if (!this.connected || this.current || !this.queue.length) return;
      const item = this.queue.shift();
      this.current = item;
      this.writes = this.writes
        .then(() => this.transport.write(item.text + "\n"))
        .catch(err => this._finishCurrent(err));
    }

    _finishCurrent(err) {
      const item = this.current;
      this.current = null;
      if (!item) return;
      if (err) { if (item.reject) item.reject(err); }
      else if (item.resolve) item.resolve();

      if (item.meta && item.meta.job && this.job) {
        this.job.acked++;
        this._jobProgress();
      }
      this._pump();
      this._feedJob();
    }

    _onData(chunk) {
      this.buf += chunk;
      let i;
      while ((i = this.buf.search(/[\r\n]/)) >= 0) {
        const line = this.buf.slice(0, i).replace(/[\r\n]/g, "").trim();
        this.buf = this.buf.slice(i + 1).replace(/^[\r\n]+/, "");
        if (line) this._line(line);
      }
    }

    _line(line) {
      if (line[0] === "<") { this._status(line); return; }
      if (this.hooks.onLine) this.hooks.onLine(line);

      if (line.startsWith("ok")) { this._finishCurrent(null); return; }
      if (line.startsWith("error")) {
        this._fail("GRBL error: " + line);
        return;
      }
      if (line.startsWith("ALARM")) {
        this.alarm = line;
        this._fail(line);
        return;
      }
      if (line.startsWith("Grbl ")) { this.version = line; this.alarm = null; this._emit(); return; }
      if (line.startsWith("[")) return;   // $I / settings echoes
    }

    _fail(msg) {
      const item = this.current;
      this.current = null;
      if (this.job) {
        this.job.active = false;
        if (this.hooks.onJob) this.hooks.onJob(this.job, "error");
      }
      if (item && item.reject) item.reject(new Error(msg));
      if (this.hooks.onError) this.hooks.onError(msg);
      this.queue = [];
      this._emit();
      this._pump();
    }

    _status(line) {
      const s = line.replace(/^<|>$/g, "");
      const parts = s.split("|");
      const st = { state: parts[0] || "Unknown", raw: s };
      for (let i = 1; i < parts.length; i++) {
        const p = parts[i];
        const c = p.indexOf(":");
        if (c < 0) continue;
        const k = p.slice(0, c), v = p.slice(c + 1);
        if (k === "MPos" || k === "WPos" || k === "WCO") {
          const n = v.split(",").map(Number);
          st[k] = { x: n[0], y: n[1], z: n[2] };
        } else if (k === "FS") {
          const n = v.split(",").map(Number);
          st.feed = n[0]; st.spindle = n[1];
        } else if (k === "Ov") {
          const n = v.split(",").map(Number);
          st.ov = n;
        } else if (k === "Pn") {
          st.pins = v;
        }
      }
      if (!st.WPos) {
        if (st.MPos && st.WCO) {
          st.WPos = { x: st.MPos.x - st.WCO.x, y: st.MPos.y - st.WCO.y, z: st.MPos.z - st.WCO.z };
        } else if (st.MPos) {
          st.WPos = { ...st.MPos };
        }
      }
      st.connected = true;
      this.status = st;
      if (this.hooks.onStatus) this.hooks.onStatus(st);
      return st;
    }

    _emit() {
      if (this.hooks.onLink) {
        this.hooks.onLink({
          connected: this.connected,
          version: this.version,
          alarm: this.alarm,
          status: this.status
        });
      }
    }

    /* ---------------- job streaming ---------------- */

    startJob(lines, fromLine) {
      if (!this.connected) throw new Error("Not connected");
      const start = Math.max(0, (fromLine || 1) - 1);
      const run = start > 0 ? lines.slice(start) : lines.slice();
      this.job = {
        lines: run, index: 0, total: run.length, acked: 0,
        active: true, paused: false, toolAck: false, toolChange: null,
        startedAt: Date.now(), fromLine: fromLine || 1
      };
      if (this.hooks.onJob) this.hooks.onJob(this.job, "start");
      this._feedJob();
    }

    _feedJob() {
      const j = this.job;
      if (!j || !j.active || j.paused) return;
      while (this.queue.length < JOB_AHEAD && j.index < j.total) {
        const text = j.lines[j.index];
        if (text.indexOf("; >>> TOOL CHANGE") === 0 && !j.toolAck) {
          j.paused = true;
          j.toolChange = text.replace(/^;\s*>>>\s*/, "");
          if (this.hooks.onToolChange) this.hooks.onToolChange(j.toolChange, j);
          return;
        }
        j.index++;
        this.queue.push({ text, meta: { job: true }, resolve: null, reject: null });
      }
      this._pump();
      if (j.acked >= j.total && j.index >= j.total) {
        j.active = false;
        if (this.hooks.onJob) this.hooks.onJob(j, "done");
      }
    }

    _jobProgress() {
      if (this.hooks.onJob) this.hooks.onJob(this.job, "progress");
    }

    pauseJob() {
      if (!this.job || !this.job.active) return;
      this.job.paused = true;
      if (!this.job.toolChange) this.raw("!");
    }

    resumeJob() {
      if (!this.job) return;
      if (this.job.toolChange) {
        this.job.toolAck = true;
        this.job.toolChange = null;
        this.job.paused = false;
        this._feedJob();
        return;
      }
      this.job.paused = false;
      this.raw("~");
      this._feedJob();
    }

    stopJob() {
      this.queue = [];
      this.current = null;
      if (this.job) {
        this.job.active = false;
        if (this.hooks.onJob) this.hooks.onJob(this.job, "stop");
      }
      this.job = null;
      this.raw("\x18");
      this.writes = this.writes.then(() => new Promise(r => setTimeout(r, 40)));
    }

    /* kills motion immediately: clears everything and soft-resets GRBL */
    emergencyStop() {
      this.queue = [];
      this.current = null;
      if (this.job) {
        this.job.active = false;
        if (this.hooks.onJob) this.hooks.onJob(this.job, "stop");
      }
      this.job = null;
      this.rawBytes([0x18]);
      this.writes = this.writes.then(() => new Promise(r => setTimeout(r, 40)));
    }

    /* ---------------- commands ---------------- */

    async home() { return this.send("$H"); }
    async unlock() { return this.send("$X"); }
    async reset() { this.stopJob(); }

    /* touch off on a Z probe plate sitting on the stock */
    async probeZ(plate, feed, depth, safeZ) {
      const p = Math.max(0, plate || 0);
      const f = Math.max(10, feed || 100);
      await this.send("G21");
      await this.send("G90");
      await this.send("G0 Z" + (safeZ || 5));
      await this.send("G38.2 Z-" + Math.abs(depth || 10) + " F" + f);
      await this.send("G10 L20 P1 Z" + p);
      await this.send("G0 Z" + (p + (safeZ || 5)));
    }

    jog(axis, distance, feed) {
      const f = Math.max(1, feed || 500);
      return this.send("$J=G91 G21 " + axis.toUpperCase() + distance.toFixed(3) + " F" + f.toFixed(0));
    }

    zero(axes) {
      const words = (axes || "xy").toLowerCase();
      let cmd = "G10 L20 P1";
      if (words.indexOf("x") >= 0) cmd += " X0";
      if (words.indexOf("y") >= 0) cmd += " Y0";
      if (words.indexOf("z") >= 0) cmd += " Z0";
      return this.send(cmd);
    }

    gotoXY(x, y, feed) {
      return this.send("G90 G0 X" + Number(x).toFixed(3) + " Y" + Number(y).toFixed(3));
    }

    overrideFeed(delta) {
      this.rawBytes([delta > 0 ? 0x91 : delta < 0 ? 0x92 : 0x90]);
    }
  }

  global.CAM = global.CAM || {};
  global.CAM.GrblClient = GrblClient;
  global.CAM.DemoTransport = DemoTransport;
})(window);
