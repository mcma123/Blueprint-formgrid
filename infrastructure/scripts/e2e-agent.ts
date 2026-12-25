/**
 * Live AI check against a RUNNING stack with a configured model (agent service with a provider
 * key, Convex, storage, CAD and BIM workers). Sends real prompts through the chat and follows
 * them to the engines. Usage: CONVEX_URL=http://127.0.0.1:3210 pnpm smoke:agent
 * Model output varies; this checks the pipeline's outcome, not exact numbers.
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
const username = `agent_${randomBytes(4).toString("hex")}`;
const password = randomBytes(18).toString("base64url");
const signUp = await c.mutation(api.auth.signUpWithUsernamePassword, { username, password });
if (signUp.status !== "complete") throw new Error("sign-up failed");
c.setAuth(signUp.tokens.accessToken);
// Access tokens are short-lived; this run takes minutes, so every call refreshes the
// session when it is older than a minute.
let authedAt = Date.now();
async function keepAuth() {
  if (Date.now() - authedAt < 60_000) return;
  const r = await new ConvexHttpClient(url).mutation(api.auth.signInWithUsernamePassword, {
    username,
    password,
  });
  if (r.status !== "complete") throw new Error("sign-in failed");
  c.setAuth(r.tokens.accessToken);
  authedAt = Date.now();
}
const rawQuery = c.query.bind(c);
const rawMutation = c.mutation.bind(c);
const rawAction = c.action.bind(c);
c.query = (async (...a: unknown[]) => {
  await keepAuth();
  return (rawQuery as (...x: unknown[]) => Promise<unknown>)(...a);
}) as typeof c.query;
c.mutation = (async (...a: unknown[]) => {
  await keepAuth();
  return (rawMutation as (...x: unknown[]) => Promise<unknown>)(...a);
}) as typeof c.mutation;
c.action = (async (...a: unknown[]) => {
  await keepAuth();
  return (rawAction as (...x: unknown[]) => Promise<unknown>)(...a);
}) as typeof c.action;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(projectId: Id<"projects">, content: string) {
  await keepAuth();
  const t0 = Date.now();
  const { replyId } = await c.mutation(api.messages.send, {
    projectId,
    content,
    attachmentIds: [],
  });
  for (;;) {
    await keepAuth();
    const msgs = await c.query(api.messages.list, { projectId });
    const r = msgs.find((m) => m._id === replyId)!;
    if (r.status !== "pending" || Date.now() - t0 > 240_000)
      return { reply: r, seconds: (Date.now() - t0) / 1000 };
    await sleep(1000);
  }
}
async function waitJob(jobId: Id<"designJobs">) {
  const t0 = Date.now();
  for (;;) {
    await keepAuth();
    const j = await c.query(api.designJobs.get, { jobId });
    if (["completed", "failed", "cancelled"].includes(j.status) || Date.now() - t0 > 240_000)
      return j;
    await sleep(1000);
  }
}

// ── Building: the Phase 3 exit prompt ──
const house = await c.mutation(api.projects.create, {
  name: "AI house",
  category: "architectural",
});
const h = await ask(house, "Design a three-bedroom modern house with a double garage.");
console.log(
  `  agent (${h.seconds.toFixed(1)} s): ${h.reply.content.slice(0, 300).replace(/\s+/g, " ")}`,
);
if (h.reply.error)
  console.log(`  error: ${h.reply.error.code} ${h.reply.error.message.slice(0, 300)}`);
check(
  h.reply.status === "complete" && Boolean(h.reply.jobId),
  "house prompt → validated building spec → BIM job",
);
if (h.reply.jobId) {
  const j = await waitJob(h.reply.jobId);
  const rev = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  const beds = rev?.building?.spaces.filter((s) => s.type === "bedroom").length ?? 0;
  const garage = rev?.building?.spaces.find((s) => s.type === "garage");
  check(
    rev?.validationStatus === "geometry_validated" && rev.artifacts.some((a) => a.kind === "ifc"),
    "house: real IFC model built and geometry validated",
    `${rev?.building?.spaces.length} rooms, ${rev?.building?.netFloorAreaM2.toFixed(2)} m², ${rev?.validationStatus}`,
  );
  check(
    beds === 3 && (garage?.netAreaM2 ?? 0) > 30,
    "house: three bedrooms and a double garage",
    `bedrooms ${beds}, garage ${garage?.netAreaM2.toFixed(2)} m²`,
  );
}

// ── Phase 4: a house with an upstairs ──
const tall = await c.mutation(api.projects.create, {
  name: "AI two-storey",
  category: "architectural",
});
const t2 = await ask(
  tall,
  "Design a house with three bedrooms and a bathroom upstairs, and a living room, kitchen and double garage downstairs.",
);
console.log(
  `  agent (${t2.seconds.toFixed(1)} s): ${t2.reply.content.slice(0, 220).replace(/\s+/g, " ")}`,
);
if (t2.reply.error)
  console.log(`  error: ${t2.reply.error.code} ${t2.reply.error.message.slice(0, 300)}`);
if (t2.reply.jobId) {
  const j = await waitJob(t2.reply.jobId);
  const rev = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  const up = rev?.building?.spaces.filter((x) => x.storey === "First floor") ?? [];
  check(
    rev?.validationStatus === "geometry_validated" &&
      rev.building?.storeys.length === 2 &&
      (rev.building.counts.IfcStair ?? 0) === 1,
    "upstairs prompt → two-storey IFC with a stair, validated",
    `${rev?.building?.storeys.length} storeys, ${rev?.building?.counts.IfcStair ?? 0} stair, ${rev?.validationStatus}`,
  );
  check(
    up.filter((x) => x.type === "bedroom").length === 3,
    "the three bedrooms are upstairs",
    up.map((x) => x.name).join(", "),
  );
} else
  check(
    false,
    "upstairs prompt → two-storey IFC with a stair, validated",
    t2.reply.content.slice(0, 120),
  );

// ── Part: the Phase 1 demo prompt, then a dimensional change (Phase 2) ──
const pi = await c.mutation(api.projects.create, {
  name: "AI Pi enclosure",
  category: "electronics_enclosure",
});
const p = await ask(
  pi,
  "Design an enclosure for a Raspberry Pi with ventilation and mounting holes.",
);
console.log(
  `  agent (${p.seconds.toFixed(1)} s): ${p.reply.content.slice(0, 300).replace(/\s+/g, " ")}`,
);
if (p.reply.error)
  console.log(`  error: ${p.reply.error.code} ${p.reply.error.message.slice(0, 300)}`);
check(
  p.reply.status === "complete" && Boolean(p.reply.jobId),
  "Pi prompt → validated spec → CAD job",
);
if (p.reply.jobId) {
  const j = await waitJob(p.reply.jobId);
  const rev = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  const size = rev
    ? rev.measured.bboxMax.map((v, i) => +(v - rev.measured.bboxMin[i]!).toFixed(2))
    : [];
  check(
    rev?.validationStatus === "geometry_validated",
    "Pi enclosure built by SolidCraft and validated",
    `${size.join(" × ")} mm`,
  );
  if (rev) {
    const m = await ask(pi, "Make it 10 mm taller.");
    console.log(
      `  agent (${m.seconds.toFixed(1)} s): ${m.reply.content.slice(0, 200).replace(/\s+/g, " ")}`,
    );
    check(
      Boolean(m.reply.proposalId),
      "change request becomes a pending proposal (not applied yet)",
    );
    if (m.reply.proposalId) {
      const prop = await c.query(api.proposals.get, { proposalId: m.reply.proposalId });
      const hChange = prop.change.changes.find((x) => x.key === "height");
      check(
        hChange !== undefined && Math.abs((hChange.to ?? 0) - (hChange.from ?? 0) - 10) < 1e-6,
        "the proposal changes only the height, by +10 mm",
        prop.change.changes.map((x) => `${x.key} ${x.from}→${x.to}`).join(", "),
      );
      const applied = await c.mutation(api.proposals.apply, { proposalId: m.reply.proposalId });
      const j2 = await waitJob(applied.jobId);
      const r2 = j2.revisionId
        ? await c.query(api.revisions.get, { revisionId: j2.revisionId })
        : null;
      const z = r2 ? r2.measured.bboxMax[2]! - r2.measured.bboxMin[2]! : NaN;
      check(
        r2?.operation === "modify" && Math.abs(z - (size[2] ?? 0) - 10) < 1e-3,
        "applied in place; engine measures +10 mm height",
        `${size[2]} → ${z.toFixed(2)} mm`,
      );
    }
  }
}
// ── The spec's change examples (2.1.3) and clarifying questions (1.11.3) ──
async function buildFrom(name: string, category: "mechanical", prompt: string) {
  const pid = await c.mutation(api.projects.create, { name, category });
  const r = await ask(pid, prompt);
  console.log(
    `  agent (${r.seconds.toFixed(1)} s): ${r.reply.content.slice(0, 160).replace(/\s+/g, " ")}`,
  );
  const j = r.reply.jobId ? await waitJob(r.reply.jobId) : null;
  const rev = j?.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  return { pid, rev };
}
async function change(pid: Id<"projects">, prompt: string) {
  const m = await ask(pid, prompt);
  console.log(
    `  agent (${m.seconds.toFixed(1)} s): ${m.reply.content.slice(0, 160).replace(/\s+/g, " ")}`,
  );
  if (!m.reply.proposalId) return { prop: null, rev: null };
  const prop = await c.query(api.proposals.get, { proposalId: m.reply.proposalId });
  const applied = await c.mutation(api.proposals.apply, { proposalId: m.reply.proposalId });
  const j = await waitJob(applied.jobId);
  const rev = j.revisionId ? await c.query(api.revisions.get, { revisionId: j.revisionId }) : null;
  return { prop, rev };
}
const shaft = await buildFrom(
  "AI shaft",
  "mechanical",
  "Design a cylindrical steel shaft, 20 mm in diameter and 100 mm long.",
);
check(
  shaft.rev?.validationStatus === "geometry_validated",
  "shaft built from a prompt",
  shaft.rev
    ? shaft.rev.measured.bboxMax
        .map((v, i) => +(v - shaft.rev!.measured.bboxMin[i]!).toFixed(2))
        .join(" × ")
    : "no revision",
);
if (shaft.rev) {
  const { prop, rev } = await change(shaft.pid, "Increase the shaft diameter by 15 mm.");
  const d = prop?.change.changes.find((x) => x.key === "diameter");
  const x = rev ? rev.measured.bboxMax[0]! - rev.measured.bboxMin[0]! : NaN;
  check(
    d?.from === 20 && d?.to === 35 && rev?.operation === "modify" && Math.abs(x - 35) < 1e-3,
    '"increase shaft diameter by 15 mm" → Ø35 measured, in place',
    `${d?.from}→${d?.to}, measured ${x.toFixed(3)} mm`,
  );
}
const plate = await buildFrom(
  "AI plate",
  "mechanical",
  "Design an aluminium plate 100 by 60 mm and 5 mm thick, no holes.",
);
check(plate.rev?.validationStatus === "geometry_validated", "plate built from a prompt");
if (plate.rev) {
  const { prop, rev } = await change(plate.pid, "Add four mounting holes to this design.");
  const holes = rev?.validation?.findings.find((f) => f.check === "holePositions");
  check(
    (prop?.change.addedGroups ?? []).includes("holes") &&
      rev?.validationStatus === "geometry_validated" &&
      holes?.severity === "info",
    '"add four mounting holes" → holes added in place, centres measured',
    `${prop?.change.addedGroups.join(",")}; ${holes?.message ?? "no hole check"}`,
  );
}
const vague = await c.mutation(api.projects.create, { name: "AI vague", category: "mechanical" });
const q = await ask(vague, "Make me a box that is 50 mm long and also 80 mm long.");
console.log(
  `  agent (${q.seconds.toFixed(1)} s): ${q.reply.content.slice(0, 160).replace(/\s+/g, " ")} ${JSON.stringify(q.reply.questions ?? [])}`,
);
check(
  (q.reply.questions?.length ?? 0) > 0 && !q.reply.jobId,
  "contradictory request → clarifying question, nothing built",
);

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL AGENT CHECKS PASSED");
process.exit(failures ? 1 : 0);
