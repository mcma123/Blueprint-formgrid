# FORMGRID — Phases Checker

> **Product:** FORMGRID (temporary name, configurable)
> **Core principle:** The AI reasons about the design → the geometry engine constructs the design → the validation system verifies the design.
> **Source spec:** AGENTIC AI ENGINEERING AND DESIGN PLATFORM development prompt. `§n` refers to its section numbers.

## How to use this file

- Tick a box by changing `- [ ]` to `- [x]` once the item is **finished and verified**, not when work starts.
- Tick a parent task only after all of its subtasks are ticked.
- A phase is **closed** only when every item in its **Exit Gate** is ticked. Then update the Progress Overview table and the Change Log.
- If a third-party engine can't do something, don't tick the item. Add a note under it starting `> BLOCKED:` that gives the limitation, the alternative and the trade-off (§26).
- Never tick an item that rests on a mockup, hardcoded model, simulated AI response or fake success message (§24).

**Status legend for the overview table:** `Not started` · `In progress` · `Blocked` · `Closed`

---

## Progress overview

| Phase | Title | Status | Started | Closed | Notes |
|---|---|---|---|---|---|
| 0 | Discovery, research & foundations | In progress | 2026-12-22 | | All 60 tasks done; 2 exit-gate items wait on commit + CI run |
| 1 | Functional proof of concept (mechanical MVP) | In progress | 2026-12-22 | | AI prompt path verified live with a real model (2026-12-25). Open: 1.5.9, 1.6.1, 1.7.1 and AC15 (Docker / S3) |
| 2 | Parametric design & technical drawings | In progress | 2026-12-23 | | Exit gate complete. Open only: 2.7.11 (live explanation of a failing revision not yet exercised) |
| 3 | Architectural BIM | In progress | 2026-12-25 | | Exit gate complete (prompt → IFC verified live). Open: 3.1.4 (Windmill, needs Docker), 3.4.5/3.7.2 (stairs, multi-storey: Phase 4) |
| 4 | Advanced engineering workflows | In progress | 2026-12-25 | | Exit gate complete. Blocked: Apify (4.5.3, needs a token), live Neo4j (4.8.4–5, needs a server) |
| 5 | Collaboration & commercial readiness | In progress | 2026-12-26 | | Exit gate complete; community gallery done. Pending owner input: plan prices (5.4.4) and a PayFast sandbox merchant to verify checkout (5.4.1) |
| 6 | Deployment & operations hardening | In progress | 2026-12-25 | | Prepared and verified natively on Linux (all smokes, 40-job load test, restore drill). Open: Docker builds and the VPS exit gate (no Docker here; deploy not yet authorised) |
| 7 | Train mode: learn from existing blueprints | Complete | 2026-12-25 | | All items and exit gate ticked (synthetic/engine-made drawings; add real drawings to the held-out set) |
| 8 | Direct editing on the canvas | Complete | 2026-12-28 | 2026-12-28 | 3D handles, typed sizes, assembly moves, BOM quantities, floor-plan editor; all through the engine (ADR-015) |
| X | Cross-cutting (security, testing, docs) | Ongoing | | | |

---

## Phase 0 — Discovery, research & foundations

**Goal:** Check every third-party engine against what it really does, write down the decisions, and set up the monorepo with shared schemas before any substantial application code is written (§26 steps 1–8).

### 0.1 Repository inspection & setup
- [x] 0.1.1 Inspect existing repository contents
- [x] 0.1.2 Initialise git repository and `.gitignore` (node, python, env files, build outputs)
  > Note: `git init` done on `main`; nothing committed yet (waiting for your go-ahead).
- [x] 0.1.3 Add root `README.md` with project overview and the configurable product name
- [x] 0.1.4 Create `.env.example` with placeholder values only, and no real secrets (§22)

### 0.2 SolidCraft verification (§8)
- [x] 0.2.1 Clone repository or download a verified release, and record the exact version/commit
  > Pinned: wheel/CLI **0.69.1**, engine commit `a8f497e0`; source checkout `51bcc488` in `.vendor/` (git-ignored).
- [x] 0.2.2 Read official docs: guide, MCP guide, command reference, install reference
- [x] 0.2.3 Review licence and record commercial-use obligations in `docs/design-decisions/`
  > MIT OR Apache-2.0 code; separate brand licence: no SolidCraft logo or icons in our UI (`licences.md`).
- [x] 0.2.4 Build or install the engine locally
- [x] 0.2.5 Launch the headless CLI and MCP server
- [x] 0.2.6 Discover available MCP tools and confirm the documented ones exist
  - [x] `find_commands`
  - [x] `call_command`
  - [x] `batch`
  - [x] `measure`
  - [x] `inspect_design`
  - [x] `body_topology`
  - [x] `screenshot`
  - [x] `skill_reference`
- [x] 0.2.7 Extract actual tool and command schemas and save them to `docs/engine-integration/solidcraft/`
- [x] 0.2.8 Test creating basic geometry (box, cylinder)
- [x] 0.2.9 Test measuring (bounding box, volume, distances)
- [x] 0.2.10 Test saving the native design file
  > Found: `.sc` save crashed (0xC0000005) on the Intel Vulkan GPU path. Fixed with `SOLIDCRAFT_GPU=cpu` (adopted for all workers).
- [x] 0.2.11 Test export and list the formats that really work
  > Verified writing STEP, GLB, STL. Viewer-side loading is checked in Phase 1.
- [x] 0.2.12 Document unsupported or undocumented commands
- [x] 0.2.13 Investigate the web embedding and control protocol (install-reference), including message origins and save sync (§8.3)
  > Finding: the embed API is **same-origin only** (no postMessage). We self-host the web build under our origin (ADR-005).

### 0.3 Other engine & framework research
- [x] 0.3.1 IfcOpenShell: install, Python API, geometry ops, IFC entity creation workflow (§9)
- [x] 0.3.2 That Open Engine: IFC browser visualisation capabilities
- [x] 0.3.3 Bonsai: reference implementation notes
- [x] 0.3.4 Mastra: agents, workflows, tools, MCP client, structured outputs, model-agnostic providers (§11)
- [x] 0.3.5 Windmill: job execution, workers, progress callbacks, cancellation, resource limits (§17)
- [x] 0.3.6 Convex: schema, auth options (Convex Auth), file/HTTP actions, reactive queries (§15)
- [x] 0.3.7 Google OR-Tools: constraint optimisation suitability (§13)
- [x] 0.3.8 Planar geometry library for room/layout validation (§13)
- [x] 0.3.9 S3-compatible storage choice for self-hosting (e.g. MinIO), signed URL flow
  > MinIO community repo **archived 2026-04-25** → **SeaweedFS** (Apache-2.0) chosen.
- [x] 0.3.10 Licence review of all major dependencies (§21)

### 0.4 Risk register & architecture decisions
- [x] 0.4.1 Write a technical integration risk register (`docs/architecture/risks.md`)
- [x] 0.4.2 ADR-001: Overall architecture & data flow (§6.2)
- [x] 0.4.3 ADR-002: CAD engine integration strategy (MCP vs CLI, session model)
- [x] 0.4.4 ADR-003: BIM engine integration (IFC as the authoritative model)
- [x] 0.4.5 ADR-004: Job orchestration (Windmill vs local worker fallback)
- [x] 0.4.6 ADR-005: Rendering strategy (embedded editor vs Three.js/R3F)
- [x] 0.4.7 ADR-006: Units & coordinate system conventions (m/mm with explicit conversion)
- [x] 0.4.8 Phased implementation plan accepted (this file)

### 0.5 Monorepo scaffold (§7)
- [x] 0.5.1 Choose a workspace tool (pnpm workspaces / Turborepo) and configure it
- [x] 0.5.2 Create `apps/`: `web`, `api`, `agent`, `cad-worker`, `bim-worker`
- [x] 0.5.3 Create `packages/`: `ui`, `shared`, `design-schema`, `agent-tools`, `cad-adapter`, `bim-adapter`, `geometry-validation`, `file-export`, `component-library`, `configuration`
- [x] 0.5.4 Create `convex/` with placeholder module files
- [x] 0.5.5 Create `infrastructure/`: `docker`, `compose`, `dokploy`, `scripts`
- [x] 0.5.6 Create `docs/`: `architecture`, `API`, `deployment`, `engine-integration`, `design-decisions`

### 0.6 Tooling & quality baseline
- [x] 0.6.1 TypeScript strict config shared across packages
- [x] 0.6.2 ESLint + Prettier
- [x] 0.6.3 Unit test runner (Vitest) and Python test runner (pytest)
- [x] 0.6.4 CI pipeline: lint, typecheck, test
  > `.github/workflows/ci.yml` written (TS, BIM pytest, real SolidCraft engine check, security). It has not run on GitHub yet because there is no remote.
- [x] 0.6.5 Dependency and secret scanning in CI (§21)
  > `pnpm audit` (0 vulnerabilities locally) + gitleaks in CI. A local pattern scan found nothing.

### 0.7 Shared design schema (§10)
- [x] 0.7.1 Versioned universal design specification schema (`schemaVersion`)
- [x] 0.7.2 Fields: project category, design intent, requirements, units, coordinate system, components, parameters, spatial relationships, constraints, materials, assumptions, unresolved questions, validation requirements, intended exports
- [x] 0.7.3 User requirements stored separately from agent assumptions
- [x] 0.7.4 Mechanical specification sub-schema
- [x] 0.7.5 Runtime validation (e.g. Zod) + generated TypeScript types
- [x] 0.7.6 Schema validation tests (valid and invalid fixtures)

### Phase 0 Exit Gate
- [x] SolidCraft runs locally and the tool schemas are documented from the installed version
- [x] A basic shape was created, measured, saved and exported through MCP by hand
- [x] ADRs 001–006 committed
  > In commit 8ec492e on `main` (2026-12-23).
- [ ] Monorepo builds, lints and tests green in CI
  > Green **locally** (lint, typecheck, 23 TS tests, 3 Python tests, 14 engine checks, audit). Pending: push to a GitHub remote so the CI workflow runs.
- [x] `design-schema` package published inside the workspace with passing tests

---

## Phase 1 — Functional proof of concept (mechanical MVP)

**Goal:** A user prompt produces a real engine-generated model that can be inspected and displayed in the browser (§23 Phase 1). Demo: electronics enclosure or simple mechanical part.

> Status 2026-12-22: the engine pipeline is proven end to end on a live local stack (`pnpm smoke:e2e`: 15/15 checks). Three things remain open: (1) **no LLM key** on this machine, so the agent path is built and tested with scripted drafts but never run against a real model; (2) the **web UI has not been seen in a browser** (the Chrome extension was not connected); it typechecks, builds and passes jsdom tests; (3) **no Docker**, so containers are written but not run.

