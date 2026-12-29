import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { DoorOpen, MousePointer2, Square, SquareDashed, Trash2 } from "lucide-react";
import {
  addOpening,
  addRoom,
  deleteOpening,
  deleteRoom,
  moveRoom,
  buildingToForm,
  parseBuildingSpecification,
  parseFormBuilding,
  type FormBuildingSpecification,
  resizeRoom,
  ROOM_TYPES,
  setOpening,
  setRoom,
  setStoreyHeight,
  sideLength,
  sideSegment,
  SIDES,
  toMetres,
  validateBuildingEdit,
  type BuildingSpecification,
  type OpeningSpec,
  type RoomSpec,
  type Side,
} from "@formgrid/design-schema";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import { ApplyBar } from "./ApplyBar";
import { FormBuildingEditor } from "./FormBuildingEditor";
import { useEditHistory } from "./useEditHistory";
import type { RevisionDetail } from "./types";

/**
 * Floor-plan editor (Phase 8). Drawn from the building specification of the current revision,
 * not from the IFC-derived sheets: rooms are the specification's rectangles, doors and windows
 * its openings. Edits are a preview until applied; the backend validates the plan exactly like
 * the building form and IfcOpenShell rebuilds the IFC, sheets and room schedule from it.
 */

type Tool = "select" | "room" | "door" | "window";
type Sel = { kind: "room" | "opening"; id: string } | null;
type Drag =
  | { kind: "move"; id: string; dx: number; dy: number }
  | { kind: "edge"; id: string; edge: Side }
  | { kind: "opening"; id: string; grab: number }
  | { kind: "new-room"; x0: number; y0: number; x1: number; y1: number };

const GRIDS = [
  { label: "No snap", mm: 0 },
  { label: "10 mm", mm: 10 },
  { label: "50 mm", mm: 50 },
  { label: "100 mm", mm: 100 },
];

export function PlanEditor({
  revision,
  projectId,
  initialSelection,
}: {
  revision: RevisionDetail;
  projectId: Id<"projects">;
  /** An element picked in the 3D view (free-form buildings). */
  initialSelection?: string | null;
}) {
  const base = useMemo(() => {
    const r = revision.specification
      ? parseBuildingSpecification(revision.specification.spec)
      : null;
    return r?.ok ? r.spec : null;
  }, [revision.specification]);
  const form = useMemo(() => {
    const r = revision.specification ? parseFormBuilding(revision.specification.spec) : null;
    return r?.ok ? r.spec : null;
  }, [revision.specification]);
  // "Make free-form": the room layout converted to an equivalent free-form building, edited
  // as a pending change until it is applied (the room-based revision stays in the history).
  const [converted, setConverted] = useState<FormBuildingSpecification | null>(null);
  if (form)
    return (
      <FormBuildingEditor
        key={revision._id}
        base={form}
        revisionId={revision._id}
        projectId={projectId}
        initialSelection={initialSelection ?? null}
      />
    );
  if (base && converted)
    return (
      <div className="flex h-full flex-col">
        <p className="border-b border-[var(--ws-border)] bg-[var(--ws-panel)] px-3 py-1.5 text-[11.5px]">
          Free-form copy of this building (same walls, rooms, openings, slab and roof). Change
          anything, then Apply to build it as a new revision.{" "}
          <button
            onClick={() => setConverted(null)}
            className="text-[var(--ws-accent)] hover:underline"
          >
            Back to the room plan
          </button>
        </p>
        <div className="min-h-0 flex-1">
          <FormBuildingEditor
            key={`${revision._id}:converted`}
            base={converted}
            revisionId={revision._id}
            projectId={projectId}
            fromVersion1
            onCancel={() => setConverted(null)}
          />
        </div>
      </div>
    );
  if (!base)
    return (
      <p className="p-6 text-[13px] text-[var(--ws-muted)]">
        This revision's building specification could not be read, so its plan cannot be edited.
      </p>
    );
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-[var(--ws-border)] bg-[var(--ws-panel)] px-3 py-1.5 text-[11.5px]">
        <span className="text-[var(--ws-muted)]">
          Room plan: rectangular rooms. For curved walls, domes and any other form:
        </span>
        <button
          data-testid="make-free-form"
          onClick={() => setConverted(buildingToForm(base))}
          className="label-tech border border-[var(--ws-accent)] px-2 py-0.5 text-[9.5px] text-[var(--ws-accent)]"
        >
          Make free-form
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <Editor key={revision._id} base={base} revisionId={revision._id} projectId={projectId} />
      </div>
    </div>
  );
}

