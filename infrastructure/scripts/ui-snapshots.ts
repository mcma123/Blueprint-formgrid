/**
 * Headless visual check of the studio against the running local stack.
 *
 * Creates a throwaway test account on the local Convex deployment, builds the
 * Pi enclosure reference, applies one edit (so History has two revisions),
 * then drives an installed Chrome/Edge over the DevTools protocol and saves a
 * screenshot of each workspace mode to .data/ui-snapshots/.
 *
 * No browser download: it uses the browser already installed (CHROME_PATH to
 * override). Local development only; never point it at a shared deployment.
 *
 *   CONVEX_URL=http://127.0.0.1:3210 WEB_URL=http://127.0.0.1:5180 tsx infrastructure/scripts/ui-snapshots.ts
 */
import { ConvexHttpClient } from "convex/browser";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

const convexUrl = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
const webUrl = process.env.WEB_URL ?? "http://127.0.0.1:5180";
const host = new URL(webUrl).hostname;
if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) {
  throw new Error(`ui-snapshots only runs against a local web app, not ${webUrl}`);
}
const outDir = resolve(".data/ui-snapshots");
mkdirSync(outDir, { recursive: true });

const BROWSERS = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter((p): p is string => Boolean(p));
const browserPath = BROWSERS.find((p) => existsSync(p));
if (!browserPath) throw new Error("No Chrome or Edge found; set CHROME_PATH");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- data: a test account with two revisions ----------
const client = new ConvexHttpClient(convexUrl);
const suffix = randomBytes(4).toString("hex");
const uiUser = { username: `ui_check_${suffix}`, password: randomBytes(18).toString("base64url") };
const signUp = await client.mutation(api.auth.signUpWithUsernamePassword, uiUser);
if (signUp.status !== "complete") throw new Error(`sign-up failed: ${JSON.stringify(signUp)}`);
client.setAuth(signUp.tokens.accessToken);
/** The run is long: the script's own API client signs in again before later sections. */
async function refreshClient() {
  const r = await new ConvexHttpClient(convexUrl).mutation(
    api.auth.signInWithUsernamePassword,
    uiUser,
  );
  if (r.status === "complete") client.setAuth(r.tokens.accessToken);
}

const projectId = await client.mutation(api.projects.create, {
  name: `UI check enclosure ${suffix}`,
  category: "electronics_enclosure",
});
const first = await client.mutation(api.specifications.submitManual, {
  projectId,
  componentType: "enclosure",
  name: "Pi 4 enclosure",
  parameters: {
    length: 100,
    width: 75,
    height: 35,
    wallThickness: 2.5,
    holeDiameter: 2.7,
    holeSpacingX: 58,
    holeSpacingY: 49,
    ventSlotCount: 6,
    ventSlotWidth: 3,
    ventSlotHeight: 12,
  },
});

async function waitJob(jobId: Id<"designJobs">) {
  for (let i = 0; i < 240; i++) {
    const j = await client.query(api.designJobs.get, { jobId });
    if (j && ["completed", "failed", "cancelled"].includes(j.status)) return j;
    await sleep(1000);
  }
  throw new Error(`job ${jobId} did not finish`);
}
const job1 = await waitJob(first.jobId);
if (job1.status !== "completed") throw new Error(`build failed: ${job1.status}`);
const edit = await client.mutation(api.specifications.modifyParameters, {
  projectId,
  baseRevisionId: job1.revisionId!,
  edits: [{ key: "length", value: 120, unit: "mm" }],
});
const job2 = await waitJob(edit.jobId);
if (job2.status !== "completed") throw new Error(`edit failed: ${job2.status}`);
console.log(`project ${projectId}: revisions 1 and 2 built`);

// ---------- browser over the DevTools protocol ----------
const port = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), "formgrid-ui-"));
const browser = spawn(
  browserPath,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1600,1000",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "about:blank",
  ],
  { stdio: "ignore" },
);

let wsUrl = "";
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
  } catch {
    /* browser still starting */
  }
  if (!wsUrl) await sleep(200);
}
if (!wsUrl) throw new Error("browser DevTools endpoint did not come up");

