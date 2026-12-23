/**
 * End-to-end smoke test against a RUNNING stack (Convex, storage, CAD worker, real engine).
 * Usage: CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:e2e
 * Exit code 0 only if every check passes. Nothing here is mocked.
 */
import { createHash, randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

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
const alice = await user(`smoke_alice_${suffix}`);
const bob = await user(`smoke_bob_${suffix}`);

// AC1: create a project.
const projectId = await alice.mutation(api.projects.create, {
  name: `Smoke Pi enclosure ${suffix}`,
  category: "electronics_enclosure",
});
check(Boolean(projectId), "AC1 project created", projectId);

// Manual (no-AI) specification of a Raspberry Pi 4 enclosure.
const params = {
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
};
const { jobId } = await alice.mutation(api.specifications.submitManual, {
  projectId,
  componentType: "enclosure",
  name: "Pi 4 enclosure",
  parameters: params,
});

// AC4/AC5: the worker runs the real engine; wait for the job.
const t0 = Date.now();
let job = await alice.query(api.designJobs.get, { jobId });
const seen = new Set<string>();
while (!["completed", "failed", "cancelled"].includes(job.status) && Date.now() - t0 < 180_000) {
  seen.add(job.stage);
  await new Promise((r) => setTimeout(r, 500));
  job = await alice.query(api.designJobs.get, { jobId });
}
check(
  job.status === "completed",
  "AC4 engine job completed",
  `${job.status} in ${((Date.now() - t0) / 1000).toFixed(1)} s; stages seen: ${[...seen].join(" → ")}`,
);
if (job.status !== "completed") {
  console.log(JSON.stringify(job.error), job.log.map((l) => l.message).join(" | "));
  process.exit(1);
}

const rev = await alice.query(api.revisions.get, {
  revisionId: job.revisionId as Id<"designRevisions">,
});
check(
  rev.validationStatus === "geometry_validated",
  "reference: measured dimensions match the spec",
  rev.validation?.findings.map((f) => `${f.check}:${f.severity}`).join(", "),
);
const size = rev.measured.bboxMax.map((v, i) => +(v - rev.measured.bboxMin[i]!).toFixed(3));
check(JSON.stringify(size) === "[100,75,35]", "measured bounding box", size.join(" × ") + " mm");
const kinds = rev.artifacts.map((a) => a.kind).sort();
check(
  JSON.stringify(kinds) === '["glb","native","step"]',
  "AC5 native .sc + GLB + STEP stored",
  kinds.join(", "),
);

// AC12 (+ AC6 data path): download through short-lived signed URLs and verify bytes.
for (const kind of ["native", "glb", "step"] as const) {
  const a = rev.artifacts.find((x) => x.kind === kind)!;
  const { url: signed, expiresInSeconds } = await alice.action(api.artifacts.downloadUrl, {
    artifactId: a._id,
  });
  const res = await fetch(signed);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  const magic =
    kind === "glb"
      ? buf.subarray(0, 4).toString() === "glTF"
      : kind === "step"
        ? buf.subarray(0, 12).toString() === "ISO-10303-21"
        : buf.byteLength > 100;
  check(
    res.ok && sha === a.sha256 && magic,
    `AC12 download ${kind}`,
    `${buf.byteLength} B, sha256 ${sha.slice(0, 12)}…, url expires in ${expiresInSeconds} s`,
  );
  const tampered = new URL(signed);
  tampered.searchParams.set("exp", String(Number(tampered.searchParams.get("exp")) + 3600));
  check((await fetch(tampered)).status === 403, `signed URL for ${kind} cannot be extended`);
}

// AC14: another user cannot see or fetch any of it.
check(
  (await code(bob.query(api.projects.get, { projectId }))) === "NOT_FOUND",
  "AC14 other user cannot read the project",
);
check(
  (await code(bob.action(api.artifacts.downloadUrl, { artifactId: rev.artifacts[0]!._id }))) ===
    "NOT_FOUND",
  "AC14 other user cannot get a download URL",
);

// AC13: errors are reported honestly.
check(
  (await code(
    alice.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "enclosure",
      parameters: { ...params, wallThickness: 40 },
    }),
  )) === "INVALID_INPUT",
  "AC13 impossible geometry rejected before the engine runs",
);
const { replyId } = await alice.mutation(api.messages.send, {
  projectId,
  content: "Make it 10 mm taller",
  attachmentIds: [],
});
let reply;
for (let i = 0; i < 40; i++) {
  reply = (await alice.query(api.messages.list, { projectId })).find((m) => m._id === replyId);
  if (reply && reply.status !== "pending") break;
  await new Promise((r) => setTimeout(r, 250));
}
check(
  reply?.status === "error" || reply?.status === "complete",
  "AC13 agent turn ends in a real state",
  `${reply?.status} ${reply?.error?.code ?? ""}`,
);

const msgs = await alice.query(api.messages.list, { projectId });
console.log("\nconversation:");
for (const m of msgs)
  console.log(`  [${m.role}/${m.status}] ${(m.content || m.error?.message || "").slice(0, 160)}`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