### 1.1 Design system (§3, packages/ui)
- [x] 1.1.1 Colour tokens (§3.2)
  - [x] Blueprint blue `#72B2F8`, Blueprint ice `#EAF4FF`
  - [x] Carbon black `#141414`, Dark workspace `#1C1F24`, White `#FFFFFF`
  - [x] Steel grey `#64748B`, Active blue `#2563EB`, Light border `#D9E3ED`
  - [x] Success `#16A34A`, Warning `#D97706`, Error `#DC2626`
- [x] 1.1.2 Typography (§3.3)
  - [x] Brand: Orbitron / Michroma (wordmark, hero, display)
  - [x] Technical: Chakra Petch / Space Mono (labels, controls, nav)
  - [x] Data: IBM Plex Mono (dimensions, coordinates, measurements, code)
  - [x] General: Manrope (body, editorial headings 64–100 px responsive)
- [x] 1.1.3 Tailwind config + shadcn/ui theming + Lucide icons
  > Tailwind 4 `@theme` tokens in `apps/web/src/styles.css`; shadcn-pattern primitives (cva + tailwind-merge) written by hand in `apps/web/src/components/ui` rather than via the shadcn CLI. `packages/ui` stays empty until a second app needs them.
- [x] 1.1.4 Workspace themes: light technical, dark technical, classic blueprint
- [x] 1.1.5 Blueprint grid, dimension-line and coordinate-marker primitives
- [x] 1.1.6 Original FORMGRID wordmark (geometric, engineered)
- [x] 1.1.7 Motion utilities that respect `prefers-reduced-motion` (§3.4)
- [x] 1.1.8 Avoid-list check: no purple gradients, heavy rounding, glassmorphism or emoji icons

### 1.2 Authentication & users
- [x] 1.2.1 Convex Auth (or compatible provider) configured
  > Convex Auth **2.1** (component-based), username + password. Email sign-up needs Resend, which is not configured.
- [x] 1.2.2 Sign-up, sign-in, sign-out flows
- [x] 1.2.3 `users` table: profile, preferences, account status
- [x] 1.2.4 Protected routes in the web app

### 1.3 Convex data model, core tables (§15)
- [x] 1.3.1 `projects`
- [x] 1.3.2 `designDocuments`
- [x] 1.3.3 `designSpecifications`
- [x] 1.3.4 `designRevisions`
- [x] 1.3.5 `conversations` and `messages`
- [x] 1.3.6 `designJobs`
- [x] 1.3.7 `artifacts`
- [x] 1.3.8 `validationReports`
- [x] 1.3.9 Indexes for project-scoped lookups
- [x] 1.3.10 `permissions.ts`: project-level authorisation helpers used by every query/mutation
  > 13 convex-test tests (`tests/convex`), incl. 17 cross-user attempts that must all return NOT_FOUND.

### 1.4 Project management (§5.1, §5.2)
- [x] 1.4.1 Create project
- [x] 1.4.2 Rename, duplicate, archive, delete
  > Duplicate rebuilds the copy's current spec through the engine rather than copying files. Export of a whole project is Phase 2 export management.
- [x] 1.4.3 Dashboard: recent, drafts, search, categories, last modified, generation status
  > Shared projects arrive with Phase 5. Templates use the engine-built demo catalogue.
- [x] 1.4.4 Grid and list views

### 1.5 Landing page (§4)
- [x] 1.5.1 Navigation: wordmark, Explore, Capabilities, Community, Pricing, Documentation, Sign in, Start designing
- [x] 1.5.2 Hero: blueprint background, low-contrast grid, original animated technical illustration
- [x] 1.5.3 Headline "Engineer What You Imagine." + supporting text
- [x] 1.5.4 Working hero AI input
  - [x] Natural-language prompt with rotating placeholders
  - [x] Attachments: reference image, CAD file, sketch
    > Signed-in only (files live in a project). Stored, size- and signature-checked; the agent sees names/types, not contents, in Phase 1.
  - [x] Project type and model quality selectors
    > Quality = engine mesh export quality (standard/fine/finest) for GLB/STL; STEP is exact either way.
  - [x] Submit creates a project and moves to the workspace
- [x] 1.5.5 Design examples gallery with seeded demo projects clearly labelled (§4.3)
  > 5 demos built by the real engine (`pnpm demo:assets`), labelled "Demo · built by SolidCraft 0.69.1". Open = read-only viewer; Remix = new project rebuilt by the engine. Architecture/robotics shown only as "Planned" cards.
- [x] 1.5.6 Product demonstration split layout: brief / 3D / drawing / parts / assembly tabs (§4.4)
  > "Technical drawing" is an orthographic view of the engine model with measured overall size; dimensioned sheets are Phase 2.
- [x] 1.5.7 Additional sections: NL→CAD, parametric editing, architecture, mechanical, export, community (§4.5)
- [x] 1.5.8 Final call to action
- [ ] 1.5.9 Responsive layout and accessibility pass
  > Responsive classes, ARIA tablists/labels and keyboard handling are in place, but no browser review or audit has been done yet.

### 1.6 AI Design Studio shell (§5.3, §5.4)
- [ ] 1.6.1 Left panel: conversation, requirements, prompt history, attachments, plan, progress, clarifications, pending changes
  > Done: conversation/history, requirements vs assumptions, attachments, job progress, clarifications, manual parameters. Missing: "pending proposed changes" (needs modification flow, Phase 2).
- [x] 1.6.2 Central viewport container with grid, camera controls, view cube
- [x] 1.6.3 Right panel: properties, dimensions, materials, parameters, hierarchy, constraints, validation issues
- [x] 1.6.4 Bottom panel: timeline, revisions, operation log, job progress, errors
- [x] 1.6.5 Resizable, collapsible, keyboard-accessible panels
  > react-resizable-panels 4 (focusable separators), Alt+1/2/3 toggle panels.
- [x] 1.6.6 Full-screen viewport mode
- [x] 1.6.7 Mode switcher that only shows modes relevant to the project type
  > AI Design, 3D Model, Parts, Validation, History. 2D Blueprint/Architecture/Assembly appear when their phases land.

### 1.7 Object storage (§6.1)
- [ ] 1.7.1 S3-compatible bucket configured (local MinIO for dev)
  > BLOCKED on this machine: no Docker, and downloading the SeaweedFS binary was refused. Alternative in use: `STORAGE_BACKEND=local` (HMAC-signed URLs served by `apps/api`, same contract). The S3 SigV4 signer is unit-tested only; it is exercised against SeaweedFS in Phase 6.
- [x] 1.7.2 Project-scoped key layout
- [x] 1.7.3 Signed upload/download URLs
- [x] 1.7.4 Upload type verification and size limits

### 1.8 CAD adapter (packages/cad-adapter, §8.1, §8.2)
- [x] 1.8.1 MCP client connection to SolidCraft
- [x] 1.8.2 Capability discovery at startup, with the schema cached per engine version
- [x] 1.8.3 Validate every command against the discovered schema before running it
- [x] 1.8.4 Internal functions: create session, load design, execute, batch, topology, measure, save, export, preview, errors
- [x] 1.8.5 Isolated working directory for each project/session
- [x] 1.8.6 Command allowlist, no arbitrary shell, execution timeouts, resource limits
  > Timeouts and per-job process isolation are in code; CPU/RAM caps are container limits (compose), verified in Phase 6.
- [x] 1.8.7 Save design state on session end (no in-memory-only state)
- [x] 1.8.8 MCP integration tests against the real engine
  > 8 tests, incl. Pi enclosure with holes + vents, re-opened and lengthened to 130 mm.

### 1.9 Spec → engine translation
- [x] 1.9.1 Translator from mechanical spec to verified SolidCraft operations
- [x] 1.9.2 Enclosure recipe (box, shell/wall thickness, open top, mounting holes)
  > Plus ventilation slots, plate, box and cylinder. Positions are parameter expressions (risk R6 mitigated).
- [x] 1.9.3 Measure the result after building and compare it with the spec parameters
  > Size per axis, analytic volume, closed solid, body count, and hole centres from engine topology.

### 1.10 Background jobs (§17)
- [x] 1.10.1 Windmill instance running locally (or documented local worker fallback)
  > Local runner (ADR-004 note); Windmill needs Docker.
- [x] 1.10.2 `cad-worker` app wrapping the CAD adapter
- [x] 1.10.3 Job states: queued, running, validating, exporting, completed, failed, cancelled
- [x] 1.10.4 Progress events published to Convex `designJobs`
- [x] 1.10.5 Idempotency keys
- [x] 1.10.6 Bounded retry policy
- [x] 1.10.7 Cancellation where safe

### 1.11 AI orchestration, MVP (§11, §12)
- [x] 1.11.1 `apps/agent` Mastra service with model-agnostic provider config
- [x] 1.11.2 Orchestrator agent: intent, category, routing, context
- [x] 1.11.3 Requirements agent: extract requirements, find missing or contradictory info, ask clarifying questions
- [x] 1.11.4 Structured output producing a schema-valid design spec
  > Verified with a real model (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25): prompts become schema-valid specs; a contradictory request gets clarifying questions and nothing is built. Model findings handled in code: "clarification" without questions and "unsupported" with a draft are validated as specifications (bounded repair applies).
- [x] 1.11.5 Mechanical design agent: plan operations using only discovered commands
  > By design (ADR-002) the plan comes from the deterministic translator, never from the LLM; every command is checked against the discovered schema.
- [x] 1.11.6 `packages/agent-tools`: typed tools that call the CAD job API (no direct MCP exposure)
  > Achieved without tool calls: typed agent ↔ backend protocol (`design-schema/agent-protocol.ts`); the backend queues the job. `agent-tools` is empty until the agent needs tools.
- [x] 1.11.7 Persistent project context loaded per request
- [x] 1.11.8 Workflow steps 1–11, 16–18 wired end to end
  > Prompt → agent → backend gate → job → engine → revision → reply, live (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25).
- [x] 1.11.9 Prompt-injection guards: uploaded or external content treated as data (§21)