const ws = new WebSocket(wsUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 1;
const pending = new Map<number, (v: { result?: unknown; error?: unknown }) => void>();
const errors: string[] = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(String(ev.data)) as {
    id?: number;
    method?: string;
    params?: { exceptionDetails?: { text?: string; exception?: { description?: string } } };
    result?: unknown;
    error?: unknown;
  };
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)!(msg);
    pending.delete(msg.id);
  } else if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params?.exceptionDetails;
    errors.push(d?.exception?.description ?? d?.text ?? "exception");
  }
};
function cdp<T = unknown>(method: string, params: object = {}): Promise<T> {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r, j) =>
    pending.set(id, (m) => (m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result as T))),
  );
}
async function evaluate<T>(expression: string): Promise<T> {
  const r = await cdp<{ result: { value: T } }>("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return r.result.value;
}
async function waitFor(expression: string, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evaluate<boolean>(`Boolean(${expression})`)) return true;
    await sleep(250);
  }
  return false;
}
async function shot(name: string) {
  const r = await cdp<{ data: string }>("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(r.data, "base64"));
  console.log(`saved ${file}`);
}
/** Route errors seen (backend timeouts under load); the page recovers by reloading. */
const recovered: string[] = [];
async function recoverIfErrorScreen(): Promise<boolean> {
  const msg = await evaluate<string>(`document.querySelector('[role=alert]')?.innerText ?? ''`);
  if (!/could not be loaded/.test(msg)) return false;
  recovered.push(msg.replace(/\s+/g, " ").slice(0, 160));
  await shot(`route-error-${recovered.length}`);
  await cdp("Page.reload");
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  return true;
}
async function clickMode(label: string) {
  await recoverIfErrorScreen();
  const ok = await evaluate<boolean>(`(() => {
    const nav = document.querySelector('nav[aria-label="Workspace modes"]');
    const b = [...(nav?.querySelectorAll('button,[role=tab]') ?? [])].find(e => e.textContent.trim() === ${JSON.stringify(label)});
    b?.click(); return Boolean(b);
  })()`);
  if (!ok) throw new Error(`mode tab "${label}" not found`);
}

const text = () => evaluate<string>("document.body.innerText");
async function clickButton(match: string) {
  const ok = await evaluate<boolean>(`(() => {
    const t = ${JSON.stringify(match)};
    const b = [...document.querySelectorAll('[role=toolbar] button, button')].find(e =>
      e.textContent.trim().toLowerCase() === t.toLowerCase() || e.title === t || e.getAttribute('aria-label') === t);
    b?.click(); return Boolean(b);
  })()`);
  if (!ok) throw new Error(`button "${match}" not found`);
}
async function selectValue(label: string, value: string) {
  await evaluate(`(() => {
    const s = document.querySelector('select[aria-label=${JSON.stringify(label)}]');
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    set.call(s, ${JSON.stringify(value)});
    s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}
async function canvasBox() {
  return evaluate<{ x: number; y: number; w: number; h: number }>(`(() => {
    const r = document.querySelector('canvas').getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`);
}
async function mouse(type: string, x: number, y: number, buttons = 1) {
  await cdp("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && buttons === 0 ? "none" : "left",
    buttons,
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
}
async function clickAt(x: number, y: number) {
  await mouse("mouseMoved", x, y, 0);
  await mouse("mousePressed", x, y);
  await mouse("mouseReleased", x, y, 0);
  await sleep(300);
}
/** Screenshot of the 3D canvas only, so changing page text cannot affect comparisons. */
async function canvasPixels(): Promise<string> {
  const b = await canvasBox();
  const r = await cdp<{ data: string }>("Page.captureScreenshot", {
    format: "png",
    clip: { x: b.x, y: b.y, width: b.w, height: b.h, scale: 1 },
  });
  return r.data;
}

/**
 * Clicks a view preset and counts rendered frames in which the camera transition was running,
 * using the viewer's dev-only probe (screenshots are too slow to sample a 0.45 s animation).
 */
async function animatedFrames(preset: string): Promise<number> {
  return evaluate<number>(`new Promise((done) => {
    const b = [...document.querySelectorAll('[role=toolbar] button')].find(e => e.textContent.trim() === ${JSON.stringify(preset)});
    let n = 0; const t0 = performance.now();
    const tick = () => { if (window.__fgCameraAnimating) n++; performance.now() - t0 < 1500 ? requestAnimationFrame(tick) : done(n); };
    b.click(); requestAnimationFrame(tick);
  })`);
}

async function viewportChecks() {
  const box = await canvasBox();
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;

  // Orbit (drag) changes the picture.
  const before = await canvasPixels();
  await mouse("mouseMoved", cx - 100, cy, 0);
  await mouse("mousePressed", cx - 100, cy);
  for (let i = 1; i <= 10; i++) await mouse("mouseMoved", cx - 100 + i * 20, cy + i * 4);
  await mouse("mouseReleased", cx + 100, cy + 40, 0);
  await sleep(600);
  check("orbit by mouse drag changes the view", (await canvasPixels()) !== before);

  // Standard views and the camera transition.
  const animated = await animatedFrames("front");
  await shot("10-view-front");
  check(
    "front view preset: animated camera transition",
    animated >= 2,
    `${animated} animating frames`,
  );
  await clickButton("top");
  await sleep(1500);
  await shot("11-view-top");

  // Reduced motion: the preset jumps straight to the end frame.
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  const mq = await evaluate<boolean>("matchMedia('(prefers-reduced-motion: reduce)').matches");
  const jumped = await animatedFrames("iso");
  await sleep(300);
  await shot("11b-iso-reduced-motion");
  check(
    "reduced motion: view change jumps, no animated frames",
    mq && jumped === 0,
    `media=${mq}, ${jumped} animating frames`,
  );
  await cdp("Emulation.setEmulatedMedia", { features: [] });

  // Perspective / orthographic.
  await clickButton("Perspective");
  check("projection toggles to orthographic", /orthographic/i.test(await text()));
  await sleep(800);
  await shot("12-orthographic");
  await clickButton("Orthographic");

  // Wireframe and transparency.
  await clickButton("Wireframe");
  await sleep(800);
  await shot("13-wireframe");
  await clickButton("Wireframe");
  await clickButton("Transparency");
  await sleep(800);
  await shot("14-transparent");
  await clickButton("Transparency");

  // Section plane.
  await selectValue("Section plane", "x");
  check(
    "section plane on, labelled as display clipping",
    await waitFor(`/display clipping only/i.test(document.body.innerText)`, 5000),
  );
  await sleep(800);
  await shot("15-section-x");
  await selectValue("Section plane", "off");

  // Hide and isolate the body.
  const bodyName = await evaluate<string>(
    `([...document.querySelectorAll('button[title^="Isolate "]')][0]?.title ?? '').replace('Isolate ', '')`,
  );
  if (bodyName) {
    const full = await canvasPixels();
    await clickButton(`Hide ${bodyName}`);
    await sleep(600);
    const hidden = await canvasPixels();
    await shot("16-hidden");
    await clickButton(`Show ${bodyName}`);
    await clickButton(`Isolate ${bodyName}`);
    await sleep(400);
    const isolatedOn = await evaluate<boolean>(
      `document.querySelector('button[title="Show all bodies"]')?.getAttribute('aria-pressed') === 'true'`,
    );
    await clickButton("Show all bodies");
    check("hide removes the body from the view; isolate toggles", full !== hidden && isolatedOn);
  } else check("hide / isolate controls listed per body", false, "no body buttons");

  // Selection: click the model, properties panel names the object.
  await clickButton("iso");
  await sleep(1500);
  await clickAt(cx, cy);
  await sleep(600);
  const sel = await text();
  check(
    "clicking the model selects it in the properties panel",
    !/None \(click the model\)/.test(sel),
  );
  await shot("17-selected");

  // Measurement: two picks on the model give a distance.
  await selectValue("Measure", "distance");
  await clickAt(cx - 60, cy - 20);
  await clickAt(cx + 60, cy + 30);
  await sleep(500);
  const m = await evaluate<string>(`document.querySelector('[role=status]')?.innerText ?? ''`);
  const dist = Number(/([\d.]+) mm \(/.exec(m)?.[1] ?? NaN);
  check(
    "distance measurement from two picks, in CAD mm",
    dist > 5 && dist < 200,
    m.replace(/\s+/g, " "),
  );
  await shot("18-measure");
  await selectValue("Measure", "off");

  // Feature timeline tab.
  await clickButton("Feature timeline");
  check(
    "feature timeline lists engine features by group",
    await waitFor(
      `/Mounting holes/.test(document.body.innerText) && /Shell1|Shell/.test(document.body.innerText)`,
      5000,
    ),
  );
  await shot("19-timeline");

  // Camera kept across a revision update: top view, then a new revision arrives.
  await clickButton("top");
  await sleep(1500);
  // The browser refreshes (and rotates) the shared session; use its current access token.
  const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
  client.setAuth(await evaluate<string>(`localStorage.getItem("__convexAuthJWT_${ns}")`));
  const rev = await client.query(api.projects.get, { projectId });
  const ed = await client.mutation(api.specifications.modifyParameters, {
    projectId,
    baseRevisionId: rev!.currentRevisionId!,
    edits: [{ key: "width", value: 90, unit: "mm" }],
  });
  const j = await waitJob(ed.jobId);
  await waitFor(
    `/REV 3/.test(document.body.innerText) || /could not be loaded/.test(document.body.innerText)`,
    30000,
  );
  if (await recoverIfErrorScreen()) {
    await clickMode("3D Model");
    await waitFor(`/REV 3/.test(document.body.innerText)`, 30000);
  }
  await sleep(2500);
  await shot("20-after-revision-3-top-view-kept");
  check(
    "revision 3 arrives in the open viewer",
    j.status === "completed" && /REV 3/.test(await text()),
  );
}

/** Phase 4: an assembly built by the CAD worker, seen in the Assembly mode. */
async function assemblyChecks() {
  const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
  client.setAuth(await evaluate<string>(`localStorage.getItem("__convexAuthJWT_${ns}")`));
  const pid = await client.mutation(api.projects.create, {
    name: `UI check assembly ${suffix}`,
    category: "mechanical",
  });
  const { jobId } = await client.mutation(api.specifications.submitSpec, {
    projectId: pid,
    spec: {
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Post on plate",
      units: "mm",
      components: [
        {
          id: "plate",
          type: "box",
          name: "Base plate",
          parameters: { length: 100, width: 60, height: 10 },
        },
        {
          id: "post",
          type: "cylinder",
          name: "Post",
          parameters: { diameter: 20, height: 50 },
          placement: { position: [50, 30, 10] },
        },
      ],
      relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
    },
  });
  const j = await waitJob(jobId);
  check("assembly built by the CAD worker", j.status === "completed", j.status);
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${pid}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await waitFor(
    `[...document.querySelectorAll('nav[aria-label="Workspace modes"] button')].some(b => b.textContent.trim() === "Assembly")`,
    20000,
  );
  await clickMode("Assembly");
  check(
    "Assembly mode lists the parts, no interference, and what each change affects",
    await waitFor(
      `/Base plate/.test(document.body.innerText) && /no two parts overlap/i.test(document.body.innerText) && /Changing it affects/i.test(document.body.innerText) && /Post/.test(document.body.innerText)`,
      15000,
    ),
  );
  await shot("40-assembly");
  await clickButton("Isolate in 3D");
  check(
    "isolating a part switches to the 3D model",
    await waitFor(`document.querySelector('canvas')`, 20000),
  );
  await sleep(2000);
  await shot("41-assembly-isolated");
}

/** Phase 3: an architectural project built by the BIM worker, seen in the studio. */
async function buildingChecks() {
  const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
  client.setAuth(await evaluate<string>(`localStorage.getItem("__convexAuthJWT_${ns}")`));
  const spec = JSON.parse(
    readFileSync(
      resolve("packages/design-schema/fixtures/buildings/three-bedroom-house.json"),
      "utf8",
    ),
  ) as unknown;
  const pid = await client.mutation(api.projects.create, {
    name: `UI check house ${suffix}`,
    category: "architectural",
  });
  const { jobId } = await client.mutation(api.specifications.submitBuilding, {
    projectId: pid,
    spec,
  });
  const j = await waitJob(jobId);
  check("house built by the BIM worker", j.status === "completed", j.status);
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${pid}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  const modes = await evaluate<string>(
    `[...document.querySelectorAll('nav[aria-label="Workspace modes"] button,[role=tab]')].map(b=>b.textContent.trim()).join('|')`,
  );
  check(
    "architectural projects get the Architecture mode, not Parts/2D Blueprint",
    /Architecture/.test(modes) && !/Parts|2D Blueprint/.test(modes),
    modes,
  );

  await clickMode("Architecture");
  check(
    "floor plan sheet derived from the IFC is shown",
    await waitFor(
      `[...document.images].some(i => i.alt.startsWith('Drawing: plan') && i.complete && i.naturalWidth > 0)`,
      30000,
    ),
  );
  await sleep(800);
  await shot("30-arch-plan");
  for (const [tab, alt, name] of [
    ["Elevations", "Drawing: elevations", "31-arch-elevations"],
    ["Section A–A", "Drawing: section", "32-arch-section"],
  ] as const) {
    await clickButton(tab);
    check(
      `${tab} sheet shown`,
      await waitFor(
        `[...document.images].some(i => i.alt.startsWith(${JSON.stringify(alt)}) && i.complete && i.naturalWidth > 0)`,
        30000,
      ),
    );
    await sleep(600);
    await shot(name);
  }
  await clickButton("Room schedule (8)");
  check(
    "room schedule lists 8 rooms with IFC areas",
    await waitFor(
      `/Double garage/.test(document.body.innerText) && /36\\.32 m²/.test(document.body.innerText)`,
      10000,
    ),
  );
  await evaluate(
    `[...document.querySelectorAll('tr')].find(r => r.textContent.includes('Bedroom 1'))?.click()`,
  );
  check(
    "selecting a room shows its IfcSpace in the properties panel",
    await waitFor(
      `/IfcSpace GlobalId/.test(document.body.innerText) && /16\\.431 m²/.test(document.body.innerText)`,
      5000,
    ),
  );
  await shot("33-arch-schedule");

  await clickMode("3D Model");
  check(
    "IFC-derived GLB renders",
    await waitFor(
      `document.querySelector('canvas') && !document.body.innerText.includes('Loading model')`,
      45000,
    ),
  );
  check(
    "storey filter offered for buildings",
    await waitFor(`document.querySelector('select[aria-label="Storey"]')`, 5000),
  );
  await sleep(2500);
  const box = await canvasBox();
  await clickAt(box.x + box.w / 2, box.y + box.h / 2);
  check(
    "clicking a building element shows its IFC class and GlobalId",
    await waitFor(
      `/IFC class/.test(document.body.innerText) && /GlobalId/.test(document.body.innerText)`,
      5000,
    ),
  );
  await shot("34-arch-3d");

  await clickMode("Quantities");
  check(
    "Quantities lists walls, doors and windows measured from the IFC",
    await waitFor(
      `/Quantities/i.test(document.body.innerText) && /Walls/.test(document.body.innerText) && /Windows/.test(document.body.innerText)`,
      15000,
    ),
  );
  await shot("37-arch-quantities");

  await clickMode("Validation");
  check(
    "validation groups rooms, openings and the IFC model",
    await waitFor(
      `/Rooms and floor areas/i.test(document.body.innerText) && /Openings/i.test(document.body.innerText) && /IFC model/i.test(document.body.innerText)`,
      10000,
    ),
  );
  await shot("35-arch-validation");

  await clickButton("Parameters");
  check(
    "building form offered under Parameters",
    await waitFor(
      `document.querySelector('input[aria-label="Room name"]') && /Build revision|No changes to build/i.test(document.body.innerText)`,
      10000,
    ),
  );
  await shot("36-arch-form");
}

/** Phase 5: sharing, reviews, dashboard collaboration panels, share-link route, operations. */
async function collabChecks() {
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${projectId}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickButton("Share");
  check(
    "Share dialog lists the owner and offers invitations and links",
    await waitFor(
      `/Share project/i.test(document.body.innerText) && /Invite by username/i.test(document.body.innerText) && /People and links/i.test(document.body.innerText)`,
      15000,
    ),
  );
  await clickButton("Create link");
  const link = (await waitFor(`document.querySelector('[data-testid=share-link]')`, 15000))
    ? await evaluate<string>(`document.querySelector('[data-testid=share-link]').innerText`)
    : "";
  check(
    "a share link is created and shown once",
    /\/app\/join\/[0-9a-f]{64}$/.test(link),
    link.replace(/[0-9a-f]{56}$/, "…"),
  );
  await sleep(500);
  await shot("40-share");
  await clickButton("Activity");
  check(
    "the owner sees the activity log",
    await waitFor(`/share\\.link\\.create/.test(document.body.innerText)`, 10000),
  );
  await shot("41-activity");
  await evaluate(`document.querySelector('dialog[open]')?.close(); true`);

  check(
    "Reviews panel shows on the revision",
    await waitFor(`/Not a certification/.test(document.body.innerText)`, 15000),
  );
  await selectValue("Review decision", "approved");
  await clickButton("Record review");
  check(
    "an approval is recorded with the reviewer's name",
    await waitFor(`/Approved by ui_check_/.test(document.body.innerText)`, 15000),
  );
  await sleep(500);
  await shot("42-reviews");

  await cdp("Page.navigate", { url: link });
  check(
    "the share-link route opens the project",
    await waitFor(`location.pathname === ${JSON.stringify(`/app/p/${projectId}`)}`, 20000),
  );

  await cdp("Page.navigate", { url: `${webUrl}/app` });
  check(
    "dashboard shows organisations and usage with limits",
    await waitFor(
      `/Organisations/i.test(document.body.innerText) && /Your usage, last 30 days/i.test(document.body.innerText) && /per 1 min/.test(document.body.innerText)`,
      20000,
    ),
  );
  await evaluate(`window.scrollTo(0, document.body.scrollHeight); true`);
  await sleep(600);
  await shot("43-dashboard-collab");

  await cdp("Page.navigate", { url: `${webUrl}/app/ops` });
  check(
    "operations page refuses a non-operator",
    await waitFor(`/operators only/.test(document.body.innerText)`, 20000),
  );
  const opsFile = ".data/ops-check.json";
  if (existsSync(opsFile)) {
    const { username, password } = JSON.parse(readFileSync(opsFile, "utf8"));
    const r = await new ConvexHttpClient(convexUrl).mutation(api.auth.signInWithUsernamePassword, {
      username,
      password,
    });
    if (r.status === "complete") {
      const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
      await evaluate(`localStorage.setItem(${JSON.stringify(`__convexAuthJWT_${ns}`)}, ${JSON.stringify(r.tokens.accessToken)});
        localStorage.setItem(${JSON.stringify(`__convexAuthRefreshToken_${ns}`)}, ${JSON.stringify(r.tokens.refreshToken)}); true`);
      await cdp("Page.reload");
      check(
        "operations dashboard: live workers, job metrics and alert state",
        await waitFor(
          `/Workers alive/i.test(document.body.innerText) && /solidcraft/.test(document.body.innerText) && (document.querySelector('[data-testid=no-alerts]') || document.querySelector('[data-testid=alert]'))`,
          20000,
        ),
      );
      await sleep(600);
      await shot("44-ops");
    } else check("operator account signs in", false, r.status);
  } else check("operator account exists (run pnpm smoke:collab first)", false);
}

/** Sets a React-controlled input by test id and commits it (blur), as a user typing does. */
async function commitInput(testId: string, value: string) {
  const ok = await evaluate<boolean>(`(() => {
    const el = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
    if (!el) return false;
    el.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.blur();
    // Headless pages may not hold focus, so blur() can be silent: send the focus-out too
    // (fields that commit on blur, Phase 10).
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`input ${testId} not found`);
  await sleep(300);
}
async function ctrlKey(key: string) {
  const code = `Key${key.toUpperCase()}`;
  const vk = key.toUpperCase().charCodeAt(0);
  for (const type of ["keyDown", "keyUp"] as const)
    await cdp("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      modifiers: 2,
      windowsVirtualKeyCode: vk,
    });
  await sleep(300);
}
const applyCount = () =>
  evaluate<number>(
    `(() => { const t = document.querySelector('[data-testid=apply-bar]')?.innerText ?? ''; const m = /(\\d+) changes?/i.exec(t); return m ? Number(m[1]) : 0; })()`,
  );
async function waitNewRevision(pid: Id<"projects">, before: string | undefined) {
  for (let i = 0; i < 300; i++) {
    // Builds can outlast the test token: refresh it as the wait goes on.
    if (i > 0 && i % 30 === 0) await refreshClient();
    const p = await client.query(api.projects.get, { projectId: pid });
    if (p.currentRevisionId && p.currentRevisionId !== before) return p.currentRevisionId;
    await sleep(1000);
  }
  const jobs = await client.query(api.designJobs.list, { projectId: pid }).catch(() => []);
  throw new Error(
    `no new revision; latest job: ${JSON.stringify((jobs as unknown[])[0] ?? null).slice(0, 600)}`,
  );
}
const size = (r: { measured: { bboxMin: number[]; bboxMax: number[] } }) =>
  r.measured.bboxMax.map((v, i) => +(v - (r.measured.bboxMin[i] ?? 0)).toFixed(3));

/** Phase 10: continue a design by hand (Make free-form, free-form building and part editors). */
async function manualChecks() {
  // --- 1. A room building: Edit design → Make free-form → Apply; same rooms, now free-form.
  await refreshClient();
  const studioSpec = JSON.parse(
    readFileSync(
      resolve("packages/design-schema/fixtures/buildings/single-storey-openings.json"),
      "utf8",
    ),
  );
  const bp = await client.mutation(api.projects.create, {
    name: `UI check manual building ${suffix}`,
    category: "architectural",
  });
  const { jobId: bj } = await client.mutation(api.specifications.submitBuilding, {
    projectId: bp,
    spec: studioSpec,
  });
  await waitJob(bj);
  const b1 = (await client.query(api.projects.get, { projectId: bp })).currentRevisionId;
  const r1 = await client.query(api.revisions.get, { revisionId: b1! });
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${bp}` });
  await waitFor(`document.querySelector('[data-testid=edit-toggle]')`, 45000);
  check(
    "Edit design is offered on a building",
    /Edit design/i.test(
      await evaluate<string>(`document.querySelector('[data-testid=edit-toggle]').innerText`),
    ),
  );
  await evaluate(`document.querySelector('[data-testid=edit-toggle]').click()`);
  check(
    "Edit design opens the plan editor with Make free-form",
    await waitFor(`document.querySelector('[data-testid=make-free-form]')`, 15000),
  );
  await shot("70-manual-room-plan");
  await evaluate(`document.querySelector('[data-testid=make-free-form]').click()`);
  check(
    "Make free-form shows the free-form editor",
    await waitFor(
      `document.querySelector('[data-testid=form-building-editor]') && document.querySelector('[data-testid=form-plan]')`,
      10000,
    ),
  );
  await sleep(500);
  await shot("71-manual-made-free-form");
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  await refreshClient();
  const b2 = await waitNewRevision(bp, b1);
  const r2 = await client.query(api.revisions.get, { revisionId: b2 });
  check(
    "the free-form copy builds with the same rooms and floor area",
    (r2.specification?.spec as { schemaVersion?: string }).schemaVersion === "2.0" &&
      Math.abs((r2.building?.netFloorAreaM2 ?? 0) - (r1.building?.netFloorAreaM2 ?? -1)) < 0.01 &&
      r2.validation?.status !== "validation_failed",
    `${r1.building?.netFloorAreaM2} → ${r2.building?.netFloorAreaM2} m², ${r2.validation?.status}`,
  );

  // --- 2. The free-form editor: select a wall, add a window, raise it; Apply rebuilds.
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${bp}` });
  await waitFor(`document.querySelector('[data-testid=edit-toggle]')`, 45000);
  await evaluate(`document.querySelector('[data-testid=edit-toggle]').click()`);
  check(
    "a free-form building opens straight in the free-form editor",
    await waitFor(`document.querySelector('[data-testid=form-building-editor]')`, 15000),
  );
  const wallId = await evaluate<string>(
    `[...document.querySelectorAll('[data-testid^=form-tree-]')].map(e => e.dataset.testid.slice(10)).find(id => /EW/.test(id))`,
  );
  await evaluate(
    `document.querySelector('[data-testid=form-tree-' + ${JSON.stringify(wallId)} + ']').click()`,
  );
  check(
    "selecting a wall shows its exact values and drag handles",
    await waitFor(
      `document.querySelector('[data-testid=form-thickness]') && document.querySelector('[data-testid=handle-point-0]')`,
      5000,
    ),
  );
  await evaluate(`document.querySelector('[data-testid=form-add-window]').click()`);
  await sleep(300);
  await evaluate(
    `document.querySelector('[data-testid=form-tree-' + ${JSON.stringify(wallId)} + ']').click()`,
  );
  await commitInput("form-height", "3.2");
  check(
    "two pending changes, no problems",
    (await applyCount()) === 2 &&
      !(await evaluate<boolean>(`!!document.querySelector('[data-testid=edit-problems]')`)),
  );
  await shot("72-manual-free-form-edit");
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  await refreshClient();
  const b3 = await waitNewRevision(bp, b2);
  const r3 = await client.query(api.revisions.get, { revisionId: b3 });
  check(
    "Apply rebuilds: one more window, and the wall is measured 3.2 m high",
    (r3.building?.counts.IfcWindow ?? 0) === (r2.building?.counts.IfcWindow ?? 0) + 1 &&
      r3.validation?.status !== "validation_failed",
    `windows ${r2.building?.counts.IfcWindow} → ${r3.building?.counts.IfcWindow}, ${r3.validation?.status}`,
  );

  // --- 3. A free-form part: change a step's diameter in the 3D view; the engine measures it.
  await refreshClient();
  const pp = await client.mutation(api.projects.create, {
    name: `UI check manual part ${suffix}`,
    category: "mechanical",
  });
  const { jobId: pj } = await client.mutation(api.specifications.submitSpec, {
    projectId: pp,
    spec: {
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Knob",
      units: "mm",
      components: [
        {
          id: "part",
          type: "form",
          name: "Knob",
          form: {
            operations: [
              { op: "cylinder", base: [0, 0, 0], diameter: 20, height: 10 },
              { op: "cylinder", base: [0, 0, -1], diameter: 6, height: 12, mode: "cut" },
            ],
          },
        },
      ],
    },
  });
  await waitJob(pj);
  const p1 = (await client.query(api.projects.get, { projectId: pp })).currentRevisionId;
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${pp}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickMode("3D Model");
  await waitFor(
    `document.querySelector('canvas') && document.querySelector('[data-testid=edit-toggle]')`,
    45000,
  );
  await sleep(2500);
  await evaluate(`document.querySelector('[data-testid=edit-toggle]').click()`);
  check(
    "Edit design on a free-form part lists its steps",
    await waitFor(
      `document.querySelector('[data-testid=form-part-editor]') && document.querySelector('[data-testid=op1]')`,
      10000,
    ),
  );
  await evaluate(`document.querySelector('[data-testid=op0]').click()`);
  await waitFor(`document.querySelector('[data-testid=op0-diameter]')`, 5000);
  await commitInput("op0-diameter", "30");
  check(
    "a typed value is a pending change, shown as a preview in the view",
    (await applyCount()) === 1 &&
      (await waitFor(`/preview — not built/i.test(document.body.innerText)`, 5000)),
  );
  await sleep(800);
  await shot("73-manual-part-edit");
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  await refreshClient();
  const p2 = await waitNewRevision(pp, p1);
  const rp = await client.query(api.revisions.get, { revisionId: p2 });
  check(
    "Apply rebuilds: the engine measures the new 30 mm diameter",
    Math.abs((size(rp)[0] ?? 0) - 30) < 0.01,
    `measured ${size(rp).join(" × ")} mm`,
  );
}

/** Phase 8: editing on the canvas (3D handles, typed sizes, assembly moves, BOM quantities, plan). */
async function canvasChecks() {
  await refreshClient();

  // --- 1. Single part: handles on the enclosure, drag preview, typed value, undo/redo, apply.
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${projectId}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickMode("3D Model");
  await waitFor(
    `document.querySelector('canvas') && document.querySelector('[data-testid=edit-toggle]')`,
    45000,
  );
  await sleep(2500);
  await evaluate(`document.querySelector('[data-testid=edit-toggle]').click()`);
  check(
    "Edit mode shows size handles with their values on the 3D part",
    await waitFor(
      `document.querySelector('[data-testid=dim-label-length]') && window.__fgHandles && window.__fgHandles.length && /editing/i.test(document.querySelector('[data-testid=part-edit-panel]')?.innerText ?? '')`,
      15000,
    ),
  );
  await sleep(800);
  await shot("60-canvas-handles");
  const box = await canvasBox();
  const [hx, hy] = await evaluate<[number, number]>(`window.__fgHandles.length`);
  const labelBefore = await evaluate<string>(
    `document.querySelector('[data-testid=dim-label-length]').innerText`,
  );
  // Drag outwards (away from the canvas centre) by about 80 px.
  const dx = hx - box.w / 2;
  const dy = hy - box.h / 2;
  const n = Math.hypot(dx, dy) || 1;
  const sx = box.x + hx;
  const sy = box.y + hy;
  await mouse("mouseMoved", sx, sy, 0);
  await mouse("mousePressed", sx, sy);
  for (let i = 1; i <= 8; i++)
    await mouse("mouseMoved", sx + (dx / n) * i * 10, sy + (dy / n) * i * 10);
  await mouse("mouseReleased", sx + (dx / n) * 80, sy + (dy / n) * 80, 0);
  await sleep(600);
  const labelAfter = await evaluate<string>(
    `document.querySelector('[data-testid=dim-label-length]').innerText`,
  );
  check(
    "dragging the length handle changes the pending length and shows a preview outline",
    labelAfter !== labelBefore &&
      (await waitFor(`document.querySelector('[data-testid=preview-label]')`, 3000)) &&
      (await applyCount()) === 1,
    `${labelBefore} → ${labelAfter}`,
  );
  await shot("61-canvas-drag-preview");
  await clickButton("Discard");
  check("Discard drops the pending edit", (await applyCount()) === 0);

  await commitInput("edit-length", "130");
  check("typing a size adds one pending change", (await applyCount()) === 1);
  await ctrlKey("z");
  const undone = await applyCount();
  await ctrlKey("y");
  check(
    "Ctrl+Z / Ctrl+Y undo and redo the edit",
    undone === 0 && (await applyCount()) === 1,
    `undo → ${undone}`,
  );
  await commitInput("edit-length", "-5");
  check(
    "a negative size is refused in the field",
    await waitFor(
      `document.querySelector('[data-testid=edit-length]')?.getAttribute('aria-invalid') === 'true'`,
      3000,
    ),
  );
  const before1 = (await client.query(api.projects.get, { projectId })).currentRevisionId;
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  const rev1 = await waitNewRevision(projectId, before1);
  const r1 = await client.query(api.revisions.get, { revisionId: rev1 });
  check(
    "Apply rebuilds: the engine measures the new length",
    Math.abs((size(r1)[0] ?? 0) - 130) < 0.01,
    `measured ${size(r1).join(" × ")} mm`,
  );
  await sleep(3000);
  await shot("62-canvas-applied");

  // --- 2. Assembly: move a part on the canvas and change a quantity in the BOM, one apply.
  await refreshClient();
  const pid = await client.mutation(api.projects.create, {
    name: `UI check canvas assembly ${suffix}`,
    category: "mechanical",
  });
  const { jobId } = await client.mutation(api.specifications.submitSpec, {
    projectId: pid,
    spec: {
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Post on plate",
      units: "mm",
      components: [
        {
          id: "plate",
          type: "box",
          name: "Base plate",
          parameters: { length: 100, width: 60, height: 10 },
        },
        {
          id: "post",
          type: "cylinder",
          name: "Post",
          parameters: { diameter: 20, height: 50 },
          placement: { position: [50, 30, 10] },
        },
      ],
      relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
    },
  });
  const aj = await waitJob(jobId);
  check("canvas assembly built", aj.status === "completed", aj.status);
  const a0 = await client.query(api.revisions.get, { revisionId: aj.revisionId! });
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${pid}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickMode("3D Model");
  await waitFor(
    `document.querySelector('canvas') && document.querySelector('[data-testid=edit-toggle]')`,
    45000,
  );
  await sleep(2500);
  await evaluate(`document.querySelector('[data-testid=edit-toggle]').click()`);
  const ab = await canvasBox();
  let picked = "";
  for (const [fx, fy] of [
    [0.5, 0.5],
    [0.5, 0.6],
    [0.45, 0.55],
    [0.55, 0.45],
    [0.5, 0.4],
    [0.4, 0.6],
  ] as const) {
    await clickAt(ab.x + ab.w * fx, ab.y + ab.h * fy);
    picked = await evaluate<string>(
      `document.querySelector('[data-testid=part-edit-panel]')?.innerText ?? ''`,
    );
    if (/editing/i.test(picked)) break;
  }
  const pickedId = /editing base plate/i.test(picked)
    ? "plate"
    : /editing post/i.test(picked)
      ? "post"
      : null;
  check(
    "clicking a part of the assembly selects it for editing, with move arrows",
    !!pickedId && (await waitFor(`window.__fgHandles && window.__fgHandles['move-x']`, 5000)),
    picked.split("\n")[0],
  );
  await shot("63-canvas-assembly-selected");
  const partBefore = a0.assembly!.parts.find((p) => p.id === pickedId)!;
  const posX = Number(
    await evaluate<string>(`document.querySelector('[data-testid=edit-pos-x]')?.value ?? 'NaN'`),
  );
  await commitInput("edit-pos-x", String(posX + 10));
  await clickMode("Parts");
  check(
    "the BOM offers a quantity stepper for assembly parts",
    await waitFor(`document.querySelector('[data-testid=bom-qty-post]')`, 15000),
  );
  await clickButton("More post");
  check(
    "moving a part and changing a quantity are two pending changes",
    (await applyCount()) === 2,
    String(await applyCount()),
  );
  await shot("64-canvas-bom-quantity");
  const beforeA = (await client.query(api.projects.get, { projectId: pid })).currentRevisionId;
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  const revA = await waitNewRevision(pid, beforeA);
  const a1 = await client.query(api.revisions.get, { revisionId: revA });
  const partAfter = a1.assembly?.parts.find((p) => p.id === pickedId);
  const post = a1.assembly?.parts.find((p) => p.id === "post");
  check(
    "Apply rebuilds the assembly: the moved part measures 10 mm further along X, the post count is 2",
    !!partAfter &&
      Math.abs(partAfter.bboxMin[0]! - partBefore.bboxMin[0]! - 10) < 0.01 &&
      post?.quantity === 2,
    `${partBefore.bboxMin[0]} → ${partAfter?.bboxMin[0]}, post × ${post?.quantity}`,
  );

  // --- 3. Floor plan: drag a wall, try an overlap, add a window, apply.
  await refreshClient();
  const studioSpec = JSON.parse(
    readFileSync(
      resolve("packages/design-schema/fixtures/buildings/single-storey-openings.json"),
      "utf8",
    ),
  ) as unknown;
  const bp = await client.mutation(api.projects.create, {
    name: `UI check plan ${suffix}`,
    category: "architectural",
  });
  const bj = await waitJob(
    (await client.mutation(api.specifications.submitBuilding, { projectId: bp, spec: studioSpec }))
      .jobId,
  );
  check("plan project built by the BIM worker", bj.status === "completed", bj.status);
  const b0 = await client.query(api.revisions.get, { revisionId: bj.revisionId! });
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${bp}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickMode("Architecture");
  await waitFor(
    `[...document.querySelectorAll('button,[role=tab]')].some(b => b.textContent.trim() === 'Edit plan')`,
    20000,
  );
  await clickButton("Edit plan");
  check(
    "the Edit plan sheet shows the editable floor plan",
    await waitFor(`document.querySelector('[data-testid=plan-svg] [data-room=studio]')`, 15000),
  );
  await sleep(600);
  await shot("65-plan-editor");
  // Drag the studio's north wall up by 500 mm.
  const edge = await evaluate<{ x: number; y: number; pxPerUnit: number }>(`(() => {
    const svg = document.querySelector('[data-testid=plan-svg]');
    const r = svg.querySelector('[data-edge="studio-north"]').getBoundingClientRect();
    const vb = svg.viewBox.baseVal; const sr = svg.getBoundingClientRect();
    const k = Math.min(sr.width / vb.width, sr.height / vb.height);
    return { x: r.x + r.width * 0.75, y: r.y + r.height / 2, pxPerUnit: k };
  })()`);
  const up = 500 * edge.pxPerUnit;
  await mouse("mouseMoved", edge.x, edge.y, 0);
  await mouse("mousePressed", edge.x, edge.y);
  for (let i = 1; i <= 5; i++) await mouse("mouseMoved", edge.x, edge.y - (up * i) / 5);
  await mouse("mouseReleased", edge.x, edge.y - up, 0);
  await sleep(500);
  const depth = Number(
    await evaluate<string>(`document.querySelector('[data-testid=room-depth]')?.value ?? 'NaN'`),
  );
  check(
    "dragging the north wall resizes the room (snapped to 50 mm)",
    Math.abs(depth - 4500) <= 50,
    `depth ${depth}`,
  );
  // An overlap is shown and blocks Apply; Ctrl+Z takes it back.
  await commitInput("room-width", "7000");
  check(
    "a room overlapping its neighbour turns red and Apply is refused",
    (await waitFor(`document.querySelector('[data-testid=edit-problems]')`, 3000)) &&
      (await evaluate<boolean>(`document.querySelector('[data-testid=apply-edits]').disabled`)),
  );
  await shot("66-plan-overlap");
  await ctrlKey("z");
  check(
    "undo clears the overlap",
    await waitFor(`!document.querySelector('[data-testid=edit-problems]')`, 3000),
  );
  // Add a window on the shower room's north wall.
  await evaluate(`document.querySelector('[data-testid=plan-tool-window]').click()`);
  const bath = await evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector('[data-room=bath] rect').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 2 };
  })()`);
  await clickAt(bath.x, bath.y);
  check(
    "clicking a wall with the window tool adds a window",
    await waitFor(`document.querySelector('[data-testid=opening-inspector]')`, 3000),
  );
  await sleep(400);
  await shot("67-plan-window");
  const winBefore = b0.building?.counts.IfcWindow ?? 0;
  const studioBefore = b0.building?.spaces.find((s) => s.specId === "studio")?.netAreaM2 ?? 0;
  const beforeB = (await client.query(api.projects.get, { projectId: bp })).currentRevisionId;
  await evaluate(`document.querySelector('[data-testid=apply-edits]').click()`);
  const revB = await waitNewRevision(bp, beforeB);
  const b1 = await client.query(api.revisions.get, { revisionId: revB });
  const studioAfter = b1.building?.spaces.find((s) => s.specId === "studio");
  check(
    "Apply rebuilds the IFC: the studio's measured area grows and there is one more window",
    !!studioAfter &&
      studioAfter.netAreaM2 > studioBefore + 2 &&
      Math.abs(studioAfter.netAreaM2 - studioAfter.expectedNetAreaM2) < 0.01 &&
      (b1.building?.counts.IfcWindow ?? 0) === winBefore + 1,
    `studio ${studioBefore.toFixed(2)} → ${studioAfter?.netAreaM2.toFixed(2)} m², windows ${winBefore} → ${b1.building?.counts.IfcWindow}`,
  );
  await clickButton("Room schedule (2)").catch(() => undefined);
  await sleep(1500);
  await shot("68-plan-applied");
}

async function typeInput(label: string, value: string) {
  const ok = await evaluate<boolean>(`(() => {
    const el = document.querySelector('input[aria-label=${JSON.stringify(label)}]');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`input "${label}" not found`);
}

