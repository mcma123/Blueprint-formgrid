# SolidCraft: Phase 0 verification report

Verified on 2026-12-22 against the **installed** engine, not just its documentation.

| Item                      | Value                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Engine version (pinned)   | `solidcraft` wheel **0.69.1**, CLI `solidcraft-cli 0.69.1`, engine commit `a8f497e0835858b8fb9c623701bd998514811229`                                               |
| Source checkout inspected | `github.com/tangency-labs/solidcraft` @ `51bcc48861dd4b2bf13cc53073d719ca10f4b1eb` (local, `.vendor/`, git-ignored)                                                |
| Licence                   | Code: **MIT OR Apache-2.0**. Branding: `LICENSE-BRAND` (see below)                                                                                                 |
| Install route used        | `pip install solidcraft==0.69.1` (`uv`). The wheel downloads and caches the native `solidcraft-cli` per version (Windows: `%LOCALAPPDATA%\solidcraft\cli\0.69.1\`) |
| Platform tested           | Windows 11, Intel UHD 620. Linux (VPS target) to be confirmed in CI (`verify:solidcraft`)                                                                          |

## What was verified (with evidence)

| Check                                     | Result              | Evidence                                                                                                                              |
| ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Headless CLI runs                         | PASS                | `solidcraft-cli --version`, `eval`, `run`, `snapshot`, `commands`                                                                     |
| MCP server launches (stdio, `--headless`) | PASS                | `spikes/mcp_probe.py`: `initialize` → protocol `2025-06-18`, serverInfo `solidcraft 0.69.1`                                           |
| The 8 documented MCP tools exist          | PASS                | `find_commands`, `call_command`, `batch`, `measure`, `inspect_design`, `body_topology`, `screenshot`, `skill_reference` (+ `pending`) |
| Full tool list and schemas extracted      | PASS                | 36 tools with `--all-tools` → [`mcp-tools-schemas.json`](mcp-tools-schemas.json)                                                      |
| Command registry and schemas extracted    | PASS                | **1,209 commands** with JSON Schemas → [`commands.json`](commands.json), [`commands-schemas.json`](commands-schemas.json)             |
| Create basic geometry                     | PASS                | `solid.box` via MCP `call_command` and via CLI scripts                                                                                |
| Measure                                   | PASS                | box 10×5×2 → **100.000 mm³** exactly; enclosure → **71,771.490 mm³** = analytic value                                                 |
| Save native design (`.sc`)                | PASS (see issue 1)  | MCP `save` and CLI `--save`                                                                                                           |
| Re-open and modify parametrically         | PASS                | `run --in enclosure.sc --param "length=135 mm"` → bbox 135×80×40, volume 78,701.490 mm³ = analytic                                    |
| Export STEP                               | PASS                | MCP `export {path: *.step}` and CLI `--out *.step`                                                                                    |
| Export GLB / STL                          | PASS (file written) | `--out *.glb`, `--out *.stl`; loading in a browser viewer is checked in Phase 1                                                       |
| Path sandbox                              | PASS                | with `--require-allow-path --allow-path DIR`, export to `C:/Windows/Temp` was **refused**                                             |
| Render preview (PNG)                      | PASS (CPU)          | `snapshot --view iso` with `SOLIDCRAFT_GPU=cpu`                                                                                       |

Re-run it all with `pnpm verify:solidcraft` (`infrastructure/scripts/verify_solidcraft.py`, 14 checks).

## Issues and limitations found

1. **Native save crashed on the GPU path.** `run --save x.sc` exited `0xC0000005` (access violation) on Intel UHD 620 with the Vulkan driver. The `.sc` container renders a preview image. **Workaround (adopted): `SOLIDCRAFT_GPU=cpu`** for every worker. Saving as `.json` (no preview) also works. Production VPS workers have no GPU, so CPU is the default anyway. Not yet reported upstream.
2. **The Python launcher printed nothing under Git Bash** (exit 127). The native `solidcraft-cli.exe` works. Adapters call the native binary directly.
3. The default allowed paths with `--require-allow-path` also include SolidCraft's own recovery folder and a per-process temp folder. The CAD adapter must still run each project in its own working directory and process (ADR-002).
4. MCP over HTTP is **loopback only** and needs a bearer token. That is fine for us: workers talk to a local engine process and nothing is exposed publicly (§21).
5. Holes placed by absolute position do not follow a changed `length` (the enclosure's far holes stay at x = 110 when length becomes 135). The translator must express positions as parameter expressions, or use sketch-driven holes. Tracked for Phase 1.9.
6. Documented, not yet exercised: `drawing.*` (164 commands, incl. SVG/PNG sheet export), assemblies and joints, sheet metal. These are verified in the phase that uses them.

## Web embedding (§8.3): key finding

From `docs/browser-api.md` in the source checkout:

- `?embed=editor` runs the editor without the app bar and **stores nothing in the browser**.
- The host controls it via `frame.contentWindow.solidcraft`, which works **only from the same origin**. There is **no cross-origin postMessage protocol**.
- The host keeps designs itself with the control methods `document.export` (returns `{document_id, name, revision, dirty, format: "json", text}`), `document.saved {revision}` and `document.import {text, name?}` (16 MiB limit).
- `?embed&open=<https url>` is a read-only viewer. The source must allow CORS from the app's origin.

**Consequence:** we self-host the SolidCraft web build under our own origin (for example `/cad/` behind the same reverse proxy). The same-origin requirement replaces message-origin allowlisting (ADR-005). The public image is `ghcr.io/tangency-labs/solidcraft-web` (nginx :8080). Docker is not installed on the dev machine, so running the image is deferred to Phase 1.12.

## Branding licence

Under `LICENSE-BRAND`, the SolidCraft name, logo and icon artwork need written permission to use in another product. FORMGRID's UI must therefore not reuse SolidCraft's interface icons or logo. Referring to the engine by name ("powered by SolidCraft") is allowed. When we self-host the unmodified web app, its branding stays as shipped.

## Files

- `commands.json`: command registry (`solidcraft-cli commands`)
- `commands-schemas.json`: the same with input and output JSON Schemas (`--schemas`)
- `mcp-tools-schemas.json`: MCP `tools/list` with `--all-tools`
- `spikes/mcp_probe.py`: stdlib MCP client used for the checks above
- `../../../packages/cad-adapter/fixtures/reference/*.json`: reference command scripts

## Phase 2 findings (2026-12-23, SolidCraft 0.69.1, verified in tests)

Verified by `packages/cad-adapter/test/modify.integration.test.ts` against the installed engine.

| Capability                     | Commands                                                                                                                                                                                                                                                       | Result                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Edit a saved design in place   | `open`, `set_parameter`                                                                                                                                                                                                                                        | Ø20 → Ø35 shaft: exact analytic volume; hole positions follow parameter expressions   |
| Add features to a saved design | `batch` (validates all steps, rolls back)                                                                                                                                                                                                                      | 4 holes added: exact volume, centres confirmed by `body_topology`                     |
| Remove features                | `timeline.delete {features: [names]}`, then `parameters.delete {name}`                                                                                                                                                                                         | Plate back to 30 000 mm³                                                              |
| Feature ids per step           | `batch` result `results[i].feature` / `.name`                                                                                                                                                                                                                  | Stored per revision as the feature map                                                |
| Material and mass              | `material.assign`, `material.list`; `measure {body}` without `summary`                                                                                                                                                                                         | `mass_g`, `density_g_cm3`, `area_mm2`, `center_of_mass`, `face_types`, edges/vertices |
| Drawings                       | `drawing.create`, `drawing.view.standard`, `drawing.view.edit {visual_style: visible_hidden}`, `drawing.dimension.from_model`, `drawing.view.section`, `drawing.note.add`, `drawing.properties.set`, `drawing.revision.add`, `drawing.check`, `drawing.export` | ISO A3 sheet; SVG/PDF/DXF exported; drawing saved inside the `.sc`                    |
| View layout                    | `drawing.view.inspect` → `boundary_mm`, `choices.scale`                                                                                                                                                                                                        | Used to fit section A–A without overlap                                               |

Behaviour to know:

- **`enabled: false` in `commands --schemas` is often state, not capability.** 110 drawing
  commands report "open a drawing first", 144 sketch commands "no sketch is being edited". Only
  reasons starting "not supported yet (issue …)" mean the build lacks the command. The registry
  (cache file `solidcraft-<v>.commands.v2.json`) now blocks only those; state-dependent commands go
  to the engine, which refuses them itself when the state is wrong.
- **Not supported in 0.69.1:** `drawing.dimension.suggest/tidy/chain`, `drawing.hole_callout`,
  `drawing.centre_line`, `drawing.parts_list`, `drawing.view.pictorial` and more (issue numbers in
  `commands-schemas.json`). Hole positions are therefore given as a note with engine-measured
  centres instead of chained dimensions.
- **Saving to a new path renames the design after the file.** The title block's "Title" reads the
  design name, so the adapter renames the root component after the first save and saves again
  (`CadSession.saveNamed`); the name then survives reopening.
- **SVG text is drawn as outlines.** Each dimension is a `<g data-kind="dimension">`; PDF keeps
  real text by default.
- **Isometric + section on one A3 sheet overlapped** (`drawing.check` → `overlapping_views`). The
  generator places front/side/top only and puts section A–A in the free quadrant.
- `drawing.properties.set` accepts only the design-property keys (`part_number`, `revision`,
  `description`, `organization`, …); unknown keys are refused, not ignored.