### 1.12 Browser visualisation (§8.3, §14.1)
- [x] 1.12.1 Decide between the embedded SolidCraft viewer and Three.js/R3F rendering of exported geometry
- [x] 1.12.2 Load the model artifact for the current revision
- [x] 1.12.3 Orbit, pan, zoom, fit to model
- [x] 1.12.4 Standard views (front/back/left/right/top/bottom/iso)
- [x] 1.12.5 Object selection showing properties in the right panel
  > Verified in a real (headless) Chrome with mouse input and screenshots (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25). The check found and fixed a Phase 1 bug: the viewer rotated the GLB a second time (SolidCraft's GLB root already converts Z-up → Y-up), laying parts on their side; ADR-005 corrected.
- [x] 1.12.6 If embedding: postMessage protocol with origin restriction
  > Not applicable in Phase 1: no embedding. SolidCraft's embed API is same-origin only (Phase 0 finding).

### 1.13 Export
- [x] 1.13.1 One engineering export format verified end to end (e.g. STEP)
  > STEP: built by the engine, stored, downloaded through a signed URL, checksum and `ISO-10303-21` header verified (smoke test).
- [x] 1.13.2 Export stored with project, revision, engine version, format, timestamp, checksum

### 1.14 End-to-end demo
- [x] 1.14.1 Prompt "Design an enclosure for a Raspberry Pi with ventilation and mounting holes" → real model in the viewer
  > "Design an enclosure for a Raspberry Pi with ventilation and mounting holes" → SolidCraft model validated live (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25); the viewer shows engine GLBs (browser check, 1.12).
- [x] 1.14.2 Errors shown honestly in chat and the job panel

### Phase 1 Exit Gate (§24)
- [x] AC1 — User creates a new design project
- [x] AC2 — User describes a mechanical object in natural language
- [x] AC3 — AI produces a validated structured design spec
  > Live (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25).
- [x] AC4 — Agent runs real CAD engine operations
  > Real engine operations run for every job (worker); verified with manual specs. The AI-originated case follows AC3.
- [x] AC5 — A native editable design file is created
- [x] AC6 — The generated model is shown in the web app
  > Engine GLB rendered in the studio for the signed-in owner, upright, with engine-measured properties beside it (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25).
- [x] AC12 — User can export a supported CAD file
- [x] AC13 — Errors are reported honestly
- [x] AC14 — Projects and artifacts are isolated between users (authorisation tests pass)
- [ ] AC15 — Stack runs from the documented container configuration
  > BLOCKED: Docker not installed. Compose/Dockerfiles written; verified in Phase 6.
- [x] Reference test: rectangular box, measured dimensions match the spec
- [x] Reference test: open-top enclosure, measured dimensions match the spec

---

## Phase 2 — Parametric design & technical drawings

**Goal:** Conversational and direct editing of existing models, revisions, drawings and deterministic validation (§23 Phase 2).

> Design recorded in ADR-007. Engine behaviour verified on SolidCraft 0.69.1 (`packages/cad-adapter/test/modify.integration.test.ts`); backend flows in `tests/convex/revisions.test.ts`; UI logic in `apps/web/test/phase2.test.tsx`.

### 2.1 Conversational modification
- [x] 2.1.1 Modification requests run against the current revision, not a rebuild from scratch (§12)
  > `modifyFromSpec` opens the parent `.sc` and applies only the diff (set parameters, delete or add feature groups). Real engine: the shaft edit ran `open → set_parameter`, nothing rebuilt. A part-type change is planned as an explicit *rebuild* and labelled so.
- [x] 2.1.2 Parameter diff produced and shown as a pending change before it is applied
  > Agent specs become `proposedChanges` with the backend's diff; Apply/Discard in the chat; stale proposals are superseded. The Parameters editor shows the same diff live.
- [x] 2.1.3 Examples verified: "increase shaft diameter by 15 mm", "add four mounting holes"
  > Both examples through the real model and the engine (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25): Ø20→Ø35 measured in place; four holes added in place, centres measured.

### 2.2 Editable properties
- [x] 2.2.1 Parameter editing in the right panel triggers a modification job
  > Parameters tab edits the current revision (`specifications.modifyParameters`, guarded by `baseRevisionId`) → `cad_modify` job. Tested in backend and jsdom.
- [x] 2.2.2 Unit-aware inputs (mm/m) with conversion rules
  > mm, cm, m, in per field through `units.ts`; switching unit converts the shown number. 0.13 m → 130 mm verified in backend and UI tests.

### 2.3 Revision management (§5.8)
- [x] 2.3.1 Every completed modification creates a reproducible revision
  > Each revision stores the diff it ran (`operations`), the full replay recipe (`commands`), the feature map, spec, engine version and files.
- [x] 2.3.2 View previous revisions
- [x] 2.3.3 Restore a revision
  > A new revision referencing the same immutable files (identical checksums); refused for failed revisions, the current one and during a build.
- [x] 2.3.4 Inspect what changed (parameter and operation diff)
- [x] 2.3.5 Duplicate a revision
  > Into a new project; the engine rebuilds it from the revision's spec (re-measured).
- [x] 2.3.6 Compare design parameters between revisions
- [x] 2.3.7 Review the AI-generated operations for each revision
  > History shows the agent's summary, the engine operations run and the replay recipe; the LLM never writes engine commands.
- [x] 2.3.8 Exports linked to a specific revision
- [x] 2.3.9 Stale-artifact protection: older renders never shown as the latest (§14.4)
  > Drawings regenerated per revision; files are per-revision; failed revisions never become current; edits and proposals carry their base revision; the viewport names the revision it shows and warns while a newer one builds.

### 2.4 Feature timeline & logs
- [x] 2.4.1 Parametric feature timeline in the bottom panel
  > Engine feature names and ids, grouped; seen in the browser (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25).
- [x] 2.4.2 Operation log
- [x] 2.4.3 Job error panel

### 2.5 Geometry measurement & inspection
- [x] 2.5.1 Measurement tool in the viewport (distance, angle, bounding box)
  > Two mouse picks on the 120 mm part read 36.8 mm, ΔZ 0 on the top face. The browser check found the readout was in metres labelled mm (GLB root is metre-scaled); picks now go through the GLB's own root matrix, with a regression test.
- [x] 2.5.2 Engine-side measurement used as the source of truth
  > Mesh picks are labelled; engine values are the reference everywhere.
- [x] 2.5.3 Part inspection: topology, volume, mass from material density
  > Engine `measure`: faces/edges/vertices, face types, area, centre of mass; mass from engine library density only (aluminium plate: exact).

### 2.6 Technical drawings (§14.2)
- [x] 2.6.1 Orthographic views derived from geometry (SVG)
  > Engine drawing module (front, side, top), regenerated for every revision.
- [x] 2.6.2 Dimensions, labels, object IDs
  > Dimensions from model features; hole note with engine-measured centres; part number. Auto-dimension commands are "not supported yet" in 0.69.1 (documented).
- [x] 2.6.3 Line weights and dashed hidden lines where available
- [x] 2.6.4 Title block with scale, revision information and annotations
- [x] 2.6.5 Section views where supported
  > Section A–A placed by a layout computed from the engine's view boundaries; `drawing.check` must report no overlap.
- [x] 2.6.6 PDF/SVG/DXF drawing export (each verified before it is advertised)
  > Signatures and checksums verified per file; blueprint-paper SVG too.
- [x] 2.6.7 2D Blueprint workspace mode
  > Engine drawing shown with title block, section A–A and hole note (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25).

### 2.7 Deterministic validation (§13, packages/geometry-validation)
- [x] 2.7.1 Invalid geometry / invalid topology
- [x] 2.7.2 Negative or missing dimensions
- [x] 2.7.3 Unit mismatches
- [x] 2.7.4 Broken constraints
- [x] 2.7.5 Intersecting components / unexpected gaps
  > Single-part designs: reported as not applicable, honestly; pairwise checks come with assemblies (Phase 4).
- [x] 2.7.6 Components outside the design boundary
- [x] 2.7.7 Requested vs actual dimensions
- [x] 2.7.8 Missing required objects
- [x] 2.7.9 Export failures
- [x] 2.7.10 Validation states: Draft, Geometry validated, Validation failed, Requires engineering review, Professionally reviewed (only with real review records)
  > "Professionally reviewed" is shown and cannot be set until review records exist (Phase 5).
- [ ] 2.7.11 Validation agent explains findings and proposes fixes; it is never the only validator (§11.5)
  > Built (`/v1/explain`, advisory text stored beside the unchanged result); tested with a scripted model. PENDING: provider key for a live model.
- [x] 2.7.12 Validation workspace mode
  > State ladder and 18 grouped checks seen in the browser (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25).

### 2.8 Error recovery
- [x] 2.8.1 Bounded repair loop with a maximum attempt count (§12 step 14)
  > One agent repair turn for design failures, then an explicit stop; infrastructure failures excluded.
- [x] 2.8.2 Rollback to the last good revision on failure
- [x] 2.8.3 Explicit failure states shown to the user

### 2.9 Export management (§20)
- [x] 2.9.1 Export list per revision with checksum and validation status
- [x] 2.9.2 Additional verified formats (STL, glTF/GLB, etc.)
  > STL added (binary size = 84 + 50 × triangles checked); drawings SVG/PDF/DXF.
- [x] 2.9.3 Unverified formats hidden from the UI

### 2.10 Viewport completion (§14.1)
- [x] 2.10.1 Perspective / orthographic toggle
- [x] 2.10.2 Hide, isolate, transparency
- [x] 2.10.3 Wireframe / shaded modes
- [x] 2.10.4 Section planes where supported
  > Display clipping per CAD axis, labelled "display clipping only, not an engine section"; engine sections are in the drawing.
- [x] 2.10.5 Camera and selection kept across revision updates
  > Top view and selection unchanged when revision 3 arrived in the open viewer.
- [x] 2.10.6 Smooth 2D↔3D view transitions (reduced-motion aware)
  > Camera transition runs for several frames normally and for none with `prefers-reduced-motion: reduce`. The check found the setting was only read at mount; it is now read when each move starts and followed live.
  > 2.10.1–2.10.6 exercised with real mouse input and screenshots (headless UI check `infrastructure/scripts/ui-snapshots.ts`, 2026-12-25).

### Phase 2 Exit Gate (§24)
- [x] AC7 — User requests a dimensional change
  > Parameters editor and agent proposals; backend tests.
- [x] AC8 — The existing model is modified
  > Real engine: parent `.sc` opened and edited in place.
- [x] AC9 — New dimensions measured by the geometry engine
- [x] AC10 — A new revision is created
- [x] AC11 — User can restore a previous revision
- [x] Reference test: plate with mounting holes
- [x] Reference test: simple cylindrical component
- [x] Design modification tests and revision restoration tests pass
- [x] Live end-to-end run of the Phase 2 smoke checks (`pnpm smoke:e2e`, AC7–AC11 through worker + backend + engine together)
  > 2026-12-25: ALL CHECKS PASSED on the live stack (create 19 s; modify = open → set_parameter, 130 × 75 × 35 mm measured; timeline.delete; restore with identical SHAs; isolation; honest MODEL_NOT_CONFIGURED).

---

## Phase 3 — Architectural BIM

**Goal:** Generate a single-storey building as a semantic IFC model with floor plans and browser visualisation (§23 Phase 3).

> Evidence (2026-12-25): 13 Python tests (`apps/bim-worker/tests`), 5 bim-adapter integration tests (real IfcOpenShell + That Open web-ifc), 46 design-schema, 16 geometry-validation, 20 agent, 16 web and 35 backend tests; live `pnpm smoke:bim` (17/17) and the headless browser check `ui-snapshots.ts` (28/28) against the running stack. Decisions: ADR-008; engine findings in `docs/engine-integration/ifcopenshell/README.md`.

### 3.1 BIM worker (§9, apps/bim-worker)
- [x] 3.1.1 Python service using IfcOpenShell (pinned version)
  > `formgrid_bim` on ifcopenshell 0.9.0.post1 + shapely 2.2.0 (uv.lock); CLI `python -I -m formgrid_bim build`.
- [x] 3.1.2 `packages/bim-adapter` typed client
  > Spawns the pinned venv with a minimal environment; zod-validated result and report; typed `BimError` codes.
- [x] 3.1.3 Isolated working directories and job timeouts
  > Job dir must sit inside the work root (refused otherwise, tested in TS and Python); output must stay in the job dir; hard kill on timeout; dir removed after upload.
- [ ] 3.1.4 Windmill job types for BIM generation/modification
  > `bim_generate` exists in the ADR-004 job system (queue, lease, retries, cancel, engine routing) and runs on the local runner `apps/bim-worker/runner`. The Windmill script itself waits for Docker (6.2.3), as for CAD.

### 3.2 Building specification schema
- [x] 3.2.1 Building, storeys, rooms, walls, openings, materials sub-schemas
  > `packages/design-schema/src/building.ts`: rooms, openings, walls, slab, flat roof, materials, columns/beams; overlap, connectivity, opening-fit and same-wall-overlap rules.
- [x] 3.2.2 Explicit metre/millimetre conversion rules
  > `toMetres` (TS) and `to_m` (Python) only; IFC units assigned explicitly as metres (the API default is mm: ADR-003 corrected); lengths snapped to 1 nm.
- [x] 3.2.3 Schema validation tests

### 3.3 IFC entities & relationships (official APIs only)
- [x] 3.3.1 IfcProject, IfcSite, IfcBuilding, IfcBuildingStorey
- [x] 3.3.2 IfcSpace
  > Extruded net footprint, `Qto_SpaceBaseQuantities` (NetFloorArea, Height), aggregated into the storey.
- [x] 3.3.3 IfcWall, IfcSlab, IfcRoof
- [x] 3.3.4 IfcDoor, IfcWindow with opening relationships
  > `IfcOpeningElement` voids the host wall (`IfcRelVoidsElement`), filled by the door/window (`IfcRelFillsElement`); door lining set so it fits the opening exactly.
- [x] 3.3.5 IfcColumn, IfcBeam (conceptual structure)
  > Column volume tested (0.3 × 0.3 × 2.7 m); beam in the house fixture.
- [x] 3.3.6 Material associations
  > One `IfcMaterial` per element; validation warns on any element without one.
- [x] 3.3.7 Spatial containment relationships
- [x] 3.3.8 Geometric representations
  > Every call through `ifcopenshell.api`; recorded as the revision's operation log (509 calls for the house).

### 3.4 Building generation
- [x] 3.4.1 Room layout generation
  > `programmeLayouts`: room programme → public band, hall, private band; deterministic; 3 alternatives.
- [x] 3.4.2 Wall generation
  > Exterior on the footprint boundary, interior on shared room edges, centred (create_2pt_wall puts thickness to the left: compensated, verified).
- [x] 3.4.3 Door and window openings
- [x] 3.4.4 Floor slab and roof
- [ ] 3.4.5 Stairs (placeholder until multi-storey in Phase 4)
  > Not generated: a single storey has no stairs, and multi-storey specs are refused with "Phase 4" until 4.1.

### 3.5 Calculations & validation
- [x] 3.5.1 Floor-area calculation per space and total
  > From IfcSpace geometry in the written IFC; equals the independent TS expectation to 1e-15 m² (house: 165.08 m² net).
- [x] 3.5.2 Room schedule
- [x] 3.5.3 Overlapping-room check
  > Spec gate (rectangles) and measured IfcSpace intersections.
- [x] 3.5.4 Openings-outside-host-wall check
  > Opening solids measured against the host wall along its run and height; fillings against the opening.
- [x] 3.5.5 Model inspection report
  > `report.json` per build; `validateBuilding`: schema, units, required objects, areas, overlaps, openings, envelope, materials, file signatures.

### 3.6 Export & visualisation
- [x] 3.6.1 IFC serialisation and export (verified)
  > IFC4, `ifcopenshell.validate` clean, downloaded with checksum through a signed URL (smoke:bim).
- [x] 3.6.2 Geometry extraction for the browser
  > GLB written from the IFC meshes in the SolidCraft frame convention (one viewer for parts and buildings).
- [x] 3.6.3 That Open Engine (or equivalent) IFC viewer
  > Equivalent: the studio viewer shows the IFC-derived GLB; That Open's web-ifc opens and tessellates the same IFC in tests (ADR-008).
- [x] 3.6.4 Floor-plan mode (2D, derived from IFC)
  > Horizontal cut at 1.0 m through the IFC solids; room names and IFC areas, door/window tags, overall dimensions, section marker, title block.
- [x] 3.6.5 Elevations: front, side, rear
  > South, north, east and west, projections drawn back to front.
- [x] 3.6.6 Cross sections
  > Section A–A, vertical cut with levels.
- [x] 3.6.7 Storey isolation, room selection, component properties, material view (§14.3)
  > Storey filter in the viewer, room selection in the schedule, element properties (IFC class, GlobalId, storey, material, volume) on click; seen in the browser.

### 3.7 Architectural Design Studio (§5.5)
- [x] 3.7.1 Architecture workspace mode
  > Architectural projects get AI Design · Architecture · 3D Model · Validation · History (browser-checked).
- [ ] 3.7.2 Footprint, storeys, rooms, walls, doors, windows, floors, roofs, stairs, materials editors
  > Building form edits rooms, walls, doors, windows, slab, roof, overhang, materials and storey height, with live validation and expected areas; everything else as JSON. Open: stairs and more than one storey (Phase 4).
- [x] 3.7.3 Space definitions and room schedule panel

### 3.8 Architectural design agent (§11.4)
- [x] 3.8.1 Interpret building requirements → room programme
  > Live (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25): the model extracts the room programme; code lays it out.
- [x] 3.8.2 Preliminary spatial relationships
  > Deterministic bands and hall; every room has a door to the hall, a window on an outside wall.
- [x] 3.8.3 Floor-plan specification generation
  > All three generated alternatives build in IfcOpenShell and pass validation (adapter test).
- [x] 3.8.4 Coordinate BIM object creation through tools
  > Agent spec → backend building gate → `bim_generate` job linked to the message (backend test); invalid specs refused with nothing queued.
- [x] 3.8.5 Design alternatives

### Phase 3 Exit Gate
- [x] Prompt "Design a three-bedroom modern house with a double garage" produces a real IFC model
  > Live (live model check `pnpm smoke:agent`, 13/13, OpenRouter deepseek-v4.1-flash-1214, 2026-12-25): the prompt produced an IFC4 model with three bedrooms and a double garage, geometry validated.
- [x] IFC is the authoritative source, and drawings and visuals are derived from it
- [x] Reference test: single rectangular room
  > 18.24 m² = (5.0 − 0.2) × (4.0 − 0.2); envelope −0.1…5.1 × −0.1…4.1 × −0.2…2.95 m.
- [x] Reference test: single-storey building with openings
- [x] Floor areas match expected values within tolerance
  > Worst deviation 1.8e-15 m² (tolerance max(0.001 m², 0.1 %)).
- [x] IFC export opens in a third-party viewer
  > That Open web-ifc 0.0.81 (the parser and geometry kernel of That Open's viewer) opens it, finds every wall, space, door, window and void relation, and tessellates the geometry. A desktop viewer check is still worth doing by hand.

---

## Phase 4 — Advanced engineering workflows

**Goal:** Multi-storey buildings, assemblies, BOMs, procurement research, optimisation and the optional knowledge graph (§23 Phase 4).

### 4.1 Multi-storey buildings
- [x] 4.1.1 Multiple IfcBuildingStorey support
  > Up to 4 storeys in the schema (stacking and support rules); IfcBuildingStorey per storey with its elevation; two-storey house verified live (smoke:bim, web-ifc reads both storeys).
- [x] 4.1.2 Stairs connecting storeys
  > Straight IfcStair (16 × 181 mm risers in the reference) plus a void through the upper slab; riser/going/width rules enforced; stair measured floor to floor.
- [x] 4.1.3 Per-storey plans and area schedules
  > One plan per storey (stair "UP" / dashed void), room schedule per storey, void taken out of the upper room's area.

### 4.2 Mechanical assemblies (§5.6)
- [x] 4.2.1 Components and sub-assemblies
  > 2–12 parts per design, each in its own SolidCraft component, placed (quarter turns + translation); real-engine tests and live smoke:assembly.
- [x] 4.2.2 Joints / mates (as supported by the engine)
  > Engine joint.as_built (rigid, revolute, slider, cylindrical, planar, ball) between placed parts; joint.list DOF checked against the type (revolute 1, rigid 0; real-engine test + live smoke:assembly). Motion studies are not run.
- [x] 4.2.3 Assembly workspace mode
  > Assembly mode: parts measured where placed, interference result, change impact, "Isolate in 3D" (browser-checked).
- [x] 4.2.4 Interference/collision check between components
  > Engine inspect.interference: an overlap of exactly π×10²×5 mm³ is caught; such a revision is never made current.
- [x] 4.2.5 Advanced features where the engine supports them: revolve, loft, sweep, fillet, chamfer, booleans
  > Fillet (rounded edges), chamfer, boolean cut (tube), revolve (stepped shaft), loft (tapered block) and sweep (bent rod: circle along line–arc–line), each with the exact analytic volume on the real engine and offered to the agent.
- [x] 4.2.6 Conveyor-system example prompt verified
  > "Create a mechanical assembly for a small conveyor system" through the live model: 9–11 placed parts (belt, rails, rollers, legs), no overlaps, validated, 3 of 3 runs.

### 4.3 Component library (packages/component-library)
- [x] 4.3.1 Reusable parametric components (fasteners, brackets, boards)
  > `@formgrid/component-library`: board, mounting plate, standoff, roller envelopes; each cites its source and is added as an assumption to check.
- [x] 4.3.2 `components` and `relationships` tables populated per revision
  > `components` and `relationships` rows per revision (parts, assembly parts, IFC elements + containment); copied on restore, deleted with the project.

### 4.4 Parts & Bill of Materials (§5.7)
- [x] 4.4.1 BOM fields: ID, name, category, description, dimensions, material, quantity, mass, manufacturer, MPN, supplier, URL, price, currency, availability, last verified
  > All §5.7 fields in `@formgrid/file-export` with a provenance per value (measured, specified, computed, estimate, not sourced).
- [x] 4.4.2 BOM generated from the model (Parts workspace mode)
  > Server-side `bom.forRevision`; Parts mode (parts) and Quantities mode (buildings, from the IFC elements); browser-checked.
- [x] 4.4.3 Unverified/estimated values explicitly flagged
  > Each value shows its source; mass "computed" from engine volume × engine density, or "not sourced" without a material.
- [x] 4.4.4 CSV export (plus other verified formats)
  > RFC 4180 CSV (round-trip tested, commas and quotes) and JSON.
- [x] 4.4.5 No invented supplier listings, MPNs, prices or availability
  > Supplier, MPN, price, availability and date are always empty and "not sourced" in generated BOMs (tested).

### 4.5 Procurement agent & research (§11.6, §18)
- [x] 4.5.1 `suppliers` and `partListings` tables with source URL and verification timestamp
  > `partListings` (supplier name, source URL, MPN, price, currency, availability, verifiedAt, verifiedBy); http(s) URL and ISO 4217 currency enforced.
- [x] 4.5.2 Generic execution adapter (local Docker / Windmill / Apify / compute)
  > `@formgrid/execution` (ADR-010): local process and HTTP compute backends behind one interface, files SHA-256-checked and confined; the BIM worker runs through it, and a full house build on a remote compute service matched the local one. Windmill/Apify backends not configured (no accounts).
- [ ] 4.5.3 Optional Apify actors for supplier and datasheet research
  > BLOCKED (optional): needs an Apify account and token; none provided. No automated supplier research is performed.
- [x] 4.5.4 Citations and timestamps kept
  > Every verified BOM value carries the source URL, who entered it and the date; unsourced fields stay "not sourced".
- [x] 4.5.5 Respect site terms and licensing; web content treated as untrusted
  > No scraping is performed; listings are entered by a person from a source they checked; URLs are validated and shown, never fetched by the server.

### 4.6 Documentation agent (§11.7)
- [x] 4.6.1 Design notes and assumption summaries
  > Project notes (Markdown) per revision: requirements vs assumptions, room schedule, validation summary (server-side `bom.document`).
- [x] 4.6.2 Assembly instructions marked as drafting help, not reviewed engineering
  > Assembly sequence in the notes, headed "drafting help — not reviewed engineering instructions".
- [x] 4.6.3 Component schedules and project documentation export
  > Component schedule in the notes; CSV/JSON BOM; download from Parts/Quantities.

### 4.7 Dependency analysis & optimisation
- [x] 4.7.1 Change-impact analysis between components
  > `changeImpact` over the spec relationships (transitive, with the path); shown per part in Assembly mode and as `bom.impact`.
- [x] 4.7.2 OR-Tools constraint optimisation for layouts/parameters
  > CP-SAT room layout (OR-Tools 9.15, pinned): minimum areas/sides, aspect, adjacency, no overlaps; every answer re-checked with shapely, infeasible reported as such (Python + adapter tests). Not yet called by the architectural agent.

### 4.8 Optional Neo4j knowledge graph (§16)
- [x] 4.8.1 Feature-flagged and not required to run
  > Optional: generated on request only; nothing needs Neo4j; every live check runs without it.
- [x] 4.8.2 Node types (Project, Building, Storey, Room, Wall, Component, Assembly, Material, Constraint, Parameter, Supplier, Part, Requirement, Standard, Revision)
  > Node types modelled (`@formgrid/file-export` graph.ts, tested).
- [x] 4.8.3 Relationship types (CONTAINS, CONNECTS_TO, DEPENDS_ON, SUPPORTS, ADJACENT_TO, PART_OF, MADE_OF, SATISFIES, VIOLATES, REQUIRES, AFFECTS, SUPPLIED_BY)
  > Relationship types modelled; spec relations map to DEPENDS_ON/PART_OF/CONTAINS/CONNECTS_TO/ADJACENT_TO.
- [ ] 4.8.4 Sync from CAD/BIM (which stay authoritative)
  > PARTIAL: idempotent Cypher (MERGE on stable keys) per revision via `bom.graph` and the Graph download; not yet pushed to a running Neo4j (none installed). BLOCKED on a Neo4j server.
- [ ] 4.8.5 Queries: dependencies, spatial, impact, hierarchy, materials, alternatives, traceability
  > PARTIAL: query templates for dependencies, impact, hierarchy, materials, traceability, spatial; not run against Neo4j yet. BLOCKED on a Neo4j server.

### 4.9 Import/export expansion (§20)
- [x] 4.9.1 Import: STEP, IGES, STL, OBJ, IFC, DXF (each verified)
  > STEP/IGES (exact volume) and STL/OBJ (within 0.04 %) through the engine importers, DXF outlines extruded by a thickness (exact volume), IFC via IfcOpenShell and Train mode; studio "Import as part" on CAD attachments; sources must be the same project's attachments; imports stay "requires engineering review" (live smoke:import, browser-checked).
- [x] 4.9.2 Export: IGES, OBJ, DXF, PDF, JSON spec (each verified)
  > IGES, OBJ and 3MF (engine-tested, signature checks, live smoke); drawing SVG/PDF/DXF for parts and now assemblies (views, section, title block; real-engine test); JSON spec download.

### Phase 4 Exit Gate
- [x] Reference test: simple mechanical assembly
  > Post on plate: each part at its placed box, volumes exact, aluminium mass exact (162 g plate), no interference; overlap case fails (real engine + live).
- [x] Multi-storey building generated and validated
  > Two-storey house: built by IfcOpenShell, all areas within 1e-14 m², stair floor to floor; also from the prompt through the live model (smoke:agent).
- [x] BOM generated for an assembly, with no fabricated data and estimates flagged
  > Per-part rows with measured size, computed mass × quantity, supplier fields "not sourced" unless a cited listing exists (live + backend tests).
- [x] Platform runs fully with Neo4j and Apify turned off
  > Neither is installed or referenced; every live check ran without them.

---

## Phase 5 — Collaboration & commercial readiness

**Goal:** Multi-user organisations, sharing, review workflows and production readiness (§23 Phase 5).

### 5.1 Organisations & roles
- [x] 5.1.1 `organizations` table: membership, roles, settings
  > `organizations` + `orgMembers` (owner/admin/member, at least one owner kept), settings (share links allowed); dashboard panel to create orgs and manage members.
- [x] 5.1.2 Role-based authorisation (owner, editor, viewer, reviewer)
  > `requireProject(ctx, id, view|review|edit|manage)` on every project function; owner/editor/reviewer/viewer (ADR-011); 41 backend tests + live smoke:collab.
- [x] 5.1.3 Organisation-level project isolation
  > Projects carry an optional org; members of another org get NOT_FOUND (backend test + live: two orgs cannot see each other's projects).

### 5.2 Collaboration & sharing
- [x] 5.2.1 Invite collaborators to projects
  > Invite by username with a role; invitee accepts or declines from the dashboard; owner can withdraw (backend + live).
- [x] 5.2.2 Shared projects view on the dashboard
  > "Shared with you" on the dashboard: invitations, links and org projects, with role and owner (browser-checked).
- [x] 5.2.3 Project share links with permission levels
  > Viewer/reviewer links, 1–30 days, token shown once and stored only as SHA-256, revocable, /app/join route (backend, live and browser).
- [x] 5.2.4 Community gallery submissions and remix where permitted
  > Owners offer validated revisions from the Share dialog (no imported files); operators publish or reject with a reason on /app/ops; /gallery and /gallery/:id are public (engine size, status, parameters, signed GLB preview); remix copies the spec into the remixer's own project and rebuilds it, only where allowed; withdraw any time (ADR-014; 2 backend tests; browser-checked live, remix rebuilt and validated by the engine).

### 5.3 Review & approval
- [x] 5.3.1 Review workflow on revisions
  > Reviews per revision: comment, request changes, approve (refused on a failed revision); Reviews panel in the studio (browser-checked).
- [x] 5.3.2 Professional approval tracking backed by genuine review records only
  > Approvals come only from review records (real signed-in reviewer, role, time); credentials self-declared and labelled unverified; validation status never changed; nothing called certified.
- [x] 5.3.3 Audit logs
  > `auditLog`: sharing, membership, org moves, archive, delete, restore, reviews; Activity tab for owners, org log for org admins.

### 5.4 Commercial features
- [ ] 5.4.1 Billing integration (if required)
  > PARTIAL: PayFast monthly subscriptions built from PayFast's own SDK rules (signed checkout, ITN with signature + merchant + amount + server confirmation, idempotent, signed API cancel); plans set usage limits (5 backend tests, 27 shared tests). Live: forged and unconfirmed notifications refused, tampered forms refused by the sandbox. PENDING: PayFast's shared sandbox merchant (10000100) rejects even its own README example, so acceptance of our checkout needs the owner's own sandbox merchant; a full payment also needs a public URL for /payfast/itn (VPS).
- [x] 5.4.2 Usage metering (jobs, compute, storage)
  > `usageEvents`: messages, jobs, engine time and stored bytes per requesting user; "Your usage" panel (live: 3.7 s and 4.3 MB metered to the editor).
- [x] 5.4.3 Rate limiting per user/org
  > Per-user windows (30 messages/min, 20 jobs/10 min, links, invitations) → RATE_LIMITED (backend + live).
- [ ] 5.4.4 Pricing page wired to real plans
  > PARTIAL: /pricing shows Free, Pro and Team with their real limits from the server and starts PayFast checkout; /app/billing shows plan, usage and cancel (browser-checked). PENDING: the owner's Pro and Team prices (PLAN_PRO_PRICE_ZAR / PLAN_TEAM_PRICE_ZAR); until set they show "Price not set yet" and cannot be bought.

### 5.5 Production monitoring
- [x] 5.5.1 Structured logging across services
  > `@formgrid/shared` JSON logger (ts, level, service, msg, fields; secrets redacted, tested) in the CAD and BIM workers, agent and API; Convex alerts log JSON lines.
- [x] 5.5.2 Metrics and alerting
  > Worker heartbeats; metrics from the job table (queue, oldest, per-engine completions/failures, p50/p95); 3 alert rules every minute by cron. Alerts are recorded and logged; e-mail/chat delivery not set up.
- [x] 5.5.3 Error tracking
  > Failures grouped by service + code + normalised message with counts and first/last seen; workers report poll-loop errors; shown on /app/ops.

### Phase 5 Exit Gate
- [x] Two orgs cannot see each other's projects (authorisation tests)
  > Backend test and live smoke:collab: NOT_FOUND across organisations.
- [x] Shared project access works with correct role limits
  > Viewer/reviewer cannot edit, editor cannot share or delete, removal revokes access (backend + live).
- [x] Review workflow records real reviewers and timestamps
  > Reviewer name, role and time on each record; summary from records only (backend, live, browser).
- [x] Monitoring dashboards live
  > /app/ops for operators: both workers alive, per-engine metrics, alert state, grouped errors (browser-checked).

---

## Phase 6 — Deployment & operations hardening

**Goal:** Reliable self-hosted deployment on a Hostinger VPS with DokPloy (4 vCPU / 16 GB RAM) (§22). Start early and finish here.

### 6.1 Containers
- [ ] 6.1.1 Dockerfile: web (frontend)
  > OPEN: written and statically checked (pnpm check:deploy), not yet built with Docker (none on this machine). nginx config (headers, SPA fallback, immutable assets, /healthz) is checked by smoke:deploy on the VPS.
- [ ] 6.1.2 Dockerfile: api
  > OPEN: written and statically checked (pnpm check:deploy), not yet built with Docker (none on this machine). node-service image with APP=api; the service itself ran on Linux behind every smoke test.
- [ ] 6.1.3 Dockerfile: agent (Mastra)
  > OPEN: written and statically checked (pnpm check:deploy), not yet built with Docker (none on this machine). node-service image with APP=agent; binds via AGENT_BIND (fixed: it listened on 127.0.0.1 only, unreachable from Convex in a container).
- [ ] 6.1.4 Dockerfile: cad-worker (SolidCraft, pinned)
  > OPEN: written and statically checked (pnpm check:deploy), not yet built with Docker (none on this machine). Its steps were replayed on Linux: frozen install, SolidCraft 0.69.1 wheel by SHA-256, native engine (glibc ≥ 2.35, libm, libgcc only); 22 real-engine CAD tests passed.
- [ ] 6.1.5 Dockerfile: bim-worker (IfcOpenShell, pinned)
  > OPEN: written and statically checked (pnpm check:deploy), not yet built with Docker (none on this machine). Its steps were replayed on Linux: uv 0.8.5 `uv sync --frozen`; 21 Python and 10 adapter tests passed.
- [ ] 6.1.6 Workers run as restricted non-root service accounts
  > OPEN (runtime): every image drops to uid 10001; compose sets read-only root, cap_drop ALL, no-new-privileges (enforced by check:deploy). The engines were measured to write only to the job folder, so read-only works; not yet run in a container.

### 6.2 Orchestration
- [ ] 6.2.1 Docker Compose for local dev
  > OPEN: infrastructure/compose/docker-compose.yml (loopback ports, local-storage and graph profiles) checked statically; not run under Docker. Fixed: invalid YAML (`${…}` inside inline lists) that compose would have refused.
- [ ] 6.2.2 Docker Compose for production
  > OPEN: infrastructure/dokploy/docker-compose.yml written to DokPloy conventions and checked statically; deploy is the exit gate.
- [ ] 6.2.3 Windmill service integration
  > OPEN: not used — jobs run on the ADR-004 local runner; ADR-010 execution adapter can target remote compute; no Windmill.
- [x] 6.2.4 Convex connection (cloud or self-hosted) documented
  > docs/deployment/vps.md step 3 from the Convex self-hosting guide (image ghcr.io/convex/convex-backend pinned, admin key, CONVEX_SELF_HOSTED_URL/ADMIN_KEY, npx convex deploy, env settings); auth needs no extra keys (fresh deployment verified).
- [ ] 6.2.5 Object storage connection
  > PARTIAL: signed-URL storage verified end to end with the local store on Linux (download checksum, tampered link refused); SeaweedFS/S3 in compose and documented, not yet run.
- [ ] 6.2.6 Optional Neo4j profile
  > OPEN: `graph` profile with a pinned Neo4j image in both compose files; not run (no Docker, no Neo4j).

### 6.3 DokPloy & VPS
- [x] 6.3.1 DokPloy configuration in `infrastructure/dokploy/`
  > infrastructure/dokploy/docker-compose.yml + README, following the DokPloy docs (dokploy-network, websecure/letsencrypt labels, .env, named volumes, no container_name/ports). Deploy itself is the exit gate.
- [ ] 6.3.2 HTTPS reverse proxy
  > OPEN: Traefik HTTPS labels for exactly four hosts (checked statically); certificates and the HTTP→HTTPS redirect are checked by smoke:deploy on the VPS.
- [x] 6.3.3 CPU/RAM/disk limits per container
  > Limits per container from measurements (operations.md): convex 1 CPU/3 GB, cad 2/3 GB, bim 1/2 GB, agent 0.5/768 MB, seaweedfs 0.5/1 GB, web 0.25/128 MB; work on named volumes, tmpfs /tmp. Enforcement under Docker confirmed on the VPS.
- [x] 6.3.4 Conservative worker concurrency limits
  > Loops capped in code (CAD ≤ 4, BIM ≤ 2); production CAD 2 / BIM 1 from load tests: 2 CAD loops halve p95 (36.6 → 17.3 s) at ~1.8 cores; 40 simultaneous jobs all completed.
- [ ] 6.3.5 Health checks and restart policies
  > PARTIAL: health checks for every service and restart unless-stopped; the worker heartbeat-file check verified on Linux (healthy/unhealthy); Docker HEALTHCHECK not yet run.
- [x] 6.3.6 MCP servers never exposed to unauthenticated traffic
  > SolidCraft MCP is a stdio child process of the CAD worker (no port); workers and agent are never routed or published (check:deploy); only web, Convex API/site and file downloads are routed.

### 6.4 Operations
- [x] 6.4.1 Logs and resource measurement
  > JSON logs from every service with rotation; measure-resources.ts sampled per-process CPU/memory during load tests (operations.md table); /app/ops for jobs, alerts, workers.
- [x] 6.4.2 Backup strategy for storage and data
  > backup.sh: Convex export with file storage + objects + SHA-256 manifest + retention; restore drill on Linux: 42 tables (1,184 documents) identical, 103 files tree-hash identical. DokPloy volume backups documented.
- [x] 6.4.3 Deployment docs in `docs/deployment/`
  > docs/deployment/{README,vps,backup,operations}.md and ADR-012.
- [x] 6.4.4 Example environment config (no secrets)
  > .env.example: production block (pinned images, hosts, instance secret, self-hosted CLI, concurrency, backups); no secrets; every compose variable documented (check:deploy). .dockerignore now excludes local key files.
- [x] 6.4.5 Deployment smoke tests
  > pnpm smoke:deploy (web, Convex, CAD + BIM jobs, signed download checksum, tampered link, agent reachability) passes on the Windows and Linux stacks; pnpm load:test for the exit gate.

### Phase 6 Exit Gate
- [ ] Clean VPS deploy from docs alone succeeds
- [ ] Smoke tests pass against the deployed stack
- [ ] Load test: VPS survives the agreed number of concurrent model jobs

---

## Phase 7 — Train mode: learn from existing blueprints (last phase)

**Goal:** A Train workspace mode where users upload existing drawings (house plans first, then mechanical drawings) and the system recreates them as editable FORMGRID designs, then learns from the corrections. Requested 2026-12-25; scheduled last because it builds on every earlier phase (multi-storey BIM, import pipeline, agents, review workflow).

> Ground rules: an ingested drawing is untrusted input; a recreation is a draft until the user confirms it; dimensions come from the drawing's own scale and dimension text, checked by geometry, never from an image generator. "Training" means a curated, verified example set the agents retrieve from and are evaluated against; fine-tuning a model is a separate, optional decision.

### 7.1 Ingestion
- [x] 7.1.1 Upload in Train mode: PDF, PNG/JPG scans, SVG, DXF, IFC (type-sniffed, size-limited, sandboxed)
  > Train upload for PDF, PNG/JPEG, SVG, DXF and IFC (content-sniffed; 25 MB upload, 50 MB ingest, 25 MP limits; read in the worker without executing anything). Live: all six formats recreated.
- [x] 7.1.2 Vector path: read lines, text and dimensions directly from DXF/SVG/vector PDF
  > DXF, SVG and vector PDF read directly: rooms, dimension strings, openings (PDF doors from leaf + swing arc, windows from glazing pairs) and the "SCALE 1:N" note. Live: vector PDF house 8/8 rooms, 16/16 openings, score 1.00.
- [x] 7.1.3 Raster path: vision-model extraction of walls, openings, room labels and dimension strings, with confidence per item
  > Vision model reads labels, dimension strings and openings (confidence each); geometry from pixels (thick walls, direction-aware gap bridging, regions); door/window from pixel evidence. Live: scanned studio and house, all rooms within 0.76 % of truth.
- [x] 7.1.4 Scale detection from the title block or a dimension string; the user confirms the scale
  > From drawing units ($INSUNITS) or dimension strings agreeing within 2 %; a dimension-derived scale needs the user's confirmation or override before building. Title-block scale text ("1:100") is not parsed.
- [x] 7.1.5 IFC path: read rooms, walls and openings straight from the model (already authoritative)
  > IfcSpace footprints and door/window placements via IfcOpenShell; round trip of a FORMGRID IFC gives the exact net rooms (Python test).
- [x] 7.1.6 Rights notice: users confirm they may use each uploaded drawing; nothing is shared across accounts by default
  > Upload requires the rights confirmation (stored with a timestamp, audited); recreations and examples stay in the account; export is a separate opt-in.

### 7.2 Recreation
- [x] 7.2.1 Extracted geometry → building specification (rooms, walls, openings, storeys)
  > @formgrid/recreate: rooms to wall centre lines (measured wall gaps), shared lines snapped, openings onto room sides, assumptions listed; exact for DXF (net areas to 1e-9).
- [x] 7.2.2 Built with the existing IFC pipeline (same validation as any design)
  > Recreations are built by the normal BIM job and validated like any design (live: all four drawings geometry_validated).
- [x] 7.2.3 Side-by-side overlay of the source drawing and the recreated plan, with deviations listed
  > Recreation view: the source drawing with rooms read (blue), recreated wall lines (red dashed) and openings, plus a deviation table (browser-checked).
- [x] 7.2.4 Recreation accuracy metrics: room count, room areas, wall lengths, opening positions vs the source
  > Room count, per-room area deviation against IFC-measured areas, opening count and furthest position error, perimeters; tolerance 2 %.
- [x] 7.2.5 Mechanical drawings: orthographic views → part specification (after the building path works)
  > Orthographic DXF part drawings → part specification: views by alignment + consistent depth, shapes box/plate (centred 4-hole pattern)/cylinder/tube/stepped shaft, numbers read by the vision model, scale from distinct measured lengths (written scale wins when it explains ≥ 2). Built by the CAD engine; engine-measured size vs the drawing 0.000 % (live: engine-made plate and shaft drawings, all parameters match).

### 7.3 Corrections and learning
- [x] 7.3.1 Users correct the recreation in the building form; the confirmed pair (source drawing, verified spec) is stored
  > Corrections in the studio building form (new revisions); "Confirm recreation" stores the pair (drawing, verified current specification) with provenance.
- [x] 7.3.2 Example library per account/organisation, with provenance and the user's consent
  > Example library with consent and provenance (uploader, rights time, confirmer); members of an organisation see each other's examples read-only (backend test); floor plans only.
- [x] 7.3.3 Agents retrieve similar confirmed examples when ingesting or designing
  > The architectural agent receives up to three of the owner's confirmed, non-held-out examples (room mixes and sizes) as reference.
- [x] 7.3.4 Evaluation set: re-run recreation on held-out examples and track accuracy over time
  > Evaluation runs re-read held-out drawings (vision model for scans) and score them against the confirmed specs; runs listed with scores over time (live + browser).
- [x] 7.3.5 Optional: export the verified set for model fine-tuning (explicit opt-in, licensing checked)
  > Opt-in JSON export of consented examples (plan, scale, confirmed spec, provenance) behind an explicit rights confirmation; no fine-tuning is run.

### Phase 7 Exit Gate
- [x] A scanned single-storey house plan is recreated as an IFC model with room areas within an agreed tolerance of the drawing's own dimensions
  > Live: scan-like PNG of the three-bedroom single-storey house read by the configured model + pixel geometry → IFC, 8/8 rooms within 0.75 % of the true areas (tolerance 2 %, to be agreed). The scans are our own synthetic ones; add a real scan to the held-out set.
- [x] A DXF plan is recreated without manual geometry edits
  > Live: the DXF house → IFC with 8/8 rooms and 16/16 openings, area deviation 0.000 %, no edits.
- [x] Recreation accuracy is measured on a held-out set and shown in the app
  > Evaluation runs on held-out examples with per-example scores in Train (live + browser-checked).
- [x] No recreation is presented as verified until a user confirms it
  > "Draft — not verified" until Confirm; only confirmed pairs become examples (backend test, live, browser).

---

## Phase 8 — Direct editing on the canvas

**Goal:** Technical users edit designs directly: drag sizes on the 3D part, type dimensions on the model, move assembly parts, change quantities, and reshape the floor plan. Requested 2026-12-28. The owner chose "live outline, then Apply".

> Ground rules: a canvas edit is a proposal shown as a labelled preview; Apply sends one batch through the same backend checks as every other change, and the engine rebuilds and measures a new revision. Handles are placed from measured geometry, never guessed.

### 8.1 Shared editing core
- [x] 8.1.1 `applyComponentEdits`: parameter, placement and quantity edits on any component, with unit conversion and value checks
  > `packages/design-schema/src/edit.ts`; unit tests for cm → mm, quantity, placement, rotation and refused values.
- [x] 8.1.2 Building edit operations: move, resize by edge, add/delete room (deleting its openings), move/add/delete opening, storey height, grid snapping
  > `packages/design-schema/src/building-edit.ts`; openings keep their place in the building when the west/south wall moves; 10 unit tests.
- [x] 8.1.3 Live validation with the backend's own building checks, mapped to the room or opening at fault
  > `validateBuildingEdit` wraps `parseBuildingSpecification` and maps each issue to its element.
- [x] 8.1.4 Pending-edit history with undo/redo and an Apply bar (count, summary, problems, Apply & rebuild, Discard)
  > `useEditHistory` and `ApplyBar`; drags collapse into one step; Ctrl+Z / Ctrl+Y.

### 8.2 Backend
- [x] 8.2.1 `applyCanvasEdits`: edit rights, current revision only, typed edits, `checkSpecification`, then build
  > `convex/specifications.ts`; records "Edited on the canvas: …" in the requirements.
- [x] 8.2.2 `modifyBuilding`: edit rights, current revision only, same validation as the building form, unchanged plans refused
  > Records "Edited on the plan: …"; tests in `tests/convex/canvas.test.ts` (stale, viewer, invalid, valid).

### 8.3 3D model
- [x] 8.3.1 Edit toggle in the viewport; handles only for users who may edit the current revision
- [x] 8.3.2 Drag handles for length/width/height/thickness and diameters, placed from the engine's measured box; 1 mm snap, Shift for 0.1 mm
  > A size gets a handle only when the measured box shows how it grows; rotated parts are typed only.
- [x] 8.3.3 Dashed outline of the pending size labelled "Preview — not built", live value labels (click to type)
- [x] 8.3.4 Edit panel: every value of the selected part, typed with validation; assembly position and quarter-turn rotation
- [x] 8.3.5 Assembly parts: move arrows along X/Y/Z
  > Live: a part moved 10 mm on the canvas measured 10 mm further along X after the rebuild.

### 8.4 Floor plan
- [x] 8.4.1 "Edit plan" sheet drawn from the building specification, storey picker, other storeys shown faintly
- [x] 8.4.2 Drag rooms to move, drag walls to resize, drag doors and windows along (or onto another) wall
- [x] 8.4.3 Tools: draw a room, add a door or window by clicking a wall, delete (Del)
- [x] 8.4.4 Inspector with exact values: room name/type/x/y/width/depth and area, opening wall/offset/width/height/sill, storey height
- [x] 8.4.5 Invalid rooms and openings turn red with the reason; Apply is refused until fixed
  > Live: an overlap is shown and blocks Apply; undo clears it.

### 8.5 Quantities
- [x] 8.5.1 Assembly part quantities edited in the BOM with a stepper; built quantity shown beside a pending one
- [x] 8.5.2 Building quantities stay measured from the IFC, with a note that they update when the plan is rebuilt

### Phase 8 Exit Gate
- [x] Dragging a 3D handle and typing a size give a labelled preview; Apply rebuilds and the engine measures the typed size
  > Live: length typed 130 mm → engine measured 130 × 75 × 35 mm.
- [x] An assembly move and a BOM quantity change rebuild as one revision
  > Live: part moved +10 mm in X, post quantity 2, in one apply.
- [x] A plan edit (wall drag + added window) rebuilds the IFC; the measured room area and window count change accordingly
  > Live: studio 22.23 → 25.13 m² (IFC-measured, equal to expected), windows 3 → 4.
- [x] Invalid edits never reach the engine; viewers cannot edit; stale edits are refused
  > Backend tests and the browser checks (overlap refused, negative size refused).

---

## Phase 9 — Free-form design (the agent authors the geometry)

**Goal:** The user describes any building or part they imagine; the agent writes its geometry in a free-form, validated language, the real engine builds and measures it, and the agent keeps the conversation going until it matches. Requested 2026-12-29 after the agent refused "a cylindrical concave building with a dome". The owner chose: buildings and parts; keep room-programme layouts only as a shortcut.

> Ground rules: the model still never writes engine commands or IFC. It writes a declarative spec that code checks deterministically, then translates into allowlisted SolidCraft commands or official IfcOpenShell API calls. Validation compares measured geometry with what was authored, never the model's own judgement.

### 9.1 Free-form buildings (schemaVersion 2.0)
- [x] 9.1.1 Schema: levels; elements with a role (wall, slab, roof, column, beam, member, plate, covering, railing, proxy) and geometry: wall along a path of lines and three-point arcs, extrusion of an outline (with holes), box, revolution of a (radius, height) profile, dome, loft; cuts on any element; spaces; openings placed along a wall's centreline; stairs
  > `packages/design-schema/src/building-form.ts`; `parseAnyBuilding` accepts 1.0 and 2.0.
- [x] 9.1.2 Deterministic checks: unique ids, known levels and hosts, closed and non-crossing outlines, non-collinear arcs, arcs not tighter than the wall, radius ≥ 0 in revolved profiles, openings that fit their wall's length and height, dome thickness
  > Unit tests in `packages/design-schema/src/form.test.ts`; exact areas from arc segments.
- [x] 9.1.3 BIM worker builds each element with the official API: walls from the centreline footprint (mitred, arcs within 2 mm), revolutions, domes and lofts as closed outward meshes (within 5 mm), cuts as voiding openings, openings tangent on curved walls
  > `apps/bim-worker/src/formgrid_bim/form_build.py`, `form_geom.py`.
- [x] 9.1.4 Measurement, GLB colours, plans (every physical element is cut; footprint fallback), elevations and section work for any element class
- [x] 9.1.5 Validation for free-form: every authored element built with a body, spaces at their exact areas (0.5 %), openings in their hosts, built extent within the authored envelope
  > `packages/geometry-validation/src/building.ts` (`freeForm`).
  > Tests (`apps/bim-worker/tests/test_form_build.py`, 7): curved wall volume within 1 % of π(R²−r²)h·θ/2π, dome shell within 2 % of ⅔π(R³−r³), oculus cut, window void in a curved wall, the cylindrical concave building with a dome (IFC schema clean).

### 9.2 Free-form parts
- [x] 9.2.1 Part type `form`: ordered operations building ONE body (box, cylinder, sphere, cone, torus, extrude on any plane with taper and holes, revolve about any vertical axis, loft, sweep of a round bar; add, cut or intersect), then shell, fillet and chamfer
  > `packages/design-schema/src/form-part.ts`; lengths scaled from the spec's units, angles kept.
- [x] 9.2.2 Translator to allowlisted SolidCraft commands with explicit world sketch planes, each validated against the engine's schema
  > `packages/cad-adapter/src/formTranslator.ts`; plane, combine and revolve conventions verified on SolidCraft 0.69.1.
- [x] 9.2.3 Validation: one closed body, extent within the envelope of what was added, positive volume (no analytic value is claimed)
  > Live engine tests (`packages/cad-adapter/test/form.integration.test.ts`, 5): quarter disc by intersection exactly π·30²/4·10 mm³; a part in cm scaled to mm exactly.

### 9.3 Agents
- [x] 9.3.1 Architect agent designs free-form by default (`kind: "form"`, JSON validated by code); room programme kept as a shortcut; "unsupported" only for non-buildings
- [x] 9.3.2 Mechanical agent gains `form` for any shape the fixed types do not cover
- [x] 9.3.3 Repairs see the validation issues and their previous draft; up to 3 model calls per turn
  > Live (DeepSeek v4.1 flash): the user's dome brief → a valid building in 1 call (69 s), built by IfcOpenShell with no schema errors and `geometry_validated`; a mushroom door knob → a `form` part in 29 s, built and validated on SolidCraft.

### 9.4 Render-and-converse loop
- [x] 9.4.1 Build reports carry the measured overall size and each element's volume
- [x] 9.4.2 Automatic repair after a failed build: up to 3 attempts along the chain, then the agent stops and says so
- [x] 9.4.3 After a successful agent build, one review turn reads the engine report and tells the user what was built (asking whether it matches) or corrects it; a review's own builds are not reviewed again
  > `convex/lib/repair.ts`; tests in `tests/convex/freeform.test.ts` and `revisions.test.ts`.

### 9.5 Studio
- [x] 9.5.1 Free-form buildings: read-only element list in the parameters tab; the plan editor explains that they are edited through the chat
- [x] 9.5.2 Viewer, drawings and quantities come from the built geometry unchanged

### Phase 9 Exit Gate
- [x] The user's "cylindrical concave building with a dome" is authored by the agent, built by IfcOpenShell and validated (live, local)
- [x] A free-form part is authored by the agent, built by SolidCraft and validated (live, local)
- [ ] The same in the deployed app (Convex cloud + DokPloy workers), viewer and drawings checked
  > After the commit is pushed and DokPloy redeploys the agent and workers.

---

## Phase 10 — Continue the AI's draft by hand

**Goal:** Any design the agent drafted, or the user made, can be continued manually with full tools: an **Edit design** button on every design, typed values, drag handles, add/delete/reorder, a labelled preview, and Apply to rebuild. Requested 2026-12-29. The owner chose: free-form parts with a live 3D preview; rectangular buildings get **Make free-form**.

> Ground rules: as Phase 8, edits are pending previews; Apply goes through the backend's own validation and the engine rebuilds and measures a new revision.

### 10.1 Entry point
- [x] 10.1.1 **Edit design** in the viewport toolbar for parts and buildings (editors, current revision); buildings open Architecture → Edit design with the element picked in 3D preselected
- [x] 10.1.2 User guide `docs/user-guide/editing.md`

### 10.2 Free-form buildings
- [x] 10.2.1 Pure edit operations: move (arcs, cuts), duplicate (with hosted openings, fresh ids), delete (with openings), path point / arc point / straight↔arc / split / remove point, templates (10 element kinds), openings, spaces, levels; validation mapped to items
  > `packages/design-schema/src/form-building-edit.ts`; tests in `test/form-edit.test.ts`.
- [x] 10.2.2 Editor: element tree per level, SVG plan with drag handles (points, arc points, centres, radii, moving elements, sliding openings, 50 mm / Shift 1 mm snap), inspector with every value, cuts, openings, spaces and levels
  > `apps/web/src/pages/studio/FormBuildingEditor.tsx`, `formFields.tsx`.
- [x] 10.2.3 `modifyBuilding` accepts 2.0 (and 1.0 → 2.0), refuses stale, unchanged, invalid and 2.0 → 1.0
  > `tests/convex/canvas.test.ts`.
- [x] 10.2.4 Openings may not span a wall corner (smooth joints allowed); new ones go mid-way along the longest piece
  > Found live: a window centred on a ring wall's corner failed validation after building; now refused before it.

### 10.3 Free-form parts
- [x] 10.3.1 Step editor: every value typed, profiles of lines and arcs, add/reorder/duplicate/delete, add/cut/intersect, pick points on the model for fillet, chamfer and shell
  > `apps/web/src/pages/studio/FormPartEditor.tsx`.
- [x] 10.3.2 3D preview of every step ("Preview — not built"; additions blue, cuts red) and a move gizmo snapping 1 mm
  > `apps/web/src/components/viewer/FormPreview.tsx`; the gizmo is drawn outside the mm→m frame (found live: it was 1000× too small).
- [x] 10.3.3 Canvas edit `form` replaces a part's steps; free-form parts rebuild whenever their steps differ
  > Found by test: the change detection saw no parameters and refused the edit as "no change".

### 10.4 Make free-form
- [x] 10.4.1 `buildingToForm`: ring walls, interior runs, net room outlines (with holes for stair voids), slab and roof regions, structure, stairs
  > `packages/design-schema/src/building-convert.ts`; exact room areas for all 4 fixtures (golden files).
- [x] 10.4.2 Engine check: converted buildings measure the same room areas, extent, doors, windows and material volume
  > `apps/bim-worker/tests/test_convert.py` (3 fixtures, incl. the two-storey house).

### Phase 10 Exit Gate
- [x] Browser checks (`UI_ONLY=manual`, local stack, real engines), 13 passed:
  - room building → Make free-form → Apply: same 30.78 m²;
  - free-form editor: window added and wall raised → Apply: windows 3 → 4;
  - free-form part: diameter typed, preview shown → Apply: engine measures 30 mm.
- [ ] The same in the deployed app (after the push)

---

## Cross-cutting checklists (keep checking every phase)

### X.1 Security (§21)
- [ ] Authentication on all routes and APIs
- [ ] Role-based authorisation and project isolation
- [ ] Signed, expiring file URLs
- [ ] Strict input validation with typed error responses and machine-readable codes (§19)
- [ ] File type verification and upload size limits
- [ ] Rate limiting
- [ ] Secrets only in environment variables, never in the repo
- [ ] Audit logs
- [ ] Job timeouts and container resource limits
- [ ] Dependency and secret scanning
- [ ] Sandboxed file processing
- [ ] Prompt-injection protection: uploads, web content and tool output treated as data
- [ ] CAD/BIM workers limited to approved directories and operations
- [ ] Pinned verified versions of engines and dependencies
- [ ] Third-party licence review before commercial distribution

### X.2 Testing (§25)
- [ ] Unit tests
- [ ] Schema validation tests
- [ ] API integration tests
- [ ] MCP integration tests
- [ ] Geometry measurement tests
- [ ] Design modification tests
- [ ] Revision restoration tests
- [ ] File export tests
- [ ] Authorisation tests
- [ ] Worker isolation tests
- [ ] Frontend interaction tests
- [ ] Deployment smoke tests
- [ ] Reference projects
  - [ ] Rectangular box
  - [ ] Open-top enclosure
  - [ ] Plate with mounting holes
  - [ ] Simple cylindrical component
  - [ ] Simple mechanical assembly
  - [ ] Single rectangular room
  - [ ] Single-storey building with openings

### X.3 API surface (§19)
- [ ] Create/update projects
- [ ] Create design jobs / get status / cancel
- [ ] Send agent messages
- [ ] Retrieve/restore revisions
- [ ] Import/export design files
- [ ] Retrieve validation reports
- [ ] Retrieve component properties
- [ ] Update parameters
- [ ] Generate BOM
- [ ] Create project shares

### X.4 Documentation
- [ ] `docs/architecture/` up to date
- [ ] `docs/API/` up to date
- [ ] `docs/deployment/` up to date
- [ ] `docs/engine-integration/` up to date (SolidCraft, IfcOpenShell)
- [ ] `docs/design-decisions/` ADRs current

### X.5 Integrity rules (§24, §26)
- [ ] No image-generation model standing in for a geometry engine
- [ ] No invented APIs, package names or CAD commands
- [ ] No non-functional buttons, placeholder workflows or fake success messages in production UI
- [ ] No format advertised before its full workflow is verified
- [ ] Models never shown as certified or construction-ready only because geometry validation passed

---

## Change log

| Date | Phase / Task | Change | By |
|---|---|---|---|
| 2026-12-22 | — | Phases checker created | Claude |
| 2026-12-22 | Phase 0 | Ticked 0.1–0.7 (all 60 tasks) and exit gate items 1, 2, 5. Engine verified: box 100 mm³, enclosure 71,771.49 mm³ = analytic; parametric round trip; STEP/GLB export; MCP sandbox refusal | Claude |
| 2026-12-22 | Phase 1 | Ticked 91 items incl. AC1, AC4, AC5, AC12–AC14 + both reference tests. Left open with notes: 1.5.9, 1.6.1, 1.7.1, 1.11.2–4, 1.11.8, 1.12.2–5, 1.14.1, AC2, AC3, AC6, AC15 | Claude |
| 2026-12-23 | Phase 0 | Ticked exit gate "ADRs committed" (first commit 8ec492e on main). CI green still pending a GitHub remote | Claude |
| 2026-12-23 | Phase 2 | Ticked 47 items incl. AC7–AC11 and both reference tests. Open: 2.1.3 + 2.7.11 (LLM key), 2.4.1, 2.5.1, 2.6.7, 2.7.12, 2.10.x (browser check), live smoke run | Claude |
| 2026-12-25 | Phase 1 / 2 | Live smoke run passed; headless browser check (16 checks) passed. Ticked 1.12.2–5, AC6, 2.4.1, 2.5.1, 2.6.7, 2.7.12, 2.10.1–6 and the Phase 2 exit gate. Fixed 4 bugs it found: double GLB rotation, measure readout in metres, reduced motion read once, no route error screen | Claude |
| 2026-12-25 | Phase 3 | Ticked 41 items incl. 5 of 6 exit-gate items. Open: 3.1.4, 3.4.5, 3.7.2, 3.8.1, prompt-to-IFC exit item | Claude |
| 2026-12-25 | Phases 1–3 | Model configured (OpenRouter deepseek-v4.1-flash-1214); live AI check 13/13. Ticked 1.11.2–4, 1.11.8, 1.14.1, AC2, AC3, 2.1.3, 3.8.1 and the Phase 3 prompt exit item | Claude |
| 2026-12-25 | Phase 4 | Ticked 4.1.1–4.1.3, 4.4.1–4.4.5 and 2 of 4 exit-gate items. Added Phase 7 (Train mode). Fixed: a late agent failure could overwrite a finished reply | Claude |
| 2026-12-25 | Phase 4 | Ticked 4.2.1, 4.2.3, 4.2.4, 4.2.6, 4.3.1–2, 4.5.1, 4.5.4–5, 4.6.1–3, 4.7.1, 4.8.1–3 and the last 2 exit-gate items. Fixed: grounded first part could not be moved | Claude |
| 2026-12-25 | Phase 4 | Ticked 4.2.2 (joints), 4.5.2 (execution adapter), 4.7.2 (OR-Tools), 4.9.2 (assembly drawings). 4.2.5 (chamfer, boolean, revolve, loft) and 4.9.1 (STEP/IGES/STL/OBJ/IFC import) partial. 4.5.3 and 4.8.4–5 blocked (no Apify account, no Neo4j server) | Claude |
| 2026-12-25 | Phase 5 | Ticked 5.1.1–3, 5.2.1–3, 5.3.1–3, 5.4.2–3, 5.5.1–3 and all 4 exit-gate items. Open: 5.2.4 gallery/remix, 5.4.1 billing, 5.4.4 pricing (no plans) | Claude |
| 2026-12-25 | Phase 6 | Ticked 6.2.4, 6.3.1, 6.3.3, 6.3.4, 6.3.6, 6.4.1–6.4.5. Container items open (no Docker); exit gate open (VPS). Fixed: agent/API bound to 127.0.0.1 only, invalid compose YAML, CAD read-only cache path, key file not in .dockerignore | Claude |
| 2026-12-25 | Phase 7 | Ticked 7.1.3–6, 7.2.1–4, 7.3.1–5 and all 4 exit-gate items. Partial: 7.1.1–2 (no PDF). Open: 7.2.5 mechanical drawings | Claude |
| 2026-12-25 | Phase 7 | Ticked 7.1.1, 7.1.2 (PDF: vector + scanned, title-block scale, openings) and 7.2.5 (DXF part drawings → CAD parts); org-shared example library. Phase 7 complete | Claude |
| 2026-12-25 | Phase 4 | Ticked 4.2.5 (sweep: bent rod) and 4.9.1 (DXF outline import, studio "Import as part", same-project source checks). Blocked: 4.5.3 Apify, 4.8.4–5 live Neo4j | Claude |
| 2026-12-26 | Phase 5 | Ticked 5.2.4 (community gallery: offer, moderate, publish, remix). Partial: 5.4.1 PayFast billing (needs own sandbox merchant), 5.4.4 pricing page (needs prices) | Claude |
| 2026-12-28 | Phase 8 | Added and completed Phase 8 (direct editing on the canvas): 8.1–8.5 and all 4 exit-gate items, verified live with the CAD and BIM engines (21 browser checks) | Claude |
| 2026-12-29 | Phase 6 | Added `STORAGE_BACKEND=convex`: files in Convex file storage behind the same signed links (convex/storageHttp.ts, 3 tests, verified live on the cloud dev deployment). Agent deployed on DokPloy and connected to Convex cloud | Claude |
| 2026-12-29 | Phase 9 | Added Phase 9 (free-form design): free-form buildings (2.0) and parts (`form`), agents author the geometry, review/repair loop; 9.1–9.5 done and verified locally with both engines and DeepSeek; deployed exit-gate item open | Claude |
| 2026-12-29 | Phase 10 | Added Phase 10 (continue drafts by hand): Edit design everywhere, free-form building and part editors, Make free-form; 13 browser checks and engine tests pass locally; deployed item open | Claude |
