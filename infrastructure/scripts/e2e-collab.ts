/**
 * Phase 5 collaboration against a RUNNING stack (Convex, storage, CAD worker): two isolated
 * organisations, invitations with role limits, a share link, real reviews with timestamps,
 * metering, rate limits and the operations dashboard fed by the workers' own heartbeats.
 * The operator account must be named in the deployment's OPS_USERNAMES (formgrid_ops_check);
 * its generated password is kept in .data/ops-check.json (git-ignored).
 * Usage: CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:collab
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tag = randomBytes(3).toString("hex");

async function account(username: string, password = randomBytes(18).toString("base64url")) {
  const c = new ConvexHttpClient(url);
  let r = await c.mutation(api.auth.signUpWithUsernamePassword, { username, password });
  if (r.status !== "complete")
    r = await c.mutation(api.auth.signInWithUsernamePassword, { username, password });
  if (r.status !== "complete") throw new Error(`could not sign in ${username}`);
  c.setAuth(r.tokens.accessToken);
  return c;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "no error";
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e).slice(0, 80);
  }
}

const owner = await account(`own_${tag}`);
const editor = await account(`edi_${tag}`);
const viewer = await account(`vie_${tag}`);
const reviewer = await account(`rev_${tag}`);
const outsider = await account(`out_${tag}`);
const guest = await account(`gst_${tag}`);

// Two organisations.
const orgA = await owner.mutation(api.organizations.create, { name: `Studio A ${tag}` });
const orgB = await outsider.mutation(api.organizations.create, { name: `Studio B ${tag}` });
const projectId = await owner.mutation(api.projects.create, {
  name: `Shared case ${tag}`,
  category: "electronics_enclosure",
});
const bProject = await outsider.mutation(api.projects.create, {
  name: `B only ${tag}`,
  category: "mechanical",
});
await owner.mutation(api.organizations.setProjectOrg, { projectId, orgId: orgA });
await outsider.mutation(api.organizations.setProjectOrg, { projectId: bProject, orgId: orgB });
check(
  (await code(outsider.query(api.projects.get, { projectId }))) === "NOT_FOUND" &&
    (await code(owner.query(api.projects.get, { projectId: bProject }))) === "NOT_FOUND" &&
    (await code(outsider.query(api.organizations.get, { orgId: orgA }))) === "NOT_FOUND",
  "two organisations cannot see each other's projects",
);

// Invitations with roles.
for (const [c, name, role] of [
  [editor, `edi_${tag}`, "editor"],
  [viewer, `vie_${tag}`, "viewer"],
  [reviewer, `rev_${tag}`, "reviewer"],
] as const) {
  await owner.mutation(api.sharing.invite, { projectId, username: name, role });
  const [inv] = await c.query(api.sharing.myInvites, {});
  await c.mutation(api.sharing.answerInvite, { inviteId: inv!._id, accept: true });
}
const roles = await Promise.all(
  [editor, viewer, reviewer].map(
    async (c) => (await c.query(api.projects.get, { projectId })).role,
  ),
);
check(
  roles.join(",") === "editor,viewer,reviewer",
  "invitations accepted with their roles",
  roles.join(", "),
);

// The editor builds through the real CAD worker; viewer and reviewer cannot change anything.
const pi = {
  length: 100,
  width: 75,
  height: 35,
  wallThickness: 2.5,
  holeDiameter: 2.7,
  holeSpacingX: 58,
  holeSpacingY: 49,
};
const { jobId } = await editor.mutation(api.specifications.submitManual, {
  projectId,
  componentType: "enclosure",
  parameters: pi,
});
check(
  (await code(
    viewer.mutation(api.messages.send, { projectId, content: "hi", attachmentIds: [] }),
  )) === "FORBIDDEN" &&
    (await code(
      reviewer.mutation(api.specifications.submitManual, {
        projectId,
        componentType: "enclosure",
        parameters: pi,
      }),
    )) === "FORBIDDEN" &&
    (await code(
      editor.mutation(api.sharing.invite, { projectId, username: `gst_${tag}`, role: "viewer" }),
    )) === "FORBIDDEN" &&
    (await code(editor.mutation(api.projects.remove, { projectId }))) === "FORBIDDEN",
  "role limits: viewer and reviewer cannot edit, editor cannot share or delete",
);
let job = await editor.query(api.designJobs.get, { jobId });
for (
  const t0 = Date.now();
  !["completed", "failed", "cancelled"].includes(job.status) && Date.now() - t0 < 240_000;
) {
  await sleep(1000);
  job = await editor.query(api.designJobs.get, { jobId });
}
check(
  job.status === "completed" && !!job.revisionId,
  "editor's design built by SolidCraft",
  `${job.status}, ${job.claimedBy}`,
);
const revisionId = job.revisionId as Id<"designRevisions">;
const rev = await viewer.query(api.revisions.get, { revisionId });
check(
  rev.validationStatus === "geometry_validated",
  "viewer can open the revision",
  rev.validationStatus,
);

// Share link.
const { token } = await owner.mutation(api.sharing.createLink, {
  projectId,
  role: "viewer",
  days: 1,
});
check(
  (await guest.mutation(api.sharing.redeemLink, { token })) === projectId,
  "share link opens the project for a signed-in guest",
);
check(
  (await guest.query(api.projects.get, { projectId })).role === "viewer",
  "guest gets the link's role (viewer)",
);

// Reviews.
const before = Date.now();
await reviewer.mutation(api.reviews.submit, {
  revisionId,
  decision: "changes_requested",
  comment: `fillet the corners ${tag}`,
});
await reviewer.mutation(api.reviews.submit, {
  revisionId,
  decision: "approved",
  comment: "ok after discussion",
});
const reviews = await viewer.query(api.reviews.forRevision, { revisionId });
check(
  reviews.reviews.length === 2 &&
    reviews.reviews.every(
      (r) =>
        r.reviewerName === `rev_${tag}` &&
        r.reviewerRole === "reviewer" &&
        r.createdAt >= before - 5_000,
    ) &&
    reviews.summary.approvals[0]?.reviewer === `rev_${tag}`,
  "reviews record the real reviewer, role and time",
);
check(
  (await owner.query(api.revisions.get, { revisionId })).validationStatus ===
    "geometry_validated" &&
    (await code(
      viewer.mutation(api.reviews.submit, { revisionId, decision: "approved", comment: "" }),
    )) === "FORBIDDEN",
  "a review never changes validation; a viewer cannot review",
);
const log = await owner.query(api.audit.forProject, { projectId });
check(
  [
    "share.invite",
    "share.invite.accept",
    "share.link.redeem",
    "review.approved",
    "project.org",
  ].every((a) => log.some((e) => e.action === a)),
  "audit log has the sharing and review events",
  `${log.length} entries`,
);

// Metering: the editor's job, engine time and stored bytes.
const usage = await editor.query(api.audit.myUsage, {});
check(
  usage.totals.job === 1 &&
    (usage.totals.compute_ms ?? 0) > 0 &&
    (usage.totals.storage_bytes ?? 0) > 0,
  "job, engine time and storage metered to the editor",
  `${usage.totals.compute_ms} ms, ${usage.totals.storage_bytes} B`,
);

// Rate limit (messages: 30 a minute) on a fresh project of the guest's own.
const own = await guest.mutation(api.projects.create, {
  name: `limits ${tag}`,
  category: "mechanical",
});
let limited = "no error";
for (let i = 0; i < 31 && limited === "no error"; i++)
  limited = await code(
    guest.mutation(api.messages.send, { projectId: own, content: `ping ${i}`, attachmentIds: [] }),
  );
check(limited === "RATE_LIMITED", "messages are rate-limited per user", limited);

// Operations dashboard: only the operator; live worker heartbeats and job metrics.
const opsFile = ".data/ops-check.json";
let opsPassword: string;
if (existsSync(opsFile)) opsPassword = JSON.parse(readFileSync(opsFile, "utf8")).password;
else {
  opsPassword = randomBytes(18).toString("base64url");
  mkdirSync(".data", { recursive: true });
  writeFileSync(opsFile, JSON.stringify({ username: "formgrid_ops_check", password: opsPassword }));
}
const ops = await account("formgrid_ops_check", opsPassword);
check(
  (await code(owner.query(api.ops.dashboard, {}))) === "FORBIDDEN",
  "the operations dashboard refuses non-operators",
);
const d = await ops.query(api.ops.dashboard, {});
const alive = d.metrics.workers.filter((w) => w.alive).map((w) => w.service);
check(
  alive.includes("cad-worker") && alive.includes("bim-worker"),
  "both workers report heartbeats",
  alive.join(", "),
);
const cad = d.metrics.engines.find((e) => e.engine === "solidcraft");
check(
  (cad?.completed ?? 0) >= 1 && cad?.p50Ms !== null,
  "job metrics include completed CAD jobs",
  `${cad?.completed} completed, p50 ${cad?.p50Ms} ms`,
);
check(
  Array.isArray(d.alerts) && d.rules.length === 3,
  "alert rules are evaluated",
  d.alerts.map((a) => a.rule).join(", ") || "none firing",
);

console.log(failures ? `${failures} CHECK(S) FAILED` : "ALL COLLABORATION CHECKS PASSED");
process.exit(failures ? 1 : 0);
