# Penumbra

*Drawing is mostly seeing.* Penumbra is a Windows desktop app (Electron) that reads a reference photo the
way a draughtsman has to — values, light and shadow, edges, big shapes, the direction of the form — and then
shows you, zone by zone, **how that zone would look if you built it with a mechanical pencil**.

No grids. Click any zone: it zooms, and next to the photo you get a physically scaled pencil rendering of that exact
patch, a pass-by-pass build-up (which grade, which angle, how hard), and a plain-language recipe.

## What it does

| View (keys 1–8) | What it shows |
|---|---|
| **Reference** | The photo, untouched. Zoom, pan, click to inspect. |
| **Values** | Light-to-dark only, optionally posterised to 3 / 5 / 7 / 9 values (the classic value scale). |
| **Light & shadow** | Every pixel labelled *highlight · light · halftone · core shadow · reflected light · cast shadow · occlusion shadow*. Click a role to isolate it. An estimated light direction (a draggable sun) feeds the classification. |
| **Edges** | Edge chains weighted by how hard they are — hard/found, soft, lost. |
| **Big shapes** | Block-in masses with straight-edged outlines; each segment is tagged hard / soft / **lost** (two shapes that share a value). |
| **Form flow** | Little combed ticks showing which way strokes should travel to describe the form. |
| **Squint** | The picture with the detail blurred away; optional posterise. |
| **Pencil study** | The whole page rendered in your chosen style. **Zoom in and it re-draws at true scale**, so you see the marks a real 0.5 mm lead would make. |

**Zone inspector** (right panel): reference crop · pencil crop · pass stepper with *Build up* animation ·
actual-size-on-paper preview · role, value (on the 9-step scale), lead grade, lead size, edge, surface, stroke direction,
blending and eraser advice · a **perception check** (the same gray on three backgrounds) and a **gray-card isolate**
(`I`) that hides everything except the zone. The **Zone lab** (`Enter`) is a large photo ↔ pencil wipe comparison.

**Measure tool** (`M`): drag a line — the first is your unit (1.00), every later line is read as a ratio of it plus its angle.
A grid-free way to check proportion and angles.

### Styles — chosen after you load an image, previewed on *your* image

Realism · Hyperrealism · Hatching · Cross-hatching · Stippling · Line & contour · Cartoon · Grotesque.
You set the **lead diameter** (0.3 / 0.5 / 0.7 / 0.9 mm), which **grades you own** (2H, H, HB, B, 2B, 4B),
the **paper size** and **tooth**; passes are planned with exactly that kit.

## Getting the Windows app

The repository builds the `.exe` on GitHub's Windows runners (`.github/workflows/penumbra-windows.yml`).

1. Open the repo's **Actions** tab → *Penumbra — Windows build* → the latest run (or **Run workflow**).
2. Download the **Penumbra-windows** artifact. Inside: `Penumbra-Setup-x.y.z.exe` (installer) and
   `Penumbra-Portable-x.y.z.exe` (no install).
3. The build is unsigned, so Windows SmartScreen will warn once ("More info → Run anyway").

Push a tag such as `penumbra-v0.1.0` and the same files are attached to a GitHub release.

## Running from source

```bash
cd penumbra
npm install
npm start                 # launches Electron
npm run dist              # on Windows: builds installer + portable exe into dist/
```

Any image can also be opened from the command line: `Penumbra.exe photo.jpg` (and "Open with…" works once installed).

### Tests

```bash
npm run test:unit         # analysis engine: blur, edges, light estimate, roles, shapes… (plain Node)
node tests/e2e.mjs        # full UI walk in headless Chromium, screenshots to tests/out/
node tests/edge.mjs       # huge / tiny / transparent / flat / corrupt images, measure tool, light drag…
npm run test:electron     # launches the real Electron app under xvfb (Linux)
```

