import { useEffect, useRef, useState } from "react";
import { Download, Minus, Plus, Scan } from "lucide-react";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Tabs } from "../../components/ui/Tabs";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import type { RevisionDetail } from "./types";
import { useDownloader, useSignedUrl } from "./useDownload";
import { PlanEditor } from "./PlanEditor";

type Sheet = "plan" | "elevations" | "section" | "schedule" | "edit";
const SHEET_KIND: Record<Exclude<Sheet, "schedule" | "edit">, string> = {
  plan: "plan_svg",
  elevations: "elevations_svg",
  section: "section_svg",
};

/**
 * Architecture mode (§5.5, §14.3): drawings and the room schedule of THIS revision. Every
 * sheet was derived by the BIM worker from the revision's IFC (cuts and projections of the IFC
 * element solids); every area was measured from the IfcSpace geometry. Nothing is redrawn here.
 */
export function ArchitectureView({
  revision,
  selectedRoom,
  onSelectRoom,
  editProjectId,
  openEdit = 0,
  editSelection = null,
}: {
  revision: RevisionDetail | null | undefined;
  selectedRoom: string | null;
  onSelectRoom: (id: string | null) => void;
  /** Set when the user may edit this (current) revision's plan (Phase 8). */
  editProjectId?: Id<"projects"> | undefined;
  /** Bumped by the studio's "Edit design" button: opens the editor sheet (Phase 10). */
  openEdit?: number;
  /** An element picked in the 3D view, preselected in the free-form editor. */
  editSelection?: string | null;
}) {
  const [sheet, setSheet] = useState<Sheet>(openEdit > 0 && editProjectId ? "edit" : "plan");
  useEffect(() => {
    if (openEdit > 0 && editProjectId) setSheet("edit");
  }, [openEdit, editProjectId]);
  const download = useDownloader();
  const [dlError, setDlError] = useState<string | null>(null);
  if (revision === undefined)
    return <p className="label-tech p-6 text-[10px] text-[var(--ws-muted)]">Loading…</p>;
  if (!revision?.building)
    return (
      <p className="p-6 text-[13px] text-[var(--ws-muted)]">
        No building model yet. Describe the building in the chat or fill in the building form under
        Parameters; IfcOpenShell builds the IFC and the drawings appear here.
      </p>
    );
  const b = revision.building;
  const dl = (kind: string) => {
    const a = revision.artifacts.find((x) => x.kind === kind);
    if (a)
      download(a._id as Id<"artifacts">).catch((e: unknown) => setDlError(errorText(e).message));
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ws-border)] px-3 py-1.5">
        <Tabs
          label="Architecture sheets"
          value={sheet}
          onChange={setSheet}
          items={[
            { id: "plan", label: "Floor plan" },
            { id: "elevations", label: "Elevations" },
            { id: "section", label: "Section A–A" },
            { id: "schedule", label: `Room schedule (${b.spaces.length})` },
            ...(editProjectId ? [{ id: "edit" as const, label: "Edit design" }] : []),
          ]}
        />
        <span className="data ml-auto text-[10.5px] text-[var(--ws-muted)]">
          Revision {revision.number} · derived from building.ifc · {revision.engineVersion}
        </span>
        <button
          onClick={() => dl("ifc")}
          className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
        >
          <Download size={11} aria-hidden /> IFC
        </button>
        {sheet !== "schedule" && sheet !== "edit" && (
          <button
            onClick={() => dl(SHEET_KIND[sheet])}
            className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
          >
            <Download size={11} aria-hidden /> SVG
          </button>
        )}
      </div>
      {dlError && <p className="px-3 py-1 text-[12px] text-err">{dlError}</p>}
      <div className="min-h-0 flex-1">
        {sheet === "edit" && editProjectId ? (
          <PlanEditor
            revision={revision}
            projectId={editProjectId}
            initialSelection={editSelection}
          />
        ) : sheet === "schedule" || sheet === "edit" ? (
          <RoomSchedule
            revision={revision}
            selectedRoom={selectedRoom}
            onSelectRoom={onSelectRoom}
          />
        ) : (
          <SheetImage
            key={`${revision._id}:${sheet}`}
            artifactId={
              revision.artifacts.find((a) => a.kind === SHEET_KIND[sheet])?._id as
                Id<"artifacts"> | undefined
            }
            label={`${sheet} of revision ${revision.number}`}
          />
        )}
      </div>
    </div>
  );
}

