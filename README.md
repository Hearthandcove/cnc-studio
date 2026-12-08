# CNC Studio Lite

A stripped-down, ArtCAM-style 2.5D CAM tool for the **Genmitsu 3018-MX3**.
It covers the two operations that do most of the work on a small router:
**profile** and **area clearance (pocket)**, and posts GRBL G-code tuned to the
machine's limits.

Open `index.html` in a browser. No install, no server, no account.

**Fully offline.** Nothing is fetched at runtime — no CDN, no fonts, no telemetry. Copy the folder
(or `cnc-studio-offline.zip`) to a USB stick and it runs the same with the network unplugged.

**New to it?** Open `kb.html` for the knowledge base and step-by-step instructions,
or `tour.html` for a 35-second animated walkthrough of the whole workflow.

---

## What it does

| | |
|---|---|
| **Vectors** | Draw rectangles, circles, polygons and polylines on the canvas, or import DXF / SVG. Add text from any installed font — letters become closed outlines. |
| **Arrange** | Centre the selection on the 300 × 180 mm bed, group/ungroup vectors, and add a rectangular border at a set gap. All dimensions in millimetres. |
| **Trace image** | Turn a PNG/JPG bitmap into outlines: threshold, smooth, simplify, preview, then add it as a vector. |
| **Profile** | Cut on the outside, inside or centre line of a vector, with tool-radius compensation, multi-depth passes and optional reversed direction. |
| **Area clearance** | Pocket the inside of a closed vector with either **offset (contour-parallel)** rings or a **raster** zig-zag, at your stepover, with an optional finishing pass along the wall. |
| **Tabs & ramping** | Holding tabs leave bridges so the part cannot grab the bit; a ramped entry descends along the first cut instead of plunging. Both are per-operation. |
| **Drilling** | Peck-drills the centres of circular vectors — no need to pocket a hole. |
| **Combine & transform** | Union / subtract / intersect, plus move, scale, rotate, mirror and duplicate in a dialog. |
| **Weld & explode** | Weld merges the selected vectors into one object; explode splits a multi-contour vector back into separate pieces. |
| **Material preview** | A height-map of the cut, shaded by depth, over the toolpath. |
| **Undo & projects** | Undo/redo (Ctrl+Z), and save/open a `.cncproj` file. |
| **Tools & feeds** | A tool library saved in the browser, plus a chip-load calculator that writes the result into the selected operation. |
| **Machine setup** | Read and write GRBL's `$` settings — travel, steps/mm, backlash, homing and limits — with a steps calibration helper. |
| **Preview** | Toolpaths drawn per move, animated simulation, cut length and time estimate. |
| **Controller** | Web Serial link to GRBL: DRO, jog, home, zero, Z-probe touch-off, job streaming with pause/resume/stop, tool-change pauses, "start at line", feed override, console, and a demo machine for trying it without hardware. |
| **E-STOP** | Big red button, always in reach: clears the queue and soft-resets GRBL to stop motion instantly. |
| **Post** | GRBL G-code for the 3018-MX3, feed-clamped to the machine's 800 mm/min default, with bounds and depth warnings. |

Everything is millimetres. Z0 is the **top of the stock**; cuts are negative Z.

---

## Quick start

1. Open `index.html`.
2. Draw a rectangle (press <kbd>R</kbd> and drag) or **Import DXF / SVG**.
3. Click **+ Profile** or **+ Area clearance**.
4. Set tool diameter, total depth, stepdown, feed and plunge.
5. Check the preview, then **G-code** to inspect or **Export G-code** to save a `.nc` file.

The default operation applies to the selected vector, or to every vector if
nothing is selected.

### Controls

| Action | Key / mouse |
|---|---|
| Select | <kbd>V</kbd>, click a vector |
| Move | Drag the vector, or arrow keys (Shift = ×10, step in the Selection panel) |
| Add to selection | Shift-click, or Shift-click in the Vectors list |
| Group / Ungroup | <kbd>Ctrl</kbd>+<kbd>G</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> |
| Rectangle / Circle | <kbd>R</kbd> / <kbd>C</kbd>, drag |
| Polygon / Polyline | <kbd>P</kbd> / <kbd>L</kbd>, click points, <kbd>Enter</kbd> or double-click to close |
| Text | <kbd>T</kbd>, 20 common fonts listed; scan for the rest or load a .ttf/.otf |
| Fit view | <kbd>F</kbd> |
| Pan | middle-drag, or Alt-drag |
| Zoom | wheel |
| Delete vector | <kbd>Delete</kbd> |
| Cancel | <kbd>Esc</kbd> |