The browser tests need Playwright's Chromium (`CHROME=/path/to/chrome` if it is not at `/opt/pw-browsers`).
`tests/scene.mjs` renders a ray-traced still life with a *known* light direction so the analysis can be checked
against ground truth.

## How it works

```
src/js/analysis.js   lightness (CIE L*), auto-levels, Sobel/NMS/hysteresis edges + chain tracing, structure-tensor
                     form flow, light-direction estimate, light/shadow roles, marching-squares block-in shapes
src/js/pencil.js     the mechanical-pencil engine (below)
src/js/styles.js     the eight styles: a tone treatment + an ordered list of passes
src/js/knowledge.js  what each role is and how to build it; the recipe text
src/js/viewer.js     pan/zoom canvas, zone, measure tool, light handle
src/js/inspector.js  zone panel, style settings, Learn tab
src/js/main.js       state, loading, views, export, shortcuts
electron/            window, menu, open-with-file, locked-down preload (sandbox on, no Node in the page)
```

**The pencil engine** works in *paper millimetres*, so zooming never changes the physical size of a mark:

* A mechanical pencil lays a line of constant width (the lead diameter). Tone comes from layering.
* A style is a list of passes, each with a cumulative target darkness. For your lead and grades the planner solves
  the stroke coverage so the layered average matches the tone — checked numerically on a gray ramp
  (rendered darkness within ≈0.01–0.05 of target across most of the range for realism/hyperrealism; the very darkest
  tones undershoot by up to ≈0.07, because graphite never quite reaches black).
* Strokes are generated from hashed grid cells in absolute paper coordinates, so any window of the page contains exactly
  the strokes the full page would — the zone preview and the zoomed page agree.
* A smooth blended base (what a tortillon gives you) carries part of the tone; crisp strokes sit on top.
* Graphite sits on paper tooth: darkness is modulated by a multi-scale tooth field, softening as the tone gets heavy.

## Honest limitations

* **Light and shadow roles are a heuristic.** A single photo does not contain enough information to recover real 3-D
  form. Roles come from value bands, local contrast, flatness (cast shadows are flat, core shadows are graded), a
  gradient-vote light estimate, and proximity to the lit area. It is a second opinion for your eye. The Zone tab lets
  you override a role, and you can drag the sun to correct the light direction. It was developed and tested on a
  ray-traced scene with known light and on synthetic images — **not yet on a wide range of real photographs**; expect
  portraits and busy scenes to need the manual overrides more.
* **Grade darkness is a model, not a measurement.** The values for 2H…4B are tuned by eye; brands differ, and so does your hand.
* **The simulation is an illustration, not a prediction.** It shows plausible marks, tone and build-up order — real graphite
  also smears, shines and burnishes.
* **Photos are bad edge teachers**: everything in focus is equally sharp. The edge view says so, and so does the recipe.
* The Windows `.exe` is built by CI. The renderer and the Electron shell were tested on Linux (headless Chromium and
  Electron under Xvfb); the Windows packaging itself can only be verified by the Windows runner.
* Images are analysed at up to 1400 px on the long side; that is plenty for tone and shape, but not for pore-level detail.

## Sources behind the teaching text

* Proko — *Practical Guide to Realistic Shading* (<https://proko.com/880>): the light/shadow vocabulary; reflected light must stay darker than the halftone.
* The Drawing Source — *Value, Light and Form* (<https://www.thedrawingsource.com/light-and-form.html>): light family vs shadow family.
* Illusions Index — *Adelson's checker-shadow illusion* (<https://illusionsindex.org/ir/20-checkershadow>): why a value must not be judged against its surroundings.
* Art Studio Life — *Edges in painting* (<https://artstudiolife.com/edges-in-painting/>): hard, soft, lost and found edges; squinting.
* JetPens — *Pentel leads* (<https://www.jetpens.com/Pentel-Lead/ct/2583>): standard lead sizes (0.2–0.9 mm) and grades (2H, HB, 2B, 4B).

## License

MIT.
