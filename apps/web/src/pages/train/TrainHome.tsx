import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { FileUp, FlaskConical } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import { Wordmark } from "../../components/brand/Wordmark";
import { Button } from "../../components/ui/Button";
import { errorText } from "../../lib/errors";
import { relativeTime } from "../../lib/format";
import { useUploadAttachment } from "../../lib/startDesign";

const STATUS: Record<string, string> = {
  awaiting_upload: "waiting for upload",
  reading: "reading the image",
  queued: "queued",
  extracting: "reading the drawing",
  extracted: "read — confirm the scale",
  building: "draft — not verified",
  confirmed: "confirmed",
  failed: "failed",
};

/**
 * Train mode (Phase 7): upload existing drawings (house plans first) to recreate them as
 * editable FORMGRID buildings; confirmed recreations become examples, held-out ones measure
 * the recreation accuracy over time.
 */
export function TrainHome() {
  const list = useQuery(api.train.list);
  const examples = useQuery(api.train.examples);
  const runs = useQuery(api.train.evalRuns);
  const start = useMutation(api.train.start);
  const attach = useMutation(api.train.attach);
  const evaluate = useMutation(api.train.evaluate);
  const setHeldOut = useMutation(api.train.setHeldOut);
  const removeExample = useMutation(api.train.removeExample);
  const upload = useUploadAttachment();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [rights, setRights] = useState(false);
  const [discipline, setDiscipline] = useState<"building" | "part">("building");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [exportRights, setExportRights] = useState(false);
  const exported = useQuery(
    api.train.exportExamples,
    exportRights ? { rightsConfirmed: true } : "skip",
  );

  return (
    <div className="min-h-screen bg-[#f6f8fa]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-6">
          <Link to="/app">
            <Wordmark />
          </Link>
          <span className="label-tech text-[10px] text-steel">Train</span>
          <Link to="/app" className="ml-auto text-[13px] text-active hover:underline">
            Projects
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-[1200px] space-y-10 px-6 py-10">
        <div>
          <h1 className="text-[40px] leading-none font-extrabold tracking-[-0.03em]">Train</h1>
          <p className="mt-2 max-w-[760px] text-[14px] text-steel">
            Upload an existing floor plan (DXF, SVG, IFC, PDF, or a scanned PNG/JPEG) or a part
            drawing (DXF). FORMGRID reads its rooms, walls and openings, recreates it as an editable
            building with the same IFC pipeline as any design, and shows how closely it matches the
            drawing. A recreation stays a draft until you confirm it.
          </p>
        </div>

        <section aria-label="New recreation" className="border border-line bg-white p-5">
          <h2 className="label-tech flex items-center gap-2 text-[10.5px] text-steel">
            <FileUp size={13} /> New recreation
          </h2>
          <form
            className="mt-3 space-y-3 text-[13px]"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!file) return;
              setErr(null);
              setBusy(true);
              try {
                const { projectId } = await start({
                  fileName: file.name,
                  rightsConfirmed: true,
                  discipline,
                });
                const artifactId = await upload(projectId, file);
                await attach({ projectId, artifactId });
                navigate(`/app/train/${projectId}`);
              } catch (x) {
                setErr(errorText(x).message);
                setBusy(false);
              }
            }}
          >
            <div className="flex gap-4" role="radiogroup" aria-label="Kind of drawing">
              {(
                [
                  ["building", "Floor plan (DXF, SVG, IFC, PDF, PNG, JPEG)"],
                  ["part", "Part drawing (DXF with front/top/side views)"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="discipline"
                    checked={discipline === k}
                    onChange={() => setDiscipline(k)}
                  />
                  {label}
                </label>
              ))}
            </div>
            <input
              type="file"
              aria-label="Drawing to recreate"
              accept={discipline === "part" ? ".dxf" : ".dxf,.svg,.ifc,.pdf,.png,.jpg,.jpeg"}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={rights}
                onChange={(e) => setRights(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I own this drawing or have permission to use it. It stays in my account; nothing is
                shared with other accounts.
              </span>
            </label>
            <Button type="submit" variant="dark" disabled={!file || !rights || busy}>
              {busy ? "Uploading…" : "Upload and read"}
            </Button>
            {err && <p className="text-err">{err}</p>}
          </form>
        </section>

        <section aria-label="Recreations">
          <h2 className="label-tech text-[10.5px] text-steel">Your recreations</h2>
          <ul className="mt-2 divide-y divide-line border border-line bg-white text-[13px]">
            {list?.map((r) => (
              <li key={r.projectId} className="flex items-center gap-3 px-4 py-2.5">
                <Link
                  to={`/app/train/${r.projectId}`}
                  className="font-semibold text-active hover:underline"
                >
                  {r.fileName}
                </Link>
                <span className="data text-[11px] text-steel">
                  {r.kind.toUpperCase()} · {r.discipline === "part" ? "part" : "floor plan"}
                </span>
                <span
                  className={`data text-[11px] ${r.verified ? "text-ok" : r.status === "failed" ? "text-err" : "text-steel"}`}
                >
                  {STATUS[r.status] ?? r.status}
                </span>
                <span className="data ml-auto text-[11px] text-steel">
                  {relativeTime(r.createdAt)}
                </span>
              </li>
            ))}
            {list && !list.length && <li className="px-4 py-3 text-steel">No recreations yet.</li>}
          </ul>
        </section>

        <section aria-label="Examples and evaluation" className="grid gap-6 lg:grid-cols-2">
          <div className="border border-line bg-white p-4">
            <h2 className="label-tech text-[10.5px] text-steel">
              Example library ({examples?.length ?? 0})
            </h2>
            <p className="mt-1 text-[12px] text-steel">
              Confirmed recreations you chose to keep. Held-out examples are used only to measure
              accuracy; the others are given to the architectural agent as reference.
            </p>
            <ul className="mt-2 divide-y divide-line text-[12.5px]">
              {examples?.map((e) => (
                <li key={e._id} className="flex items-center gap-2 py-1.5">
                  <span className="font-semibold">{e.fileName}</span>
                  <span className="data text-[11px] text-steel">
                    {e.summary.rooms} rooms · {e.summary.netAreaM2} m²
                  </span>
                  {e.shared ? (
                    <span className="data ml-auto text-[11px] text-steel">
                      shared by your organisation
                    </span>
                  ) : (
                    <>
                      <label className="ml-auto flex items-center gap-1 text-[11.5px]">
                        <input
                          type="checkbox"
                          checked={e.heldOut}
                          onChange={(x) =>
                            void setHeldOut({ exampleId: e._id, heldOut: x.target.checked })
                          }
                        />
                        held out
                      </label>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void removeExample({ exampleId: e._id })}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <label className="mt-3 flex items-start gap-2 text-[12px]">
              <input
                type="checkbox"
                checked={exportRights}
                onChange={(e) => setExportRights(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Export the verified set for model fine-tuning: I confirm I may share these drawings
                for that purpose.
              </span>
            </label>
            {exported && (
              <a
                className="mt-1 inline-block text-[12px] text-active hover:underline"
                download="formgrid-train-examples.json"
                href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(exported, null, 1))}`}
              >
                Download {exported.examples.length} example(s) (JSON)
              </a>
            )}
          </div>
          <div className="border border-line bg-white p-4">
            <h2 className="label-tech flex items-center gap-2 text-[10.5px] text-steel">
              <FlaskConical size={13} /> Recreation accuracy (held-out)
            </h2>
            <Button
              className="mt-2"
              size="sm"
              variant="outline"
              onClick={async () => {
                setErr(null);
                try {
                  await evaluate({});
                } catch (x) {
                  setErr(errorText(x).message);
                }
              }}
            >
              Run evaluation
            </Button>
            <ol className="mt-3 space-y-2 text-[12.5px]">
              {runs?.map((r) => (
                <li key={r._id} data-testid="eval-run">
                  <div className="flex items-center gap-2">
                    <span className="data text-[11px] text-steel">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    <span className="font-semibold">
                      {r.status === "completed"
                        ? `score ${(100 * (r.meanScore ?? 0)).toFixed(0)} %`
                        : `running ${r.results.length}/${r.total}`}
                    </span>
                  </div>
                  <div className="mt-1 h-2 bg-line">
                    <div
                      className="h-2 bg-active"
                      style={{ width: `${100 * (r.meanScore ?? 0)}%` }}
                    />
                  </div>
                  <ul className="data mt-1 text-[11px] text-steel">
                    {r.results.map((x) => (
                      <li key={x.exampleId}>
                        {x.fileName}:{" "}
                        {x.error
                          ? x.error
                          : `rooms ${x.roomsMatched}/${x.roomsExpected} within 2 %, openings ${x.openingsMatched}/${x.openingsExpected}, max area error ${x.maxAreaErrorPct?.toFixed(2)} %`}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
              {runs && !runs.length && <li className="text-steel">No evaluation yet.</li>}
            </ol>
          </div>
        </section>
      </main>
    </div>
  );
}
