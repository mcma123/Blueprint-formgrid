/**
 * Phase 7 Train mode against a RUNNING stack (Convex, storage, BIM worker; the agent with a
 * vision-capable model for scans). Uploads drawings through the real upload flow, waits for the
 * worker to read them, recreates them with the IFC pipeline and checks accuracy against the
 * drawing and against the specification the drawing was made from. Confirms one recreation as a
 * held-out example and runs an evaluation. Usage: CONVEX_URL=... pnpm smoke:train (SKIP_AI=1: vector only)
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { ConvexHttpClient } from "convex/browser";
import { attachmentTypeForName } from "@formgrid/shared";
import {
  comparePartSpecs,
  compareSpecs,
  parseBuildingSpecificationForTest,
} from "./train-helpers.js";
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
const username = `train_${randomBytes(4).toString("hex")}`;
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

async function upload(projectId: Id<"projects">, path: string, name: string) {
  const bytes = path.endsWith(".gz") ? gunzipSync(readFileSync(path)) : readFileSync(path);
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
    body: bytes,
  });
  if (!put.ok) throw new Error(`upload failed ${put.status}`);
  const conf = await c.action(api.artifacts.confirmAttachment, {
    artifactId: artifactId as Id<"artifacts">,
  });
  if (!conf.ok) throw new Error(`rejected: ${conf.reason}`);
  return artifactId as Id<"artifacts">;
}

async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms = 300_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    await fresh();
    const v = await f();
    if (ok(v) || Date.now() - t0 > ms) return v;
    await sleep(1500);
  }
}

async function recreateDrawing(file: string, truth: string, label: string) {
  const name = file.split("/").pop()!;
  const { projectId } = await c.mutation(api.train.start, {
    fileName: name,
    rightsConfirmed: true,
  });
  await c.mutation(api.train.attach, {
    projectId,
    artifactId: await upload(projectId, file, name),
  });
  let g = await until(
    () => c.query(api.train.get, { projectId }),
    (x) => !!x && ["extracted", "failed"].includes(x.status),
  );
  check(
    g?.status === "extracted" && !!g.scale,
    `${label}: drawing read and its scale found`,
    g?.status === "failed"
      ? `${g.error?.code} ${g.error?.message}`
      : `${g?.scale?.method}: ${g?.scale?.evidence}`,
  );
  if (g?.status !== "extracted") return null;
  await c.mutation(api.train.recreate, { projectId });
  g = await until(
    () => c.query(api.train.get, { projectId }),
    (x) =>
      !!x?.job &&
      ["completed", "failed", "cancelled"].includes(x.job.status) &&
      (!x.job.revisionId || !!x.accuracy),
  );
  const acc = g?.accuracy;
  check(
    g?.job?.status === "completed" && g.validationStatus === "geometry_validated",
    `${label}: recreation built and validated by the IFC pipeline`,
    `${g?.job?.status}, ${g?.validationStatus}`,
  );
  check(
    !!acc && acc.withinTolerance && acc.roomsRecreated === acc.roomsSource,
    `${label}: IFC room areas within ${acc?.tolerancePct ?? 2} % of the drawing`,
    acc
      ? `${acc.roomsRecreated}/${acc.roomsSource} rooms, max ${acc.maxAreaErrorPct.toFixed(3)} %, openings ${acc.openingsRecreated}/${acc.openingsSource}`
      : "no accuracy",
  );
  check(g?.verified === false, `${label}: shown as a draft until confirmed`);
  const rev = g?.job?.revisionId
    ? await c.query(api.revisions.get, { revisionId: g.job.revisionId })
    : null;
  const t = parseBuildingSpecificationForTest(JSON.parse(readFileSync(truth, "utf8")));
  const recreated = parseBuildingSpecificationForTest(rev?.specification?.spec);
  if (t && recreated) {
    const cmp = compareSpecs(recreated, t);
    check(
      cmp.roomsMatched === cmp.roomsExpected,
      `${label}: matches the specification the drawing came from`,
      `rooms ${cmp.roomsMatched}/${cmp.roomsExpected}, max area error ${cmp.maxAreaErrorPct.toFixed(2)} %, openings ${cmp.openingsMatched}/${cmp.openingsExpected} within ${cmp.openingToleranceMm.toFixed(0)} mm, score ${cmp.score.toFixed(2)}`,
    );
  }
  return projectId;
}

const fx = "packages/recreate/fixtures";
const truth = "packages/design-schema/fixtures/buildings";
const dxf = await recreateDrawing(
  `${fx}/three-bedroom-house.dxf`,
  `${truth}/three-bedroom-house.json`,
  "DXF house",
);
await recreateDrawing(
  `${fx}/single-storey-openings.svg`,
  `${truth}/single-storey-openings.json`,
  "SVG studio",
);
if (process.env.SKIP_AI !== "1") {
  await recreateDrawing(
    `${fx}/single-storey-openings.png`,
    `${truth}/single-storey-openings.json`,
    "scanned studio",
  );
  await recreateDrawing(
    `${fx}/three-bedroom-house.png`,
    `${truth}/three-bedroom-house.json`,
    "scanned house",
  );
}

await recreateDrawing(
  `${fx}/three-bedroom-house.pdf`,
  `${truth}/three-bedroom-house.json`,
  "vector PDF house",
);
if (process.env.SKIP_AI !== "1") {
  await recreateDrawing(
    `${fx}/single-storey-openings.scan.pdf`,
    `${truth}/single-storey-openings.json`,
    "scanned PDF studio",
  );
  for (const name of ["plate", "shaft"]) {
    const { projectId } = await c.mutation(api.train.start, {
      fileName: `${name}.dxf`,
      rightsConfirmed: true,
      discipline: "part",
    });
    await c.mutation(api.train.attach, {
      projectId,
      artifactId: await upload(projectId, `${fx}/parts/${name}.dxf.gz`, `${name}.dxf`),
    });
    let g = await until(
      () => c.query(api.train.get, { projectId }),
      (x) => !!x && ["extracted", "failed"].includes(x.status),
    );
    check(
      g?.status === "extracted",
      `${name} drawing: views read, numbers read by the model`,
      g?.status === "failed"
        ? `${g.error?.code} ${g.error?.message}`
        : `${(g?.plan as { shape?: string })?.shape}; ${g?.scale?.method}: ${g?.scale?.evidence}`,
    );
    if (g?.status !== "extracted") continue;
    await c.mutation(api.train.recreate, { projectId });
    g = await until(
      () => c.query(api.train.get, { projectId }),
      (x) =>
        !!x?.job &&
        ["completed", "failed", "cancelled"].includes(x.job.status) &&
        (!x.job.revisionId || !!x.partAccuracy),
    );
    check(
      g?.job?.status === "completed" && g.validationStatus === "geometry_validated",
      `${name}: built by the CAD engine and validated`,
      `${g?.job?.status}, ${g?.validationStatus}`,
    );
    check(
      !!g?.partAccuracy?.withinTolerance,
      `${name}: engine-measured size matches the drawing`,
      g?.partAccuracy ? `max ${g.partAccuracy.maxErrorPct.toFixed(4)} %` : "no accuracy",
    );
    const rev = g?.job?.revisionId
      ? await c.query(api.revisions.get, { revisionId: g.job.revisionId })
      : null;
    const t = JSON.parse(readFileSync(`${fx}/parts/${name}.spec.json`, "utf8"));
    if (rev?.specification?.spec) {
      const cmp = comparePartSpecs(rev.specification.spec as never, t);
      check(
        cmp.score === 1,
        `${name}: matches the specification the drawing came from`,
        `${cmp.matched}/${cmp.expected} parameters, ${cmp.sameType ? "same type" : "different type"}`,
      );
    }
    check(g?.verified === false, `${name}: draft until confirmed`);
  }
}

if (dxf) {
  await c.mutation(api.train.confirm, { projectId: dxf, useAsExample: true, heldOut: true });
  const g = await c.query(api.train.get, { projectId: dxf });
  check(g?.verified === true, "a person's confirmation marks it verified");
  await c.mutation(api.train.evaluate, {});
  const run = await until(
    () => c.query(api.train.evalRuns, {}),
    (x) => x[0]?.status === "completed",
  );
  check(
    run[0]?.status === "completed" && (run[0].meanScore ?? 0) === 1,
    "held-out evaluation re-reads the drawing and scores it",
    `score ${run[0]?.meanScore}`,
  );
}
console.log(failures ? `${failures} CHECK(S) FAILED` : "ALL TRAIN CHECKS PASSED");
process.exit(failures ? 1 : 0);
