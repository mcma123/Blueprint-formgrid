/**
 * Phase 4 (4.9.1) import against a RUNNING stack (Convex, storage, CAD worker): a part is built,
 * its STEP/IGES/STL/OBJ exports are uploaded to another project and imported as parts, and a DXF
 * outline is imported with a thickness. Volumes are compared with the original (exact for B-rep
 * formats, within 0.1 % for meshes); every import stays "requires engineering review".
 * Usage: CONVEX_URL=... pnpm smoke:import
 */
import { randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { attachmentTypeForName } from "@formgrid/shared";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const c = new ConvexHttpClient(url);
const r0 = await c.mutation(api.auth.signUpWithUsernamePassword, {
  username: `imp_${randomBytes(4).toString("hex")}`,
  password: randomBytes(18).toString("base64url"),
});
if (r0.status !== "complete") throw new Error("sign-up failed");
c.setAuth(r0.tokens.accessToken);

async function waitJob(jobId: Id<"designJobs">) {
  for (const t0 = Date.now(); Date.now() - t0 < 240_000;) {
    const j = await c.query(api.designJobs.get, { jobId });
    if (["completed", "failed", "cancelled"].includes(j.status)) return j;
    await sleep(1000);
  }
  return c.query(api.designJobs.get, { jobId });
}
async function upload(projectId: Id<"projects">, name: string, bytes: Uint8Array) {
  const mime = attachmentTypeForName(name)!.mime;
  const { artifactId, uploadUrl } = await c.action(api.artifacts.requestAttachmentUpload, {
    projectId,
    fileName: name,
    mimeType: mime,
    bytes: bytes.length,
  });
  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": mime },
    body: Buffer.from(bytes),
  });
  if (!put.ok) throw new Error(`upload ${put.status}`);
  const conf = await c.action(api.artifacts.confirmAttachment, {
    artifactId: artifactId as Id<"artifacts">,
  });
  if (!conf.ok) throw new Error(`${name} rejected: ${conf.reason}`);
  return artifactId as Id<"artifacts">;
}

// The original: a tube (B-rep with a bore), built by the engine.
const src = await c.mutation(api.projects.create, {
  name: "Import source",
  category: "mechanical",
});
const { jobId } = await c.mutation(api.specifications.submitSpec, {
  projectId: src,
  spec: {
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Tube",
    units: "mm",
    components: [
      {
        id: "part",
        type: "tube",
        name: "Tube",
        parameters: { outerDiameter: 30, innerDiameter: 20, height: 50 },
      },
    ],
  },
});
const built = await waitJob(jobId);
const rev = built.revisionId
  ? await c.query(api.revisions.get, { revisionId: built.revisionId })
  : null;
check(rev?.validationStatus === "geometry_validated", "source part built", rev?.validationStatus);
const exact = Math.PI * (225 - 100) * 50;

const target = await c.mutation(api.projects.create, { name: "Imports", category: "mechanical" });
for (const [kind, name, tol] of [
  ["step", "tube.step", 1e-6],
  ["iges", "tube.igs", 1e-6],
  ["stl", "tube.stl", 1e-3],
  ["obj", "tube.obj", 1e-3],
] as const) {
  const art = rev?.artifacts.find((a) => a.kind === kind);
  if (!art) {
    check(false, `${kind} export present`);
    continue;
  }
  const { url: dl } = await c.action(api.artifacts.downloadUrl, { artifactId: art._id });
  const bytes = new Uint8Array(await (await fetch(dl)).arrayBuffer());
  const id = await upload(target, name, bytes);
  const { jobId: ij } = await c.mutation(api.imports.fromAttachment, {
    projectId: target,
    artifactId: id,
  });
  const j = await waitJob(ij);
  const r = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  const v = r?.measured.volumeMm3 ?? 0;
  check(
    j.status === "completed" &&
      Math.abs(v / exact - 1) <= tol &&
      r?.validationStatus === "requires_engineering_review",
    `${kind.toUpperCase()} imported as a part: same volume, needs engineering review`,
    `${v.toFixed(3)} mm³ vs ${exact.toFixed(3)}, ${r?.validationStatus ?? j.error?.message}`,
  );
}

// A 2D DXF outline (100 × 60 with two Ø8 holes), extruded 5 mm.
const e = (s: string[]) => s.join("\n");
const line = (a: number, b: number, c2: number, d: number) =>
  e(["0", "LINE", "8", "0", "10", `${a}`, "20", `${b}`, "11", `${c2}`, "21", `${d}`]);
const circle = (x: number, y: number, r: number) =>
  e(["0", "CIRCLE", "8", "0", "10", `${x}`, "20", `${y}`, "40", `${r}`]);
const dxf = e([
  "0",
  "SECTION",
  "2",
  "HEADER",
  "9",
  "$INSUNITS",
  "70",
  "4",
  "0",
  "ENDSEC",
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  line(0, 0, 100, 0),
  line(100, 0, 100, 60),
  line(100, 60, 0, 60),
  line(0, 60, 0, 0),
  circle(20, 30, 4),
  circle(80, 30, 4),
  "0",
  "ENDSEC",
  "0",
  "EOF",
  "",
]);
const dxfId = await upload(target, "plate-outline.dxf", new TextEncoder().encode(dxf));
const { jobId: dj } = await c.mutation(api.imports.fromAttachment, {
  projectId: target,
  artifactId: dxfId,
  thickness: 5,
});
const dJob = await waitJob(dj);
const dRev = dJob.revisionId
  ? await c.query(api.revisions.get, { revisionId: dJob.revisionId })
  : null;
const dExact = (6000 - 2 * Math.PI * 16) * 5;
check(
  dJob.status === "completed" && Math.abs((dRev?.measured.volumeMm3 ?? 0) / dExact - 1) < 1e-6,
  "DXF outline imported and extruded 5 mm: exact volume",
  `${dRev?.measured.volumeMm3.toFixed(3)} mm³ vs ${dExact.toFixed(3)}, ${dRev?.validationStatus ?? dJob.error?.message}`,
);
check(
  (dRev?.artifacts ?? []).some((a) => a.kind === "glb") &&
    (dRev?.artifacts ?? []).some((a) => a.kind === "native"),
  "imported part saved natively with a 3D view",
);
console.log(failures ? `${failures} CHECK(S) FAILED` : "ALL IMPORT CHECKS PASSED");
process.exit(failures ? 1 : 0);