function Editor({
  base,
  revisionId,
  projectId,
}: {
  base: BuildingSpecification;
  revisionId: Id<"designRevisions">;
  projectId: Id<"projects">;
}) {
  const hist = useEditHistory<BuildingSpecification>(base, revisionId);
  const spec = hist.value;
  const check = useMemo(() => validateBuildingEdit(spec), [spec]);
  const [storeyId, setStoreyId] = useState(base.building.storeys[0]!.id);
  const storey = spec.building.storeys.find((s) => s.id === storeyId) ?? spec.building.storeys[0]!;
  const [tool, setTool] = useState<Tool>("select");
  const [sel, setSel] = useState<Sel>(null);
  const [gridMm, setGridMm] = useState(50);
  const unitM = toMetres(1, spec.units);
  const grid = gridMm / 1000 / unitM;
  const wall = spec.building.walls.exteriorThickness;
  const u = spec.units;
  const fmt = (v: number) => `${+v.toFixed(u === "m" ? 3 : 1)}`;

  // Pending edits: the first event of a drag adds a step, the rest of the drag replaces it.
  const dragging = useRef(false);
  const edit = useCallback(
    (next: BuildingSpecification, label: string, inDrag = false, final = true) => {
      if (inDrag && dragging.current) hist.replace(next, label);
      else hist.push(next, label);
      dragging.current = inDrag && !final;
    },
    [hist],
  );
  const safe = <T,>(f: () => T): T | null => {
    try {
      return f();
    } catch {
      return null;
    }
  };

  // View box from the building's extent (all storeys, so switching storey keeps the frame).
  const extent = useMemo(() => {
    const rooms = base.building.storeys.flatMap((s) => s.rooms);
    const xs = rooms.flatMap((r) => [r.x, r.x + r.width]);
    const ys = rooms.flatMap((r) => [r.y, r.y + r.depth]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const m = Math.max(x1 - x0, y1 - y0) * 0.25;
    return { x: x0 - m, y: -(y1 + m), w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
  }, [base]);
  const svg = useRef<SVGSVGElement>(null);
  const toPlan = (e: React.PointerEvent | PointerEvent): [number, number] => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(el.getScreenCTM()!.inverse());
    return [p.x, -p.y];
  };
  const snapv = (v: number) => (grid > 0 ? Math.round(v / grid) * grid : v);

  const [drag, setDrag] = useState<Drag | null>(null);
  const room = (id: string) => storey.rooms.find((r) => r.id === id);
  const opening = (id: string) => storey.openings.find((o) => o.id === id);

  const onDown = (e: React.PointerEvent, target: Drag | null, select: Sel) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setSel(select);
    setDrag(target);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const [x, y] = toPlan(e);
    if (drag.kind === "new-room") return setDrag({ ...drag, x1: x, y1: y });
    if (drag.kind === "move") {
      const r = room(drag.id);
      if (!r) return;
      const next = safe(() =>
        moveRoom(spec, storey.id, r.id, { x: x - drag.dx, y: y - drag.dy }, grid),
      );
      if (next) edit(next, `Moved ${r.name}`, true, false);
    } else if (drag.kind === "edge") {
      const r = room(drag.id);
      if (!r) return;
      const pos = drag.edge === "west" || drag.edge === "east" ? x : y;
      const next = safe(() => resizeRoom(spec, storey.id, r.id, drag.edge, pos, grid));
      if (next) edit(next, `Resized ${r.name} (${drag.edge} wall)`, true, false);
    } else {
      const o = opening(drag.id);
      const r = o && room(o.room);
      if (!o || !r) return;
      const side = nearestSide(r, x, y);
      const [[sx, sy]] = sideSegment(r, side);
      const along = side === "south" || side === "north" ? x - sx : y - sy;
      const offset = Math.min(Math.max(0, along - drag.grab), sideLength(r, side) - o.width);
      const next = safe(() => setOpening(spec, storey.id, o.id, { side, offset }, grid));
      if (next) edit(next, `Moved ${o.kind} ${o.id}`, true, false);
    }
  };
  const onUp = () => {
    if (drag?.kind === "new-room") {
      const x0 = snapv(Math.min(drag.x0, drag.x1));
      const y0 = snapv(Math.min(drag.y0, drag.y1));
      const w = snapv(Math.abs(drag.x1 - drag.x0));
      const d = snapv(Math.abs(drag.y1 - drag.y0));
      if (w > 0 && d > 0) {
        const n = storey.rooms.length + 1;
        const r = safe(() =>
          addRoom(
            spec,
            storey.id,
            { name: `Room ${n}`, type: "other", x: x0, y: y0, width: w, depth: d },
            grid,
          ),
        );
        if (r) {
          edit(r.spec, `Added Room ${n}`);
          setSel({ kind: "room", id: r.id });
          setTool("select");
        }
      }
    } else if (drag) {
      dragging.current = false;
    }
    setDrag(null);
  };

  const placeOpening = (e: React.PointerEvent, r: RoomSpec) => {
    if (tool !== "door" && tool !== "window") return false;
    e.stopPropagation();
    const [x, y] = toPlan(e);
    const side = nearestSide(r, x, y);
    const mm = (v: number) => v / 1000 / unitM;
    const width = tool === "door" ? mm(900) : mm(1200);
    const [[sx, sy]] = sideSegment(r, side);
    const along = (side === "south" || side === "north" ? x - sx : y - sy) - width / 2;
    const offset = Math.min(Math.max(0, along), Math.max(0, sideLength(r, side) - width));
    const res = safe(() =>
      addOpening(
        spec,
        storey.id,
        {
          kind: tool,
          room: r.id,
          side,
          offset,
          width,
          height: tool === "door" ? mm(2100) : mm(1200),
          ...(tool === "window" ? { sill: mm(900) } : {}),
        },
        grid,
      ),
    );
    if (res) {
      edit(res.spec, `Added ${tool} on ${r.name} (${side})`);
      setSel({ kind: "opening", id: res.id });
    }
    return true;
  };

  const remove = useCallback(() => {
    if (!sel) return;
    const next =
      sel.kind === "room"
        ? safe(() => deleteRoom(spec, storey.id, sel.id))
        : safe(() => deleteOpening(spec, storey.id, sel.id));
    if (next) {
      hist.push(next, `Deleted ${sel.kind} ${sel.id}`);
      setSel(null);
    }
  }, [sel, spec, storey.id, hist]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA"))
        return;
      if (e.key === "Delete" || e.key === "Backspace") remove();
      if (e.key === "Escape") {
        setSel(null);
        setTool("select");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [remove]);

  const modify = useMutation(api.specifications.modifyBuilding);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      await modify({
        projectId,
        baseRevisionId: revisionId,
        spec,
        summary: hist.labels.join("; "),
      });
      hist.discard();
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  const bad = (id: string) => (check.byElement[id]?.length ?? 0) > 0;
  const hit = extent.w / 90;
  const selRoom = sel?.kind === "room" ? room(sel.id) : undefined;
  const selOpening = sel?.kind === "opening" ? opening(sel.id) : undefined;

  return (
    <div className="flex h-full min-h-0" data-testid="plan-editor">
      <div className="relative min-w-0 flex-1 bg-[#f3f6f9]">
        <div
          className="absolute top-2 left-2 z-10 flex flex-wrap items-center gap-1"
          role="toolbar"
          aria-label="Plan tools"
        >
          {(
            [
              ["select", "Select / move / resize", <MousePointer2 key="s" size={13} />],
              ["room", "Draw a room (drag)", <SquareDashed key="r" size={13} />],
              ["door", "Add a door (click a wall)", <DoorOpen key="d" size={13} />],
              ["window", "Add a window (click a wall)", <Square key="w" size={13} />],
            ] as const
          ).map(([t, label, icon]) => (
            <button
              key={t}
              title={label}
              aria-label={label}
              aria-pressed={tool === t}
              data-testid={`plan-tool-${t}`}
              onClick={() => setTool(t)}
              className={cn(
                "border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 text-[var(--ws-text)] hover:border-[var(--ws-accent)]",
                tool === t && "border-[var(--ws-accent)] text-[var(--ws-accent)]",
              )}
            >
              {icon}
            </button>
          ))}
          <button
            title="Delete the selection (Del)"
            aria-label="Delete selection"
            disabled={!sel}
            onClick={remove}
            className="border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 text-[var(--ws-text)] hover:border-err disabled:opacity-30"
          >
            <Trash2 size={13} />
          </button>
          <select
            aria-label="Snap grid"
            value={gridMm}
            onChange={(e) => setGridMm(Number(e.target.value))}
            className="label-tech border border-[var(--ws-border)] bg-[var(--ws-panel)] px-1 py-1 text-[9.5px] text-[var(--ws-text)]"
          >
            {GRIDS.map((g) => (
              <option key={g.mm} value={g.mm}>
                Snap {g.label}
              </option>
            ))}
          </select>
          {spec.building.storeys.length > 1 && (
            <select
              aria-label="Storey to edit"
              value={storey.id}
              onChange={(e) => {
                setStoreyId(e.target.value);
                setSel(null);
              }}
              className="label-tech border border-[var(--ws-border)] bg-[var(--ws-panel)] px-1 py-1 text-[9.5px] text-[var(--ws-text)]"
            >
              {spec.building.storeys.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <svg
          ref={svg}
          data-testid="plan-svg"
          viewBox={`${extent.x} ${extent.y} ${extent.w} ${extent.h}`}
          className={cn("h-full w-full select-none", tool !== "select" && "cursor-crosshair")}
          onPointerDown={(e) => {
            if (tool === "room") {
              const [x, y] = toPlan(e);
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
              setDrag({ kind: "new-room", x0: x, y0: y, x1: x, y1: y });
            } else setSel(null);
          }}
          onPointerMove={onMove}
          onPointerUp={onUp}
          role="application"
          aria-label={`Editable floor plan of ${storey.name}`}
        >
          {/* other storeys, faint, for alignment */}
          {spec.building.storeys
            .filter((s) => s.id !== storey.id)
            .flatMap((s) => s.rooms)
            .map((r) => (
              <rect
                key={`ghost-${r.id}`}
                x={r.x}
                y={-(r.y + r.depth)}
                width={r.width}
                height={r.depth}
                fill="none"
                stroke="#b9c4cf"
                strokeDasharray={`${hit / 2} ${hit / 2}`}
                strokeWidth={hit / 8}
                pointerEvents="none"
              />
            ))}
          {storey.rooms.map((r) => {
            const on = sel?.kind === "room" && sel.id === r.id;
            const area = r.width * r.depth * unitM * unitM;
            return (
              <g key={r.id} data-room={r.id}>
                <rect
                  x={r.x}
                  y={-(r.y + r.depth)}
                  width={r.width}
                  height={r.depth}
                  fill={bad(r.id) ? "#fde2e2" : on ? "#dbe8fb" : "#ffffff"}
                  stroke={bad(r.id) ? "#e5484d" : "#1c1f24"}
                  strokeWidth={wall}
                  className={tool === "select" ? "cursor-move" : undefined}
                  onPointerDown={(e) => {
                    if (placeOpening(e, r)) return;
                    if (tool !== "select") return;
                    const [x, y] = toPlan(e);
                    onDown(
                      e,
                      { kind: "move", id: r.id, dx: x - r.x, dy: y - r.y },
                      { kind: "room", id: r.id },
                    );
                  }}
                />
                <text
                  x={r.x + r.width / 2}
                  y={-(r.y + r.depth / 2)}
                  textAnchor="middle"
                  fontSize={hit * 1.4}
                  fill="#1c1f24"
                  pointerEvents="none"
                >
                  {r.name}
                </text>
                <text
                  x={r.x + r.width / 2}
                  y={-(r.y + r.depth / 2) + hit * 1.8}
                  textAnchor="middle"
                  fontSize={hit * 1.1}
                  fill="#5b6672"
                  pointerEvents="none"
                >
                  {fmt(r.width)} × {fmt(r.depth)} {u} · {area.toFixed(2)} m²
                </text>
                {tool === "select" &&
                  SIDES.map((side) => {
                    const [[ax, ay], [bx, by]] = sideSegment(r, side);
                    const vertical = side === "west" || side === "east";
                    return (
                      <line
                        key={side}
                        data-edge={`${r.id}-${side}`}
                        x1={ax}
                        y1={-ay}
                        x2={bx}
                        y2={-by}
                        stroke={on ? "#2563eb" : "transparent"}
                        strokeOpacity={on ? 0.5 : 0}
                        strokeWidth={hit}
                        className={vertical ? "cursor-ew-resize" : "cursor-ns-resize"}
                        onPointerDown={(e) =>
                          onDown(
                            e,
                            { kind: "edge", id: r.id, edge: side },
                            { kind: "room", id: r.id },
                          )
                        }
                      />
                    );
                  })}
              </g>
            );
          })}
          {storey.openings.map((o) => {
            const r = room(o.room);
            if (!r) return null;
            const [[ax, ay], [bx, by]] = sideSegment(r, o.side);
            const len = Math.hypot(bx - ax, by - ay) || 1;
            const ux = (bx - ax) / len;
            const uy = (by - ay) / len;
            const p0 = [ax + ux * o.offset, ay + uy * o.offset];
            const p1 = [ax + ux * (o.offset + o.width), ay + uy * (o.offset + o.width)];
            const on = sel?.kind === "opening" && sel.id === o.id;
            return (
              <line
                key={o.id}
                data-opening={o.id}
                x1={p0[0]}
                y1={-p0[1]!}
                x2={p1[0]}
                y2={-p1[1]!}
                stroke={bad(o.id) ? "#e5484d" : o.kind === "door" ? "#c2410c" : "#0891b2"}
                strokeWidth={wall * (on ? 1.6 : 1.2)}
                strokeLinecap="butt"
                className={tool === "select" ? "cursor-grab" : undefined}
                onPointerDown={(e) => {
                  if (tool !== "select") return;
                  const [x, y] = toPlan(e);
                  const along = o.side === "south" || o.side === "north" ? x - ax : y - ay;
                  onDown(
                    e,
                    { kind: "opening", id: o.id, grab: along - o.offset },
                    { kind: "opening", id: o.id },
                  );
                }}
              >
                <title>
                  {o.kind} {o.id}: {fmt(o.width)} × {fmt(o.height)} {u}
                </title>
              </line>
            );
          })}
          {spec.building.stairs
            .filter((s) => s.from === storey.id)
            .map((s) => (
              <rect
                key={s.id}
                x={s.x}
                y={
                  -(s.y + (s.direction === "north" || s.direction === "south" ? s.length : s.width))
                }
                width={s.direction === "north" || s.direction === "south" ? s.width : s.length}
                height={s.direction === "north" || s.direction === "south" ? s.length : s.width}
                fill="#e7ecf2"
                stroke="#5b6672"
                strokeWidth={hit / 6}
                pointerEvents="none"
              >
                <title>Stair {s.id} (edit stairs in the building form)</title>
              </rect>
            ))}
          {drag?.kind === "new-room" && (
            <rect
              x={Math.min(drag.x0, drag.x1)}
              y={-Math.max(drag.y0, drag.y1)}
              width={Math.abs(drag.x1 - drag.x0)}
              height={Math.abs(drag.y1 - drag.y0)}
              fill="#2563eb22"
              stroke="#2563eb"
              strokeWidth={hit / 5}
              strokeDasharray={`${hit} ${hit / 2}`}
              pointerEvents="none"
            />
          )}
        </svg>
        <p className="label-tech pointer-events-none absolute bottom-2 left-2 text-[9px] text-[#5b6672]">
          {hist.count > 0 ? "Preview — not built · " : ""}north up · {storey.name} · units {u}
        </p>
        <ApplyBar
          className="absolute right-2 bottom-2 z-10 max-w-md"
          count={hist.count}
          labels={hist.labels}
          problems={check.issues.map((i) => i.message)}
          busy={busy}
          error={error}
          canUndo={hist.canUndo}
          canRedo={hist.canRedo}
          onUndo={hist.undo}
          onRedo={hist.redo}
          onApply={() => void apply()}
          onDiscard={() => {
            hist.discard();
            setError(null);
          }}
        />
      </div>
      <aside
        className="w-64 shrink-0 overflow-auto border-l border-[var(--ws-border)] bg-[var(--ws-panel)] p-3 text-[12px]"
        aria-label="Plan inspector"
        data-testid="plan-inspector"
      >
        {selRoom ? (
          <RoomInspector
            r={selRoom}
            unit={u}
            unitM={unitM}
            issues={check.byElement[selRoom.id] ?? []}
            onChange={(patch, label) => {
              const next = safe(() => setRoom(spec, storey.id, selRoom.id, patch, 0));
              if (next) edit(next, label);
            }}
          />
        ) : selOpening ? (
          <OpeningInspector
            o={selOpening}
            rooms={storey.rooms}
            unit={u}
            issues={check.byElement[selOpening.id] ?? []}
            onChange={(patch, label) => {
              const next = safe(() => setOpening(spec, storey.id, selOpening.id, patch, 0));
              if (next) edit(next, label);
            }}
          />
        ) : (
          <div className="space-y-2">
            <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">{storey.name}</p>
            <NumberField
              label={`Storey height (${u})`}
              testId="plan-storey-height"
              value={storey.height}
              onCommit={(v) => {
                const next = safe(() => setStoreyHeight(spec, storey.id, v, 0));
                if (next) edit(next, `${storey.name} height ${fmt(v)} ${u}`);
              }}
            />
            <p className="text-[11px] text-[var(--ws-muted)]">
              Drag a room to move it, drag its walls to resize. Draw new rooms with the dashed-box
              tool; add doors and windows by clicking a wall. Del deletes the selection, Ctrl+Z
              undoes.
            </p>
            {(check.byElement[storey.id] ?? check.byElement.building ?? []).map((m) => (
              <p key={m} className="text-[11px] text-err">
                {m}
              </p>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}

function nearestSide(r: RoomSpec, x: number, y: number): Side {
  const d: Record<Side, number> = {
    south: Math.abs(y - r.y),
    north: Math.abs(y - (r.y + r.depth)),
    west: Math.abs(x - r.x),
    east: Math.abs(x - (r.x + r.width)),
  };
  return (Object.keys(d) as Side[]).reduce((a, b) => (d[b] < d[a] ? b : a));
}

function RoomInspector({
  r,
  unit,
  unitM,
  issues,
  onChange,
}: {
  r: RoomSpec;
  unit: string;
  unitM: number;
  issues: string[];
  onChange: (patch: Parameters<typeof setRoom>[3], label: string) => void;
}) {
  return (
    <div className="space-y-2" data-testid="room-inspector">
      <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">Room {r.id}</p>
      <TextField
        label="Name"
        value={r.name}
        onCommit={(v) => onChange({ name: v }, `Renamed ${r.id} to ${v}`)}
      />
      <label className="block">
        <span className="label-tech text-[9px] text-[var(--ws-muted)]">Type</span>
        <select
          value={r.type}
          onChange={(e) =>
            onChange(
              { type: e.target.value as RoomSpec["type"] },
              `${r.name} type ${e.target.value}`,
            )
          }
          className="mt-0.5 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-0.5"
        >
          {ROOM_TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      {(["x", "y", "width", "depth"] as const).map((k) => (
        <NumberField
          key={k}
          label={`${k === "x" ? "X (west edge)" : k === "y" ? "Y (south edge)" : k[0]!.toUpperCase() + k.slice(1)} (${unit})`}
          testId={`room-${k}`}
          value={r[k]}
          allowNegative={k === "x" || k === "y"}
          onCommit={(v) => onChange({ [k]: v }, `${r.name} ${k} ${v} ${unit}`)}
        />
      ))}
      <p className="data text-[11px] text-[var(--ws-muted)]">
        Area to wall centrelines: {(r.width * r.depth * unitM * unitM).toFixed(2)} m²
      </p>
      {issues.map((m) => (
        <p key={m} className="text-[11px] text-err">
          {m}
        </p>
      ))}
    </div>
  );
}

function OpeningInspector({
  o,
  rooms,
  unit,
  issues,
  onChange,
}: {
  o: OpeningSpec;
  rooms: RoomSpec[];
  unit: string;
  issues: string[];
  onChange: (patch: Parameters<typeof setOpening>[3], label: string) => void;
}) {
  return (
    <div className="space-y-2" data-testid="opening-inspector">
      <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">
        {o.kind} {o.id}
      </p>
      <label className="block">
        <span className="label-tech text-[9px] text-[var(--ws-muted)]">Room</span>
        <select
          value={o.room}
          onChange={(e) => onChange({ room: e.target.value }, `${o.id} to room ${e.target.value}`)}
          className="mt-0.5 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-0.5"
        >
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="label-tech text-[9px] text-[var(--ws-muted)]">Wall</span>
        <select
          value={o.side}
          onChange={(e) =>
            onChange({ side: e.target.value as Side }, `${o.id} on ${e.target.value} wall`)
          }
          className="mt-0.5 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-0.5"
        >
          {SIDES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      {(["offset", "width", "height"] as const).map((k) => (
        <NumberField
          key={k}
          label={`${k[0]!.toUpperCase() + k.slice(1)} (${unit})`}
          testId={`opening-${k}`}
          value={o[k]}
          allowZero={k === "offset"}
          onCommit={(v) => onChange({ [k]: v }, `${o.id} ${k} ${v} ${unit}`)}
        />
      ))}
      {o.kind === "window" && (
        <NumberField
          label={`Sill (${unit})`}
          testId="opening-sill"
          value={o.sill ?? 0}
          allowZero
          onCommit={(v) => onChange({ sill: v }, `${o.id} sill ${v} ${unit}`)}
        />
      )}
      {issues.map((m) => (
        <p key={m} className="text-[11px] text-err">
          {m}
        </p>
      ))}
    </div>
  );
}

function NumberField({
  label,
  testId,
  value,
  allowNegative,
  allowZero,
  onCommit,
}: {
  label: string;
  testId: string;
  value: number;
  allowNegative?: boolean;
  allowZero?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = String(+value.toFixed(3));
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const v = Number(text.trim());
    const ok =
      text.trim() !== "" &&
      Number.isFinite(v) &&
      (allowNegative || v > 0 || (allowZero && v === 0));
    setBad(!ok);
    if (ok && v !== +shown) onCommit(v);
  };
  return (
    <label className="block">
      <span className="label-tech text-[9px] text-[var(--ws-muted)]">{label}</span>
      <input
        data-testid={testId}
        inputMode="decimal"
        value={text}
        aria-invalid={bad}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className={cn(
          "data mt-0.5 w-full border bg-[var(--ws-raised)] px-1 py-0.5 text-right",
          bad ? "border-err" : "border-[var(--ws-border)]",
        )}
      />
    </label>
  );
}

function TextField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const v = text.trim();
    if (v && v !== value) onCommit(v);
    else setText(value);
  };
  return (
    <label className="block">
      <span className="label-tech text-[9px] text-[var(--ws-muted)]">{label}</span>
      <input
        value={text}
        maxLength={80}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className="mt-0.5 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-0.5"
      />
    </label>
  );
}