function SheetImage({
  artifactId,
  label,
}: {
  artifactId: Id<"artifacts"> | undefined;
  label: string;
}) {
  const { url, error } = useSignedUrl(artifactId);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [artifactId]);
  if (!artifactId)
    return (
      <p className="p-6 text-[13px] text-[var(--ws-muted)]">This revision has no such sheet.</p>
    );
  if (error) return <p className="p-6 text-[13px] text-err">{error}</p>;
  return (
    <div
      className="relative h-full cursor-grab overflow-hidden bg-[#e9edf2] active:cursor-grabbing"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
      }}
      onPointerUp={() => (drag.current = null)}
      onWheel={(e) =>
        setZoom((z) => Math.min(8, Math.max(0.25, z * (e.deltaY < 0 ? 1.1 : 1 / 1.1))))
      }
    >
      {url ? (
        <img
          src={url}
          alt={`Drawing: ${label}`}
          draggable={false}
          className="absolute inset-0 m-auto max-h-full max-w-full select-none shadow-[0_0_0_1px_#d9e3ed]"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        />
      ) : (
        <p className="label-tech p-6 text-[10px] text-[var(--ws-muted)]">Loading sheet…</p>
      )}
      <div className="absolute right-3 bottom-3 flex gap-1" role="toolbar" aria-label="Sheet zoom">
        {[
          {
            label: "Zoom out",
            icon: <Minus size={13} />,
            on: () => setZoom((z) => Math.max(0.25, z / 1.25)),
          },
          {
            label: "Zoom in",
            icon: <Plus size={13} />,
            on: () => setZoom((z) => Math.min(8, z * 1.25)),
          },
          {
            label: "Fit sheet",
            icon: <Scan size={13} />,
            on: () => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            },
          },
        ].map((b) => (
          <button
            key={b.label}
            aria-label={b.label}
            title={b.label}
            onClick={b.on}
            className="border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 text-[var(--ws-text)] hover:border-[var(--ws-accent)]"
          >
            {b.icon}
          </button>
        ))}
      </div>
    </div>
  );
}

function RoomSchedule({
  revision,
  selectedRoom,
  onSelectRoom,
}: {
  revision: RevisionDetail;
  selectedRoom: string | null;
  onSelectRoom: (id: string | null) => void;
}) {
  const b = revision.building!;
  const total = b.spaces.reduce((a, s) => a + s.netAreaM2, 0);
  return (
    <div className="h-full overflow-auto p-4">
      <table className="w-full text-[12.5px]">
        <caption className="label-tech pb-2 text-left text-[10px] text-[var(--ws-muted)]">
          Net floor areas measured from the IfcSpace geometry of revision {revision.number};
          expected values from the specification (rooms to wall centrelines, walls centred).
        </caption>
        <thead>
          <tr className="label-tech border-b border-[var(--ws-border)] text-left text-[9.5px] text-[var(--ws-muted)]">
            <th className="py-1.5 pr-3 font-normal">Room</th>
            <th className="pr-3 font-normal">Type</th>
            <th className="pr-3 font-normal">Storey</th>
            <th className="pr-3 text-right font-normal">Net area (IFC)</th>
            <th className="pr-3 text-right font-normal">Expected</th>
            <th className="text-right font-normal">Δ</th>
          </tr>
        </thead>
        <tbody>
          {b.spaces.map((s) => {
            const raw = s.netAreaM2 - s.expectedNetAreaM2;
            const delta = Math.abs(raw) < 0.0005 ? 0 : raw; // no "-0.000" from float noise
            const on = selectedRoom === s.specId;
            return (
              <tr
                key={s.specId}
                onClick={() => onSelectRoom(on ? null : s.specId)}
                aria-selected={on}
                className={cn(
                  "cursor-pointer border-b border-[var(--ws-border)] hover:bg-[var(--ws-raised)]",
                  on && "bg-[var(--ws-raised)] outline outline-1 outline-[var(--ws-accent)]",
                )}
              >
                <td className="py-1.5 pr-3 font-semibold">{s.name}</td>
                <td className="pr-3 text-[var(--ws-muted)]">{s.type}</td>
                <td className="pr-3 text-[var(--ws-muted)]">{s.storey}</td>
                <td className="data pr-3 text-right">{s.netAreaM2.toFixed(2)} m²</td>
                <td className="data pr-3 text-right text-[var(--ws-muted)]">
                  {s.expectedNetAreaM2.toFixed(2)} m²
                </td>
                <td
                  className={cn(
                    "data text-right",
                    Math.abs(delta) > 0.001 ? "text-err" : "text-ok",
                  )}
                >
                  {delta >= 0 ? "+" : ""}
                  {delta.toFixed(3)}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td className="py-2" colSpan={3}>
              Total net floor area
            </td>
            <td className="data pr-3 text-right">{total.toFixed(2)} m²</td>
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
