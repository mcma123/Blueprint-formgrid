/**
 * Deployment smoke test (6.4.5): run against ANY deployed FORMGRID stack, local or the VPS.
 * Checks the web container (health, SPA fallback, security headers, immutable assets), the
 * Convex API, a full CAD job through the worker and object storage (signed GLB download with
 * the recorded checksum), a BIM job (IFC), and that the backend reaches the agent service.
 * Creates one throwaway account and deletes its projects afterwards.
 * Usage: WEB_URL=https://app.example.com CONVEX_URL=https://api.example.com pnpm smoke:deploy
 *        (SKIP_BIM=1 / SKIP_AGENT=1 to leave a service out)
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

const webUrl = (process.env.WEB_URL ?? "").replace(/\/$/, "");
const convexUrl = (process.env.CONVEX_URL ?? "").replace(/\/$/, "");
if ((!webUrl && process.env.SKIP_WEB !== "1") || !convexUrl)
  throw new Error("set WEB_URL and CONVEX_URL");
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();

// ---- web container (SKIP_WEB=1 when no web container is part of the stack under test)
const skipWeb = process.env.SKIP_WEB === "1";
if (!skipWeb) {
  const health = await fetch(`${webUrl}/healthz`).catch(() => null);
  check(health?.status === 200, "web /healthz answers 200", String(health?.status));
  const index = await fetch(`${webUrl}/app/some/deep/link`);
  const html = await index.text();
  check(
    index.status === 200 && html.includes('<div id="root"'),
    "SPA routes fall back to index.html",
  );
  check(
    index.headers.get("x-content-type-options") === "nosniff" &&
      !!index.headers.get("x-frame-options"),
    "security headers present",
  );
  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const assetRes = asset ? await fetch(`${webUrl}${asset}`) : null;
  check(
    !!assetRes?.ok && /immutable/.test(assetRes.headers.get("cache-control") ?? ""),
    "hashed assets cached as immutable",
    asset,
  );
  if (webUrl.startsWith("https://")) {
    const plain = await fetch(webUrl.replace("https://", "http://"), { redirect: "manual" }).catch(
      () => null,
    );
    check(
      !plain || plain.status === 301 || plain.status === 308 || plain.status === 302,
      "plain HTTP redirects to HTTPS",
      String(plain?.status),
    );
  }
}

// ---- Convex
const ver = await fetch(`${convexUrl}/version`).catch(() => null);
check(!!ver?.ok, "Convex API reachable", ver ? (await ver.text()).slice(0, 40) : "no answer");
const c = new ConvexHttpClient(convexUrl);
const username = `smoke_${randomBytes(4).toString("hex")}`;
const r = await c.mutation(api.auth.signUpWithUsernamePassword, {
  username,
  password: randomBytes(18).toString("base64url"),
});
check(r.status === "complete", "sign-up works");
if (r.status !== "complete") process.exit(1);
c.setAuth(r.tokens.accessToken);
const created: Id<"projects">[] = [];

async function waitJob(jobId: Id<"designJobs">, limitMs = 300_000) {
  const start = Date.now();
  for (;;) {
    const j = await c.query(api.designJobs.get, { jobId });
    if (["completed", "failed", "cancelled"].includes(j.status) || Date.now() - start > limitMs)
      return { j, ms: Date.now() - start };
    await sleep(1000);
  }
}

try {
  // ---- CAD worker + object storage
  const pid = await c.mutation(api.projects.create, {
    name: "Deploy smoke part",
    category: "mechanical",
  });
  created.push(pid);
  const { jobId } = await c.mutation(api.specifications.submitManual, {
    projectId: pid,
    componentType: "box",
    parameters: { length: 40, width: 30, height: 20 },
  });
  const { j, ms } = await waitJob(jobId);
  check(
    j.status === "completed",
    "CAD job completed by the worker",
    `${j.status} in ${(ms / 1000).toFixed(1)} s, ${j.claimedBy}`,
  );
  if (j.revisionId) {
    const rev = await c.query(api.revisions.get, { revisionId: j.revisionId });
    check(
      rev.validationStatus === "geometry_validated",
      "box measured and validated",
      rev.validationStatus,
    );
    const glb = rev.artifacts.find((a) => a.kind === "glb");
    if (glb) {
      const { url } = await c.action(api.artifacts.downloadUrl, { artifactId: glb._id });
      const res = await fetch(url);
      const bytes = Buffer.from(await res.arrayBuffer());
      check(
        res.ok && bytes.subarray(0, 4).toString() === "glTF",
        "GLB downloads through a signed URL",
        `${bytes.length} B`,
      );
      check(
        createHash("sha256").update(bytes).digest("hex") === glb.sha256,
        "downloaded bytes match the recorded SHA-256",
      );
      // Alter the signature (the longest query value, for both the local and the S3 signer).
      const tampered = new URL(url);
      const [k, val] = [...tampered.searchParams].sort((a, b) => b[1].length - a[1].length)[0]!;
      tampered.searchParams.set(k, val.slice(0, -1) + (val.endsWith("0") ? "1" : "0"));
      const bad = await fetch(tampered).catch(() => null);
      check(!bad || bad.status >= 400, "a tampered signed URL is refused", String(bad?.status));
    } else check(false, "GLB artifact present");
  }

  // ---- BIM worker
  if (process.env.SKIP_BIM !== "1") {
    const bid = await c.mutation(api.projects.create, {
      name: "Deploy smoke room",
      category: "architectural",
    });
    created.push(bid);
    const spec = JSON.parse(
      readFileSync("packages/design-schema/fixtures/buildings/single-room.json", "utf8"),
    );
    const { jobId: bj } = await c.mutation(api.specifications.submitBuilding, {
      projectId: bid,
      spec,
    });
    const b = await waitJob(bj);
    check(
      b.j.status === "completed",
      "BIM job completed by the worker",
      `${b.j.status} in ${(b.ms / 1000).toFixed(1)} s`,
    );
    if (b.j.revisionId) {
      const rev = await c.query(api.revisions.get, { revisionId: b.j.revisionId });
      check(
        rev.artifacts.some((a) => a.kind === "ifc"),
        "IFC file stored",
        rev.validationStatus,
      );
    }
  }

  // ---- agent reachable from the backend (answers, or says no model is configured; never hangs)
  if (process.env.SKIP_AGENT !== "1") {
    const { replyId } = await c.mutation(api.messages.send, {
      projectId: pid,
      content: "What units does this project use?",
      attachmentIds: [],
    });
    let reply;
    for (const s = Date.now(); Date.now() - s < 120_000;) {
      reply = (await c.query(api.messages.list, { projectId: pid })).find((m) => m._id === replyId);
      if (reply && reply.status !== "pending") break;
      await sleep(1000);
    }
    const reached =
      reply &&
      reply.status !== "pending" &&
      reply.error?.code !== "AGENT_UNREACHABLE" &&
      reply.error?.code !== "NOT_CONFIGURED";
    check(
      Boolean(reached),
      "the backend reaches the agent service",
      reply ? `${reply.status}${reply.error ? ` ${reply.error.code}` : ""}` : "no reply",
    );
  }
} finally {
  for (const p of created)
    await c.mutation(api.projects.remove, { projectId: p }).catch(() => undefined);
}

console.log(
  `${failures ? `${failures} CHECK(S) FAILED` : "ALL DEPLOYMENT SMOKE CHECKS PASSED"} in ${((Date.now() - t0) / 1000).toFixed(0)} s`,
);
process.exit(failures ? 1 : 0);