/** Signs the browser in as the given account (tokens from the Convex auth API). */
async function useSession(username: string, password: string): Promise<boolean> {
  const r = await new ConvexHttpClient(convexUrl).mutation(api.auth.signInWithUsernamePassword, {
    username,
    password,
  });
  if (r.status !== "complete") return false;
  const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
  await evaluate(`localStorage.setItem(${JSON.stringify(`__convexAuthJWT_${ns}`)}, ${JSON.stringify(r.tokens.accessToken)});
    localStorage.setItem(${JSON.stringify(`__convexAuthRefreshToken_${ns}`)}, ${JSON.stringify(r.tokens.refreshToken)}); true`);
  return true;
}

/** Phase 5 (5.2.4, 5.4.1, 5.4.4): pricing → PayFast hand-off, billing, gallery publish → moderate → remix. */
async function commercialChecks() {
  await cdp("Page.navigate", { url: `${webUrl}/pricing` });
  check(
    "pricing page lists Free, Pro and Team with limits",
    await waitFor(
      `['free','pro','team'].every((p) => document.querySelector('[data-testid=plan-' + p + ']')) && /Engine builds/.test(document.body.innerText)`,
      20000,
    ),
  );
  const pricing = await text();
  check(
    "only plans with a configured price can be bought; test mode is labelled",
    /Price not set yet/.test(pricing) && /\/ month/.test(pricing) && /Test mode/.test(pricing),
  );
  await sleep(600);
  await shot("60-pricing");
  await clickButton("Choose Pro");
  check(
    "Choose Pro posts the signed checkout to PayFast's sandbox",
    await waitFor(`location.host === "sandbox.payfast.co.za"`, 30000),
  );
  const pf = (await text()).replace(/\s+/g, " ").slice(0, 200);
  console.log(`NOTE  PayFast sandbox answered: ${pf}`);
  await sleep(800);
  await shot("61-payfast-sandbox");

  await cdp("Page.navigate", { url: `${webUrl}/app/billing` });
  check(
    "billing page: still Free, the checkout waiting for PayFast, limits shown",
    await waitFor(
      `/free/i.test(document.querySelector('[data-testid=current-plan]')?.textContent ?? '') && /Waiting for PayFast/.test(document.body.innerText) && /per 1 min/.test(document.body.innerText)`,
      20000,
    ),
  );
  await shot("62-billing");
  await clickButton("Discard");
  check(
    "an unpaid checkout can be discarded",
    await waitFor(`!/Waiting for PayFast/.test(document.body.innerText)`, 15000),
  );

  await cdp("Page.navigate", { url: `${webUrl}/app/p/${projectId}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickButton("Share");
  await waitFor(`document.querySelector('[data-testid=gallery-publish]')`, 15000);
  await typeInput("Gallery title", `Pi enclosure ${suffix}`);
  await typeInput(
    "Gallery description",
    "Open-top case with vents, built and measured by the engine.",
  );
  await clickButton("Offer to the gallery");
  check(
    "the owner offers the design; it waits for a moderator",
    await waitFor(`/waiting for a moderator/.test(document.body.innerText)`, 15000),
  );
  await sleep(500);
  await shot("63-gallery-offer");
  await evaluate(`document.querySelector('dialog[open]')?.close(); true`);

  await cdp("Page.navigate", { url: `${webUrl}/gallery` });
  await waitFor(`/Community gallery/.test(document.body.innerText)`, 20000);
  check("a pending entry is not public", !(await text()).includes(`Pi enclosure ${suffix}`));

  const opsFile = ".data/ops-check.json";
  if (!existsSync(opsFile))
    return check("operator account exists (run pnpm smoke:collab first)", false);
  const op = JSON.parse(readFileSync(opsFile, "utf8"));
  if (!(await useSession(op.username, op.password))) return check("operator signs in", false);
  await cdp("Page.navigate", { url: `${webUrl}/app/ops` });
  check(
    "the operator sees the entry in moderation",
    await waitFor(
      `/Pi enclosure ${suffix}/.test(document.querySelector('[data-testid=moderation]')?.innerText ?? '')`,
      20000,
    ),
  );
  await shot("64-moderation");
  await evaluate(`(() => {
    const li = [...document.querySelectorAll('[data-testid=moderation] li')].find((l) => l.innerText.includes(${JSON.stringify(`Pi enclosure ${suffix}`)}));
    [...li.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Publish').click(); return true;
  })()`);
  check(
    "publishing removes it from the queue",
    await waitFor(
      `!/Pi enclosure ${suffix}/.test(document.querySelector('[data-testid=moderation]')?.innerText ?? '')`,
      15000,
    ),
  );

  await cdp("Page.navigate", { url: `${webUrl}/gallery` });
  check(
    "the published entry appears in the public gallery with engine measurements",
    await waitFor(
      `/Pi enclosure ${suffix}/.test(document.body.innerText) && /\\d+ × \\d+ × \\d+ mm · Geometry validated by the engine/.test(document.body.innerText)`,
      20000,
    ),
  );
  await sleep(600);
  await shot("65-gallery");
  await evaluate(`(() => {
    const card = [...document.querySelectorAll('[data-testid=gallery-entry]')].find((c) => c.innerText.includes(${JSON.stringify(`Pi enclosure ${suffix}`)}));
    card.querySelector('a').click(); return true;
  })()`);
  check(
    "the entry page renders the published 3D preview",
    await waitFor(
      `location.pathname.startsWith('/gallery/') && document.querySelector('canvas')`,
      45000,
    ),
  );
  await sleep(2500);
  await shot("66-gallery-entry");
  await clickButton("Remix into my project");
  check(
    "remix opens a new project of the remixer's own",
    await waitFor(
      `location.pathname.startsWith('/app/p/') && !location.pathname.endsWith(${JSON.stringify(projectId)})`,
      30000,
    ),
  );
  const remixId = await evaluate<string>(`location.pathname.split('/').pop()`);
  let rebuilt = false;
  const opClient = new ConvexHttpClient(convexUrl);
  const opr = await opClient.mutation(api.auth.signInWithUsernamePassword, op);
  if (opr.status === "complete") opClient.setAuth(opr.tokens.accessToken);
  for (let i = 0; i < 120 && !rebuilt; i++) {
    const r = await opClient.query(api.revisions.listForProject, {
      projectId: remixId as Id<"projects">,
    });
    rebuilt = r[0]?.validationStatus === "geometry_validated";
    if (!rebuilt) await sleep(1000);
  }
  check("the remix is rebuilt and validated by the engine in the new project", rebuilt);
  await sleep(1500);
  await shot("67-remix");
  await useSession(uiUser.username, uiUser.password);
}

/** Phase 4 (4.9.1): a STEP attachment in the chat is imported as a part from the studio. */
async function importChecks() {
  if (process.env.SKIP_AI === "1") return;
  await refreshClient();
  const rev = await client.query(api.revisions.listForProject, { projectId });
  const latest = rev[0] ? await client.query(api.revisions.get, { revisionId: rev[0]._id }) : null;
  const step = latest?.artifacts.find((x) => x.kind === "step");
  if (!step) return check("a STEP file is available to import", false);
  const { url: dl } = await client.action(api.artifacts.downloadUrl, { artifactId: step._id });
  const bytes = Buffer.from(await (await fetch(dl)).arrayBuffer());
  const target = await client.mutation(api.projects.create, {
    name: `Import target ${suffix}`,
    category: "mechanical",
  });
  const up = await client.action(api.artifacts.requestAttachmentUpload, {
    projectId: target,
    fileName: "enclosure.step",
    mimeType: "model/step",
    bytes: bytes.length,
  });
  await fetch(up.uploadUrl, {
    method: "PUT",
    headers: { "content-type": "model/step" },
    body: bytes,
  });
  await client.action(api.artifacts.confirmAttachment, {
    artifactId: up.artifactId as Id<"artifacts">,
  });
  await client.mutation(api.messages.send, {
    projectId: target,
    content: "Here is our existing enclosure as STEP.",
    attachmentIds: [up.artifactId as Id<"artifacts">],
  });
  await cdp("Page.navigate", { url: `${webUrl}/app/p/${target}` });
  await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000);
  await clickButton("AI chat").catch(() => undefined);
  check(
    "the chat offers to import the STEP attachment as a part",
    await waitFor(
      `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === "Import as part")`,
      20000,
    ),
  );
  await clickButton("Import as part");
  check(
    "importing queues a CAD job",
    await waitFor(`/queued: see Jobs/.test(document.body.innerText)`, 15000),
  );
  let done = false;
  for (let i = 0; i < 120 && !done; i++) {
    const r = await client.query(api.revisions.listForProject, { projectId: target });
    done = r.length > 0;
    if (!done) await sleep(1000);
  }
  const r = await client.query(api.revisions.listForProject, { projectId: target });
  check(
    "the imported part becomes a revision that needs engineering review",
    r[0]?.validationStatus === "requires_engineering_review",
    r[0]?.validationStatus,
  );
  await sleep(1500);
  await shot("55-import");
}

/** Phase 7: a part drawing — rendered, read by the model, recreated by the CAD engine. */
async function trainPartChecks() {
  if (process.env.SKIP_AI === "1") return;
  await refreshClient();
  const { projectId: pp } = await client.mutation(api.train.start, {
    fileName: "plate.dxf",
    rightsConfirmed: true,
    discipline: "part",
  });
  const bytes = gunzipSync(readFileSync("packages/recreate/fixtures/parts/plate.dxf.gz"));
  const up = await client.action(api.artifacts.requestAttachmentUpload, {
    projectId: pp,
    fileName: "plate.dxf",
    mimeType: "image/vnd.dxf",
    bytes: bytes.length,
  });
  await fetch(up.uploadUrl, {
    method: "PUT",
    headers: { "content-type": "image/vnd.dxf" },
    body: bytes,
  });
  await client.action(api.artifacts.confirmAttachment, {
    artifactId: up.artifactId as Id<"artifacts">,
  });
  await client.mutation(api.train.attach, {
    projectId: pp,
    artifactId: up.artifactId as Id<"artifacts">,
  });
  for (let i = 0; i < 180; i++) {
    const g = await client.query(api.train.get, { projectId: pp });
    if (g?.status === "extracted" || g?.status === "failed") break;
    await sleep(1000);
  }
  await cdp("Page.navigate", { url: `${webUrl}/app/train/${pp}` });
  check(
    "a part drawing shows the rendered sheet and the recognised plate",
    await waitFor(
      `document.querySelector('img[alt="Part drawing"]')?.complete && /plate/.test(document.querySelector('[data-testid=part-shape]')?.innerText ?? '')`,
      30000,
    ),
  );
  await clickButton("Confirm scale and recreate");
  check(
    "the recreated part is compared with the engine-measured size",
    await waitFor(
      `/largest size deviation 0\\.000/.test(document.querySelector('[data-testid=accuracy]')?.innerText ?? '')`,
      180000,
    ),
  );
  await sleep(800);
  await shot("54-train-part");
}

/** Phase 7: Train mode — an SVG plan uploaded, read by the worker, recreated, then confirmed in the UI. */
async function trainChecks() {
  await refreshClient();
  const { projectId: tp } = await client.mutation(api.train.start, {
    fileName: "studio.svg",
    rightsConfirmed: true,
  });
  const bytes = readFileSync("packages/recreate/fixtures/single-storey-openings.svg");
  const up = await client.action(api.artifacts.requestAttachmentUpload, {
    projectId: tp,
    fileName: "studio.svg",
    mimeType: "image/svg+xml",
    bytes: bytes.length,
  });
  await fetch(up.uploadUrl, {
    method: "PUT",
    headers: { "content-type": "image/svg+xml" },
    body: bytes,
  });
  await client.action(api.artifacts.confirmAttachment, {
    artifactId: up.artifactId as Id<"artifacts">,
  });
  await client.mutation(api.train.attach, {
    projectId: tp,
    artifactId: up.artifactId as Id<"artifacts">,
  });
  for (let i = 0; i < 120; i++) {
    const g = await client.query(api.train.get, { projectId: tp });
    if (g?.status === "extracted" || g?.status === "failed") break;
    await sleep(1000);
  }
  await cdp("Page.navigate", { url: `${webUrl}/app/train/${tp}` });
  check(
    "Train recreation shows the source drawing with the rooms read from it",
    await waitFor(
      `document.querySelector('img[alt="Source drawing"]') && document.querySelectorAll('svg[aria-label^="Overlay"] rect').length >= 2 && /from dimension (strings|values)/.test(document.body.innerText)`,
      30000,
    ),
  );
  check(
    "the recreation is marked as a draft",
    await waitFor(
      `/Draft — not verified/i.test(document.querySelector('[data-testid=verification]')?.innerText ?? '')`,
      5000,
    ),
  );
  await shot("50-train-read");
  await clickButton("Confirm scale and recreate");
  check(
    "after the IFC build, deviations against the drawing are listed",
    await waitFor(
      `/largest area deviation/.test(document.querySelector('[data-testid=accuracy]')?.innerText ?? '') && /Confirm recreation/i.test(document.body.innerText)`,
      120000,
    ),
  );
  await sleep(800);
  await shot("51-train-recreated");
  await clickButton("Confirm recreation");
  check(
    "confirming marks it verified",
    await waitFor(
      `/Confirmed by a person/i.test(document.querySelector('[data-testid=verification]')?.innerText ?? '')`,
      15000,
    ),
  );
  await cdp("Page.navigate", { url: `${webUrl}/app/train` });
  check(
    "Train home lists the recreation and the example library",
    await waitFor(
      `/studio\\.svg/.test(document.body.innerText) && /Example library \\(1\\)/i.test(document.body.innerText)`,
      20000,
    ),
  );
  await shot("52-train-home");
  await evaluate(
    `(() => { const c = [...document.querySelectorAll('label')].find(l => /held out/.test(l.textContent))?.querySelector('input'); c?.click(); return true; })()`,
  );
  await sleep(800);
  await clickButton("Run evaluation");
  check(
    "held-out evaluation runs and its accuracy is shown in the app",
    await waitFor(
      `/score 100 %/.test(document.querySelector('[data-testid=eval-run]')?.innerText ?? '')`,
      120000,
    ),
  );
  await shot("53-train-evaluation");
}

const results: { check: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // Same-origin page first so the session can be placed in localStorage.
  await cdp("Page.navigate", { url: `${webUrl}/` });
  await waitFor("document.readyState === 'complete'");
  const ns = convexUrl.replace(/[^a-zA-Z0-9]/g, "");
  await evaluate(`localStorage.setItem(${JSON.stringify(`__convexAuthJWT_${ns}`)}, ${JSON.stringify(
    signUp.tokens.accessToken,
  )});
    localStorage.setItem(${JSON.stringify(`__convexAuthRefreshToken_${ns}`)}, ${JSON.stringify(
      signUp.tokens.refreshToken,
    )}); true`);
  await shot("00-landing");

  await cdp("Page.navigate", { url: `${webUrl}/app/p/${projectId}` });
  check(
    "studio opens for the signed-in owner",
    await waitFor(`document.querySelector('nav[aria-label="Workspace modes"]')`, 45000),
  );
  await waitFor(
    `document.body.innerText.includes('Revision 2') || document.body.innerText.includes('rev 2') || document.body.innerText.includes('R2')`,
    15000,
  );
  await sleep(1500);
  await shot("01-studio-design");

  if (process.env.UI_ONLY === "canvas") await canvasChecks();
  else if (process.env.UI_ONLY === "manual") await manualChecks();
  else await allModeChecks();
  async function allModeChecks() {
    await clickMode("3D Model");
    check(
      "3D viewer renders a canvas with the GLB",
      await waitFor(
        `document.querySelector('canvas') && !document.body.innerText.includes('Loading model')`,
        45000,
      ),
    );
    await sleep(2500);
    await shot("02-model");
    await viewportChecks();

    await clickMode("2D Blueprint");
    check(
      "2D Blueprint shows the engine drawing",
      await waitFor(
        `document.querySelector('main svg, main img, img[src*="drawing"], object, iframe')`,
        30000,
      ),
    );
    await sleep(2000);
    await shot("03-blueprint");

    await clickMode("Validation");
    check(
      "Validation shows the state ladder",
      await waitFor(`/geometry validated/i.test(document.body.innerText)`, 15000),
    );
    await sleep(800);
    await shot("04-validation");

    await clickMode("History");
    check(
      "History lists both revisions",
      await waitFor(
        `/revision\\s*2/i.test(document.body.innerText) && /revision\\s*1/i.test(document.body.innerText)`,
        15000,
      ),
    );
    await sleep(800);
    await shot("05-history");

    await clickMode("Parts");
    check(
      "Parts shows the server BOM with measured values and unsourced supplier fields",
      await waitFor(
        `/Bill of materials/i.test(document.body.innerText) && /measured/i.test(document.body.innerText) && /not sourced/i.test(document.body.innerText)`,
        15000,
      ),
    );
    await sleep(600);
    await shot("06-parts");

    if (process.env.UI_ONLY === "commercial") {
      await commercialChecks();
    } else {
      await buildingChecks();
      await assemblyChecks();
      await trainChecks();
      await trainPartChecks();
      await importChecks();
      await collabChecks();
      await commercialChecks();
      await canvasChecks();
    }
  }

  check("no uncaught page exceptions", errors.length === 0, errors.slice(0, 3).join(" | "));
  if (recovered.length)
    console.log(
      `NOTE  ${recovered.length} route error screen(s) recovered by reload: ${recovered.join(" || ")}`,
    );
} finally {
  ws.close();
  browser.kill();
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    /* profile files may still be locked on Windows */
  }
}

writeFileSync(
  join(outDir, "results.json"),
  JSON.stringify({ projectId, results, errors }, null, 2),
);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} CHECK(S) FAILED` : "ALL UI CHECKS PASSED");
process.exit(failed ? 1 : 0);