---

## Machine control (GRBL)

Click **Control** in the top bar. The panel talks to GRBL over **Web Serial**, the
same way Candle does, without installing anything.

- **Connect…** lists serial ports and opens the link at 115200 baud (Chrome or
  Edge; Web Serial is not available in Firefox or Safari).
- **Demo machine** runs a built-in GRBL emulator so you can try the panel — and
  stream a job — with no hardware attached.
- **Work position** shows live WPos, feed, spindle and override from the status
  stream (`?`, polled 5×/second).
- **Jog** moves by the selected step (0.1 / 1 / 10 mm) at the jog feed using
  `$J=G91`, and the buttons disable while a job is running.
- **Home** (`$H`), **Zero XY / Zero Z** (`G10 L20 P1`), **Unlock** (`$X`) and
  **Reset** (soft reset, `Ctrl-X`).
- **Send job** streams the current toolpaths line by line, waiting for `ok`
  before each line, and shows progress, line count and elapsed time.
- **Pause** sends a feed hold (`!`), **Resume** sends `~`, **Stop** sends a soft
  reset and clears the queue.
- **Feed override** uses the real-time override bytes (90/91/92), shown live in
  the status line.
- **Console** sends raw commands: `$H`, `$$`, `$J=G91 X10 F500`, `G0 X0 Y0`, `?`.
- **Self-test** runs sixteen checks — serial support, link, firmware, settings, alarms, limit pins, a 1 mm jog,
  the streaming handshake and the spindle signal — and prints the fix for anything that fails. It works even
  when the machine will not connect, so the first failure tells you where to look.

### Before you send

1. Connect, then jog and zero so the work origin is where the job expects it.
2. Confirm the correct post-processor output with **G-code** first.
3. Keep a hand on **Stop** for the first run, and air-cut with Z0 above the stock.

Sending moves the machine. The confirm dialog before a job is deliberate.

### Web Serial notes

- The page must be a secure context; `file://` works in Chrome/Edge, but if the
  browser blocks it, serve the folder over `http://localhost`.
- `navigator.serial` is Chromium-only. The app detects this and points you at the
  demo instead.
- GRBL's serial buffer is fed with send-and-wait-for-`ok` flow control (a few
  lines ahead). That is slightly slower than Candle's character counting but
  cannot overrun the buffer, and it is more than fast enough at 115200 baud.

## Operation parameters

### Profile
- **Side** – `Outside` keeps the part (tool outside the line), `Inside` keeps the
  hole/part size with the tool on the material side, `On line` cuts on the vector.
- **Depth** – total depth below the stock top. For a through cut use stock
  thickness + 0.2 mm.
- **Stepdown** – depth per pass. The last pass is always exactly at `Depth`.

