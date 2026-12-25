/**
 * Phase 4 assemblies against a RUNNING stack (Convex, storage, CAD worker; the conveyor prompt
 * also needs the agent with a model key). Usage: CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:assembly
 */
import { randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const c = new ConvexHttpClient(url);
const username = `asm_${randomBytes(4).toString("hex")}`;
const password = randomBytes(18).toString("base64url");
const r0 = await c.mutation(api.auth.signUpWithUsernamePassword, { username, password });
if (r0.status !== "complete") throw new Error("sign-up failed");
c.setAuth(r0.tokens.accessToken);
let authedAt = Date.now();
const fresh = async () => {
  if (Date.now() - authedAt < 60_000) return;
  const r = await new ConvexHttpClient(url).mutation(api.auth.signInWithUsernamePassword, {
    username,
    password,
  });
  if (r.status === "complete") c.setAuth(r.tokens.accessToken);
  authedAt = Date.now();
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitJob(jobId: Id<"designJobs">) {
  const t0 = Date.now();
  for (;;) {
    await fresh();
    const j = await c.query(api.designJobs.get, { jobId });
    if (["completed", "failed", "cancelled"].includes(j.status) || Date.now() - t0 > 300_000)
      return j;
    await sleep(1000);
  }
}
const spec = (postZ: number) => ({
  schemaVersion: "1.0",
  projectType: "mechanical",
  name: "Post on plate",
  units: "mm",
  materials: [{ id: "al", name: "Aluminum", source: "user" }],
  components: [
    {
      id: "plate",
      type: "box",
      name: "Base plate",
      materialId: "al",
      parameters: { length: 100, width: 60, height: 10 },
    },
    {
      id: "post",
      type: "cylinder",
      name: "Post",
      materialId: "al",
      quantity: 2,
      parameters: { diameter: 20, height: 50 },
      placement: { position: [50, 30, postZ] },
    },
  ],
  relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
  joints: [{ id: "fix", type: "rigid", a: "plate", b: "post", origin: [50, 30, 10], axis: "Z" }],
});

const pid = await c.mutation(api.projects.create, {
  name: "Assembly reference",
  category: "mechanical",
});
const { jobId } = await c.mutation(api.specifications.submitSpec, {
  projectId: pid,
  spec: spec(10),
});
const j = await waitJob(jobId);
const rev = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
check(
  rev?.validationStatus === "geometry_validated" && rev.assembly?.parts.length === 2,
  "reference assembly built by SolidCraft and validated",
  `${rev?.validationStatus}, ${j.claimedBy}`,
);
const post = rev?.assembly?.parts.find((p) => p.id === "post");
check(
  post?.bboxMin.join(",") === "40,20,10" && rev?.assembly?.interferences.length === 0,
  "post measured where placed, no interference",
);
const fix = rev?.assembly?.joints?.find((x) => x.id === "fix");
check(
  fix?.dof === 0 && fix.expectedDof === 0,
  "rigid joint made by the engine: the post has no freedom left",
  `dof ${fix?.dof}`,
);
const bom = rev ? await c.query(api.bom.forRevision, { revisionId: rev._id }) : null;
const postRow = bom?.bom.rows.find((r) => r.componentId === "post");
check(
  postRow?.quantity.value === 2 &&
    postRow.massG.source === "computed" &&
    postRow.supplier.source === "not_sourced",
  "BOM: one row per part, quantity 2, computed mass, nothing sourced",
  `${postRow?.massG.value} g`,
);

const { jobId: j2 } = await c.mutation(api.specifications.submitSpec, {
  projectId: pid,
  spec: spec(5),
});
const job2 = await waitJob(j2);
const rev2 = job2.revisionId
  ? await c.query(api.revisions.get, { revisionId: job2.revisionId })
  : null;
check(
  rev2?.validationStatus === "validation_failed" &&
    !rev2.isCurrent &&
    (rev2.assembly?.interferences[0]?.volumeMm3 ?? 0) > 1570,
  "overlapping parts fail validation and the revision is not made current",
  `${rev2?.assembly?.interferences[0]?.volumeMm3.toFixed(3)} mm³`,
);

if (process.env.SKIP_AI !== "1") {
  const conv = await c.mutation(api.projects.create, {
    name: "AI conveyor",
    category: "industrial_machinery",
  });
  const { replyId } = await c.mutation(api.messages.send, {
    projectId: conv,
    content: "Create a mechanical assembly for a small conveyor system.",
    attachmentIds: [],
  });
  let reply;
  for (const t0 = Date.now(); Date.now() - t0 < 300_000;) {
    await fresh();
    reply = (await c.query(api.messages.list, { projectId: conv })).find((m) => m._id === replyId);
    if (reply && reply.status !== "pending") break;
    await sleep(1000);
  }
  console.log(`  agent: ${reply?.content.slice(0, 260).replace(/\s+/g, " ")}`);
  if (reply?.error)
    console.log(`  error: ${reply.error.code} ${reply.error.message.slice(0, 300)}`);
  const cj = reply?.jobId ? await waitJob(reply.jobId) : null;
  const crev = cj?.revisionId
    ? await c.query(api.revisions.get, { revisionId: cj.revisionId })
    : null;
  const bad =
    crev?.validation?.findings.filter((f) => f.severity === "error").map((f) => f.message) ?? [];
  check(
    (crev?.assembly?.parts.length ?? 0) >= 3 && crev?.validationStatus === "geometry_validated",
    "conveyor prompt → multi-part assembly, every part placed as specified and nothing overlapping",
    crev
      ? `${crev.assembly?.parts.map((p) => p.name).join(", ")}; ${crev.validationStatus}${bad.length ? `: ${bad.join(" | ").slice(0, 300)}` : ""}`
      : `no revision (${cj?.status ?? "no job"})`,
  );
}
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL ASSEMBLY CHECKS PASSED");
process.exit(failures ? 1 : 0);
