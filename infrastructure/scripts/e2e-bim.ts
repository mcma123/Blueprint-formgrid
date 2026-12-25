/**
 * Phase 3 end-to-end check against a RUNNING stack (Convex, storage, BIM worker with the real
 * IfcOpenShell engine). Usage: CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:bim
 * Exit code 0 only if every check passes. Nothing here is mocked.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { expectedBuildingAreas, parseBuildingSpecification } from "@formgrid/design-schema";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const fixture = (n: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../packages/design-schema/fixtures/buildings/${n}`, import.meta.url),
      "utf8",
    ),
  );
async function user(name: string): Promise<ConvexHttpClient> {
  const c = new ConvexHttpClient(url);
  const r = await c.mutation(api.auth.signUpWithUsernamePassword, {
    username: name,
    password: randomBytes(18).toString("base64url"),
  });
  if (r.status !== "complete") throw new Error(`sign-up failed: ${JSON.stringify(r)}`);
  c.setAuth(r.tokens.accessToken);
  return c;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "none";
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
}

const suffix = randomBytes(4).toString("hex");
const alice = await user(`bim_alice_${suffix}`);
const bob = await user(`bim_bob_${suffix}`);

async function waitJob(id: Id<"designJobs">) {
  const start = Date.now();
  let j = await alice.query(api.designJobs.get, { jobId: id });
  while (!["completed", "failed", "cancelled"].includes(j.status) && Date.now() - start < 240_000) {
    await new Promise((r) => setTimeout(r, 500));
    j = await alice.query(api.designJobs.get, { jobId: id });
  }
  return j;
}

async function build(name: string, file: string) {
  const projectId = await alice.mutation(api.projects.create, {
    name: `${name} ${suffix}`,
    category: "architectural",
  });
  const spec = fixture(file);
  const t0 = Date.now();
  const { jobId } = await alice.mutation(api.specifications.submitBuilding, { projectId, spec });
  const job = await waitJob(jobId);
  const rev = job.revisionId
    ? await alice.query(api.revisions.get, { revisionId: job.revisionId })
    : null;
  return { projectId, spec, job, rev, seconds: (Date.now() - t0) / 1000 };
}

function areasMatch(spec: unknown, rev: NonNullable<Awaited<ReturnType<typeof build>>["rev"]>) {
  const parsed = parseBuildingSpecification(spec);
  if (!parsed.ok || !rev.building) return { ok: false, worst: NaN };
  const exp = new Map(expectedBuildingAreas(parsed.spec).rooms.map((r) => [r.id, r.netM2]));
  let worst = 0;
  for (const s of rev.building.spaces)
    worst = Math.max(worst, Math.abs(s.netAreaM2 - (exp.get(s.specId) ?? Infinity)));
  return { ok: rev.building.spaces.length === exp.size && worst <= 0.001, worst };
}

// ── Reference: single rectangular room ──
const room = await build("Reference room", "single-room.json");
check(
  room.job.status === "completed" && (room.job.claimedBy ?? "").startsWith("bim-"),
  "single room: built by the BIM worker",
  `${room.job.claimedBy} in ${room.seconds.toFixed(1)} s`,
);
check(
  room.rev?.validationStatus === "geometry_validated",
  "single room: geometry validated",
  room.rev?.validationStatus,
);
const roomArea = room.rev?.building?.spaces[0]?.netAreaM2;
check(
  roomArea !== undefined && Math.abs(roomArea - 18.24) < 1e-6,
  "single room: 18.24 m² measured from the IFC space",
  String(roomArea),
);

// ── Reference: single-storey building with openings ──
const studio = await build("Reference studio", "single-storey-openings.json");
const sm = studio.rev ? areasMatch(studio.spec, studio.rev) : { ok: false, worst: NaN };
check(
  studio.rev?.validationStatus === "geometry_validated",
  "openings: geometry validated",
  studio.rev?.validationStatus,
);
check(
  sm.ok,
  "openings: every room area matches the spec within 0.001 m²",
  `worst ${sm.worst.toExponential(2)} m²`,
);
const openingCheck = studio.rev?.validation?.findings.find(
  (f) => f.check === "openingsInHostWalls",
);
check(
  openingCheck?.severity === "info",
  "openings: each opening inside its host wall and filled",
  openingCheck?.message,
);

// ── The house (Phase 3 prompt, built from the structured spec) ──
const house = await build("Three-bedroom house", "three-bedroom-house.json");
const hr = house.rev!;
const hm = areasMatch(house.spec, hr);
check(
  house.job.status === "completed" && hr.validationStatus === "geometry_validated",
  "house: built and geometry validated",
  `${house.seconds.toFixed(1)} s`,
);
check(
  hm.ok && hr.building?.spaces.length === 8,
  "house: 8 rooms, areas match the spec",
  `net floor area ${hr.building?.netFloorAreaM2.toFixed(2)} m²`,
);
const kinds = hr.artifacts.map((a) => a.kind).sort();
check(
  JSON.stringify(kinds) === '["elevations_svg","glb","ifc","plan_svg","section_svg"]',
  "house: IFC + GLB + plan + elevations + section stored",
  kinds.join(", "),
);
const ifc = hr.artifacts.find((a) => a.kind === "ifc")!;
const { url: signed } = await alice.action(api.artifacts.downloadUrl, { artifactId: ifc._id });
const buf = Buffer.from(await (await fetch(signed)).arrayBuffer());
const sha = createHash("sha256").update(buf).digest("hex");
const text = buf.toString("latin1");
check(
  sha === ifc.sha256 &&
    text.startsWith("ISO-10303-21;") &&
    text.includes("FILE_SCHEMA(('IFC4'))") &&
    (text.match(/IFCSPACE\(/g) ?? []).length === 8,
  "house: IFC downloaded, checksum and IFC4 header verified, 8 IfcSpace",
  `${buf.byteLength} B`,
);
check(
  hr.operations?.some((o) => o.command === "ifcopenshell.api.geometry.create_2pt_wall") ?? false,
  "house: history records the ifcopenshell.api operations",
  `${hr.operations?.length} operations`,
);

// No-change, rebuild, restore.
check(
  (await code(
    alice.mutation(api.specifications.submitBuilding, {
      projectId: house.projectId,
      spec: house.spec,
    }),
  )) === "NO_CHANGE",
  "identical spec refused (NO_CHANGE)",
);
const taller = JSON.parse(JSON.stringify(house.spec)) as {
  building: { storeys: { height: number }[] };
};
taller.building.storeys[0]!.height = 3000;
const { jobId: j2 } = await alice.mutation(api.specifications.submitBuilding, {
  projectId: house.projectId,
  spec: taller,
});
const job2 = await waitJob(j2);
const rev2 = job2.revisionId
  ? await alice.query(api.revisions.get, { revisionId: job2.revisionId })
  : null;
check(
  rev2?.operation === "rebuild" &&
    rev2.isCurrent &&
    Math.abs(rev2.measured.bboxMax[2]! - 3250) < 1e-6,
  "edited storey height rebuilt as revision 2, measured top 3250 mm",
  `${rev2?.operation}, top ${rev2?.measured.bboxMax[2]} mm`,
);
const restored = await alice.mutation(api.revisions.restore, { revisionId: hr._id });
const rev3 = await alice.query(api.revisions.get, { revisionId: restored.revisionId });
check(
  rev3.isCurrent && rev3.artifacts.find((a) => a.kind === "ifc")?.sha256 === ifc.sha256,
  "revision 1 restored as revision 3 with the identical IFC",
);

// ── Phase 4: two storeys with a stair ──
const two = await build("Two-storey house", "two-storey-house.json");
const tr = two.rev;
const tm = tr ? areasMatch(two.spec, tr) : { ok: false, worst: NaN };
const stairCheck = tr?.validation?.findings.find((f) => f.check === "stairs");
check(
  tr?.validationStatus === "geometry_validated" && tr.building?.storeys.length === 2,
  "two-storey house built and geometry validated",
  `${tr?.building?.storeys.map((x) => `${x.name} @ ${x.elevationM} m`).join(", ")}; ${two.seconds.toFixed(1)} s`,
);
check(
  tm.ok,
  "two storeys: every room area matches (stair void taken out upstairs)",
  `worst ${tm.worst.toExponential(2)} m²`,
);
check(
  stairCheck?.severity === "info",
  "stair runs floor to floor, void through the upper slab",
  stairCheck?.message,
);
check(
  (tr?.artifacts.filter((x) => x.kind === "plan_svg").length ?? 0) === 2,
  "one floor plan per storey",
);

// Deterministic gate and isolation.
const bad = JSON.parse(JSON.stringify(fixture("single-storey-openings.json"))) as {
  building: { storeys: { rooms: { x: number }[] }[] };
};
bad.building.storeys[0]!.rooms[1]!.x = 5000;
check(
  (await code(
    alice.mutation(api.specifications.submitBuilding, { projectId: studio.projectId, spec: bad }),
  )) === "INVALID_INPUT",
  "overlapping rooms rejected before any job is queued",
);
check(
  (await code(bob.query(api.projects.get, { projectId: house.projectId }))) === "NOT_FOUND",
  "other user cannot read the building project",
);
check(
  (await code(bob.action(api.artifacts.downloadUrl, { artifactId: ifc._id }))) === "NOT_FOUND",
  "other user cannot download the IFC",
);

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL BIM CHECKS PASSED");
process.exit(failures ? 1 : 0);
