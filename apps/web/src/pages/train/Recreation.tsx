import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Wordmark } from "../../components/brand/Wordmark";
import { Button } from "../../components/ui/Button";
import { errorText } from "../../lib/errors";
import { useSignedUrl } from "../studio/useDownload";

type Rect = [number, number, number, number];
type Plan = {
  sourceKind: string;
  drawingUnit: string;
  storeys: {
    name: string;
    rooms: { label: string; rect: Rect; confidence: number }[];
    openings: { kind: string; x: number; y: number; width: number; confidence: number }[];
    outline?: Rect | null;
  }[];
  dimensions: { text: string; valueM: number | null; lengthUnits: number | null }[];
  issues: string[];
};
type SpecRoom = { id: string; name: string; x: number; y: number; width: number; depth: number };

/** The source drawing with what was read (filled) and the recreation (dashed) on top. */
function Overlay({
  plan,
  imageUrl,
  spec,
  shift,
  mpu,
}: {
  plan: Plan;
  imageUrl: string | null;
  spec: SpecRoom[] | null;
  shift: number[] | null;
  mpu: number | null;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const st = plan.storeys[0];
  if (!st) return null;
  const raster = plan.sourceKind === "raster";
  const all = [...st.rooms.map((r) => r.rect), ...(st.outline ? [st.outline] : [])];
  const minX = Math.min(...all.map((r) => r[0]));
  const minY = Math.min(...all.map((r) => r[1]));
  const maxX = Math.max(...all.map((r) => r[2]));
  const maxY = Math.max(...all.map((r) => r[3]));
  // Drawing units → overlay coordinates: images use their own pixels (y down); a DXF/IFC is drawn
  // from its geometry alone.
  const withImage = imageUrl && size && (plan.sourceKind === "svg" || raster);
  const toY = (y: number) =>
    withImage ? (raster ? size!.h - y : -y) : maxY - y + (maxY - minY) * 0.05;
  const toX = (x: number) => (withImage ? x : x - minX + (maxX - minX) * 0.05);
  const vw = withImage ? size!.w : (maxX - minX) * 1.1;
  const vh = withImage ? size!.h : (maxY - minY) * 1.1;
  const sw = Math.max(vw, vh) / 400;
  const rect = (r: Rect) => ({
    x: toX(r[0]),
    y: toY(r[3]),
    width: r[2] - r[0],
    height: r[3] - r[1],
  });
  const recreated =
    spec && shift && mpu
      ? spec.map((r) => {
          const u = (mm: number, s: number) => (mm / 1000 + s) / mpu;
          return {
            id: r.id,
            r: [
              u(r.x, shift[0]!),
              u(r.y, shift[1]!),
              u(r.x + r.width, shift[0]!),
              u(r.y + r.depth, shift[1]!),
            ] as Rect,
          };
        })
      : [];
  return (
    <div className="relative border border-line bg-white">
      {imageUrl && (plan.sourceKind === "svg" || raster) && (
        <img
          src={imageUrl}
          alt="Source drawing"
          className="block w-full"
          onLoad={(e) =>
            setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
          }
        />
      )}
      <svg
        viewBox={`0 0 ${vw} ${vh}`}
        className={withImage ? "absolute inset-0 h-full w-full" : "block w-full"}
        style={withImage ? undefined : { aspectRatio: `${vw} / ${vh}` }}
        aria-label="Overlay of the drawing and the recreation"
      >
        {!withImage && st.outline && (
          <rect {...rect(st.outline)} fill="#dfe3e8" stroke="#555" strokeWidth={sw} />
        )}
        {st.rooms.map((r, i) => (
          <g key={i}>
            <rect
              {...rect(r.rect)}
              fill={r.confidence < 0.6 ? "rgba(220,120,0,0.25)" : "rgba(37,99,235,0.14)"}
              stroke="#2563eb"
              strokeWidth={sw}
            />
            {!withImage && (
              <text
                x={toX((r.rect[0] + r.rect[2]) / 2)}
                y={toY((r.rect[1] + r.rect[3]) / 2)}
                fontSize={sw * 14}
                textAnchor="middle"
                fill="#111"
              >
                {r.label}
              </text>
            )}
          </g>
        ))}
        {recreated.map((q) => (
          <rect
            key={q.id}
            {...rect(q.r)}
            fill="none"
            stroke="#e11d48"
            strokeWidth={sw * 1.4}
            strokeDasharray={`${sw * 6} ${sw * 4}`}
          />
        ))}
        {st.openings.map((o, i) => (
          <circle
            key={i}
            cx={toX(o.x)}
            cy={toY(o.y)}
            r={sw * 5}
            fill={o.kind === "door" ? "#16a34a" : "#0891b2"}
            opacity={0.8}
          />
        ))}
      </svg>
      <p className="data border-t border-line px-3 py-1.5 text-[11px] text-steel">
        blue: rooms read from the drawing · red dashed: recreated wall centre lines · dots: doors
        (green), windows (teal)
      </p>
    </div>
  );
}

export function Recreation() {
  const { projectId } = useParams();
  const pid = projectId as Id<"projects">;
  const g = useQuery(api.train.get, { projectId: pid });
  const rev = useQuery(
    api.revisions.get,
    g?.job?.revisionId ? { revisionId: g.job.revisionId } : "skip",
  );
  const recreate = useMutation(api.train.recreate);
  const confirm = useMutation(api.train.confirm);
  const { url } = useSignedUrl(g?.artifactId ?? undefined);
  const [mmPerUnit, setMmPerUnit] = useState("");
  const [keep, setKeep] = useState(true);
  const [heldOut, setHeldOut] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const plan = g?.plan as Plan | null | undefined;
  const specRooms = useMemo(() => {
    const s = rev?.specification?.spec as
      { building?: { storeys?: { rooms: SpecRoom[] }[] } } | undefined;
    return s?.building?.storeys?.[0]?.rooms ?? null;
  }, [rev]);
  if (g === undefined) return <p className="label-tech p-6 text-steel">Loading…</p>;
  if (g === null)
    return (
      <p className="p-6">
        This project is not a recreation.{" "}
        <Link className="text-active" to="/app/train">
          Train
        </Link>
      </p>
    );
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    setBusy(true);
    try {
      await f();
    } catch (x) {
      setErr(errorText(x).message);
    } finally {
      setBusy(false);
    }
  };
  const acc = g.accuracy;
  return (
    <div className="min-h-screen bg-[#f6f8fa]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[1300px] items-center gap-6 px-6">
          <Link to="/app">
            <Wordmark />
          </Link>
          <Link to="/app/train" className="label-tech text-[10px] text-steel hover:text-active">
            Train
          </Link>
          <span className="truncate text-[13px] font-semibold">{g.fileName}</span>
          <span
            data-testid="verification"
            className={`label-tech ml-auto border px-2 py-0.5 text-[10px] ${g.verified ? "border-ok text-ok" : "border-warn text-warn"}`}
          >
            {g.verified ? "Confirmed by a person" : "Draft — not verified"}
          </span>
          <Link to={`/app/p/${pid}`} className="text-[13px] text-active hover:underline">
            Open in studio
          </Link>
        </div>
      </header>
      <main className="mx-auto grid max-w-[1300px] gap-6 px-6 py-8 lg:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          {plan ? (
            <Overlay
              plan={plan}
              imageUrl={url ?? null}
              spec={specRooms}
              shift={g.recreation?.shiftM ?? null}
              mpu={g.scale?.metresPerUnit ?? null}
            />
          ) : (
            <div className="border border-line bg-white p-10 text-center text-[14px] text-steel">
              {g.status === "failed"
                ? `Could not read the drawing: ${g.error?.message}`
                : `Status: ${g.status.replace("_", " ")}…`}
            </div>
          )}
          {acc && (
            <section
              aria-label="Deviations"
              className="border border-line bg-white p-4 text-[13px]"
            >
              <h2 className="label-tech text-[10.5px] text-steel">Recreation vs the drawing</h2>
              <p
                className={`mt-1 font-semibold ${acc.withinTolerance ? "text-ok" : "text-err"}`}
                data-testid="accuracy"
              >
                {acc.roomsRecreated}/{acc.roomsSource} rooms · largest area deviation{" "}
                {acc.maxAreaErrorPct.toFixed(2)} % (tolerance {acc.tolerancePct} %) · openings{" "}
                {acc.openingsRecreated}/{acc.openingsSource}
                {acc.maxOpeningPositionErrorM !== null
                  ? `, furthest ${(acc.maxOpeningPositionErrorM * 1000).toFixed(0)} mm off`
                  : ""}
              </p>
              <table className="data mt-2 w-full text-[12px]">
                <thead>
                  <tr className="text-left text-steel">
                    <th>Room</th>
                    <th>Drawing m²</th>
                    <th>Recreated m² (IFC)</th>
                    <th>Deviation</th>
                  </tr>
                </thead>
                <tbody>
                  {acc.rooms.map((r) => (
                    <tr key={r.roomId + r.label} className="border-t border-line">
                      <td className="py-1">{r.label}</td>
                      <td>{r.sourceM2.toFixed(2)}</td>
                      <td>{r.recreatedM2.toFixed(2)}</td>
                      <td className={r.errorPct > acc.tolerancePct ? "text-err" : ""}>
                        {r.errorPct.toFixed(2)} %
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
        <aside className="space-y-4 text-[13px]">
          <section className="border border-line bg-white p-4">
            <h2 className="label-tech text-[10.5px] text-steel">Scale</h2>
            {g.scale ? (
              <p className="mt-1">
                1 {plan?.drawingUnit ?? "unit"} ={" "}
                <b>{(g.scale.metresPerUnit * 1000).toFixed(4)} mm</b>
                <span className="block text-[12px] text-steel">
                  {g.scale.method === "units"
                    ? "from the drawing's units"
                    : g.scale.method === "dimension"
                      ? "from dimension strings"
                      : "entered by hand"}
                  : {g.scale.evidence}
                  {!g.scale.confirmed && " — check it before building"}
                </span>
              </p>
            ) : (
              plan && <p className="mt-1 text-warn">No scale found: enter it below.</p>
            )}
            {plan && g.canEdit && g.status !== "confirmed" && (
              <div className="mt-3 space-y-2">
                <label className="block text-[12px]">
                  Override: millimetres per drawing unit
                  <input
                    aria-label="Millimetres per drawing unit"
                    value={mmPerUnit}
                    onChange={(e) => setMmPerUnit(e.target.value)}
                    placeholder={g.scale ? (g.scale.metresPerUnit * 1000).toFixed(4) : "e.g. 20"}
                    className="mt-1 h-8 w-full border border-line px-2"
                  />
                </label>
                <Button
                  variant="dark"
                  className="w-full"
                  disabled={busy || (!g.scale && !mmPerUnit)}
                  onClick={() =>
                    void run(() =>
                      recreate({
                        projectId: pid,
                        ...(mmPerUnit ? { metresPerUnit: Number(mmPerUnit) / 1000 } : {}),
                      }),
                    )
                  }
                >
                  {g.recreation ? "Rebuild with this scale" : "Confirm scale and recreate"}
                </Button>
              </div>
            )}
          </section>
          {plan?.issues.length || g.recreation?.issues.length ? (
            <section className="border border-warn/50 bg-white p-4">
              <h2 className="label-tech text-[10.5px] text-warn">Issues</h2>
              <ul className="mt-1 list-disc pl-4 text-[12px]">
                {[...(plan?.issues ?? []), ...(g.recreation?.issues ?? [])].map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {g.recreation && (
            <section className="border border-line bg-white p-4">
              <h2 className="label-tech text-[10.5px] text-steel">
                Assumptions (not in the drawing)
              </h2>
              <ul className="mt-1 list-disc pl-4 text-[12px]">
                {g.recreation.assumptions.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
              <p className="mt-2 text-[12px] text-steel">
                Build job: {g.job?.status ?? "—"}
                {g.validationStatus ? ` · ${g.validationStatus.replace(/_/g, " ")}` : ""}. Correct
                anything in the studio's building form, then confirm here.
              </p>
            </section>
          )}
          {g.status === "building" && g.currentRevision && g.canEdit && (
            <section className="border border-line bg-white p-4">
              <h2 className="label-tech text-[10.5px] text-steel">Confirm</h2>
              <p className="mt-1 text-[12px]">
                Confirm that revision {g.currentRevision.number} is a correct recreation of the
                drawing. Until then it is shown as a draft.
              </p>
              <label className="mt-2 flex items-center gap-2 text-[12px]">
                <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />{" "}
                Keep as an example in my library
              </label>
              {keep && (
                <label className="mt-1 flex items-center gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    checked={heldOut}
                    onChange={(e) => setHeldOut(e.target.checked)}
                  />{" "}
                  Hold out for accuracy evaluation
                </label>
              )}
              <Button
                className="mt-3 w-full"
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    confirm({ projectId: pid, useAsExample: keep, heldOut: keep && heldOut }),
                  )
                }
              >
                Confirm recreation
              </Button>
            </section>
          )}
          {err && <p className="text-err">{err}</p>}
        </aside>
      </main>
    </div>
  );
}