### Area clearance
- **Strategy** – `Offset` produces concentric rings from the boundary inwards
  (ArtCAM's contour-parallel style); `Raster` produces zig-zag rows at the
  chosen angle.
- **Stepover %** – percent of tool diameter between passes. 40 % is a good
  starting point for wood; keep it at or below 50 % so the tool covers the
  floor cleanly.
- **Finish** – adds a final pass along the wall (offset) or a boundary cleanup
  contour (raster).

### Shared
- **Tool ⌀ / Type** – 2D offsets use the radius only; `Flat`/`Ball` is carried
  into the G-code comment.
- **Feed / Plunge** – cutting and plunging feed in mm/min. Plunge should be
  roughly 20–25 % of feed.
- **Spindle** – informational for the 3018-MX3's manual 775 spindle; the post
  emits `M3 S<rpm/10>` (0–1000) because GRBL's `$30` is normally 1000.

---

## 3018-MX3 notes

| Item | Value |
|---|---|
| Work area | 300 × 180 × 45 mm |
| Spindle | 775 motor, ~10,000 rpm, manual speed dial |
| Control | GRBL 1.1 (Candle, UGS, etc.) |
| Default max feed | 800 mm/min (`$110`, `$111`) |
| Rapid | 3000 mm/min (GRBL default is higher; the post stays conservative) |

The default tool is a **2 mm flat**. Starting feeds for wood at ~10,000 rpm with a
2-flute bit (a 3.175 mm bit can run at the top of each range):

| Material | Feed | Plunge | Depth/pass |
|---|---|---|---|
| Pine / cedar | 700–800 | 150 | 1.0 mm |
| Plywood / MDF | 600–800 | 120–150 | 0.8–1.0 mm |
| Hardwood | 450–650 | 100 | 0.5 mm |

The post clamps any feed above the **Max feed** value in the Machine panel and
prints a warning in the G-code and the status bar. If you raise GRBL `$110` /
`$111`, raise the value here to match.

The G-code includes a soft-limit check against the 300 × 180 mm envelope and a
depth check against 45 mm. It does **not** know where your clamps are.

---

## G-code structure

```
G21 G90 G17 G94
G0 Z5
M5
; move to job centre before cutting
G0 X85 Y60
; --- Op header + tool comment ---
M3 S1000 ; spindle 10000 rpm (set the dial)
G4 P2
G0 X.. Y..
G0 Z1
G1 Z-1 F150          ; plunge
G1 X.. Y.. F700      ; cut
...
G0 Z5
M5
```

- Before the first cut the post parks the tool at the **job centre** — the middle of everything
  the job machines — at safe Z. Change this with **Start position** in the Machine panel
  (job centre, first cut point, or work origin).

- Absolute millimetres, XY plane, feed per minute — standard GRBL.
- Rapids stay at or above the clearance plane; plunges are always at the plunge
  feed.
- Pocket links stay down at cut depth only when the straight line between
  passes stays inside the pocket; otherwise the tool retracts first.

---

## Files

```
cnc-studio/
  index.html          app shell
  kb.html             knowledge base + step-by-step guide (searchable, printable)
  tour.html           animated walkthrough of the complete workflow
  styles.css
  js/geometry.js      polygon maths, offsetting, pocket/raster toolpaths
  js/gcode.js         GRBL post, stats, warnings, validator
  js/text.js          font loading and text-to-outline conversion
  js/grbl.js          serial transport, GRBL protocol, job streaming, demo machine
  js/controller.js    control panel UI (DRO, jog, zero, send, console)
  js/diagnose.js      self-test: 16 checks with fixes and a copyable report
  js/app.js           canvas UI, DXF/SVG import, simulation, text dialog
  js/trace.js         bitmap tracer (image tool and the text fallback)
  fonts/              ten bundled OFL fonts, fonts.css and licences
  vendor/clipper.js   polygon clipping/offsetting (MIT, Angus Johnson / clipper-lib)
  vendor/opentype.min.js  font parser (MIT, opentype.js)
  selftest.html       26 automated geometry, G-code and protocol checks
```

Run `selftest.html` in the same browser to confirm the maths after any change.
The controller checks run against the demo transport, so they need no hardware.

The **?** button in the app's top bar opens the knowledge base.

## Limitations (by design, for now)

- No tabs, ramps, lead-in/lead-out or tool changes — every pass plunges
  vertically at the plunge feed.
- One tool per operation; no tool library.
- 2.5D only: no V-carving, no 3D relief, no tapered tools.
- DXF: `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, 2D `POLYLINE`. Bulges are
  ignored; `SPLINE`/`ELLIPSE` are skipped.
- SVG: shapes and paths are sampled into polylines. Transforms are applied via
  the browser's CTM, but text and clipping paths are not imported.
- No stock/removal simulation — the preview shows the toolpath, not the
  resulting part.
- Controller: send/ok flow control (no character counting), no SD-card jobs, no
  tool-length probing or firmware flashing.

Always run a new job in the air (Z0 above the stock) first, then cut a test
piece in scrap before committing material.
