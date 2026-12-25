import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { Plus, Trash2 } from "lucide-react";
import {
  expectedBuildingAreas,
  parseBuildingSpecification,
  ROOM_TYPES,
  SIDES,
  type BuildingSpecification,
} from "@formgrid/design-schema";
import singleRoom from "../../../../../packages/design-schema/fixtures/buildings/single-room.json";
import studio from "../../../../../packages/design-schema/fixtures/buildings/single-storey-openings.json";
import house from "../../../../../packages/design-schema/fixtures/buildings/three-bedroom-house.json";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";

const TEMPLATES: { id: string; label: string; spec: unknown }[] = [
  { id: "room", label: "Reference: single room", spec: singleRoom },
  { id: "studio", label: "Reference: studio with openings", spec: studio },
  { id: "house", label: "Three-bedroom house, double garage", spec: house },
];

type Draft = BuildingSpecification;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function Num({
  label,
  value,
  onChange,
  width = "w-20",
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  width?: string;
}) {
  return (
    <input
      aria-label={label}
      title={label}
      inputMode="decimal"
      value={value ?? ""}
      onChange={(e) => {
        const t = e.target.value.trim();
        onChange(t === "" ? undefined : Number(t));
      }}
      className={cn(
        "data border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1.5 py-1 text-right text-[11.5px]",
        width,
      )}
    />
  );
}

/**
 * Building form (Phase 3, §5.5): rooms, walls, doors, windows, slab, roof and materials of a
 * single-storey building, validated live with the same schema the backend enforces. Submitting
 * queues an IfcOpenShell build; the IFC is regenerated from this specification.
 */
export function BuildingForm({
  projectId,
  spec,
  currentRevisionNumber,
}: {
  projectId: Id<"projects">;
  spec: unknown;
  currentRevisionNumber: number | undefined;
}) {
  const submit = useMutation(api.specifications.submitBuilding);
  const initial = useMemo(() => {
    const p = parseBuildingSpecification(spec);
    return p.ok ? p.spec : null;
  }, [spec]);
  const [draft, setDraft] = useState<Draft | null>(initial ? clone(initial) : null);
  useEffect(() => setDraft(initial ? clone(initial) : null), [initial]);
  const [json, setJson] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [si, setSi] = useState(0);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const check = useMemo(() => (draft ? parseBuildingSpecification(draft) : null), [draft]);
  const areas = useMemo(() => (check?.ok ? expectedBuildingAreas(check.spec) : null), [check]);

  if (!draft) {
    return (
      <div className="space-y-3 p-4 text-[13px]">
        <p className="text-[var(--ws-muted)]">
          No building specification yet. Describe the building in the chat, or start from a template
          and edit it here. Templates are reference inputs, not finished designs.
        </p>
        {TEMPLATES.map((t) => (
          <Button
            key={t.id}
            variant="ws"
            size="sm"
            className="w-full justify-start"
            onClick={() => setDraft(clone(t.spec) as Draft)}
          >
            {t.label}
          </Button>
        ))}
      </div>
    );
  }
  const u = draft.units;
  const sIdx = Math.min(si, draft.building.storeys.length - 1);
  const st = draft.building.storeys[sIdx]!;
  const edit = (f: (d: Draft) => void) =>
    setDraft((d) => {
      const n = clone(d!);
      f(n);
      return n;
    });
  const changed =
    !initial || JSON.stringify(initial) !== JSON.stringify(check?.ok ? check.spec : draft);

  const send = async () => {
    if (!check?.ok) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await submit({ projectId, spec: check.spec });
      setResult({
        ok: true,
        text: r.deduplicated
          ? "This exact build is already queued."
          : `Queued: IfcOpenShell builds revision ${(currentRevisionNumber ?? 0) + 1} from this specification.`,
      });
    } catch (e) {
      const { code, message } = errorText(e);
      setResult({ ok: false, text: `${code}: ${message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 p-3 text-[12.5px]">
      <section>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Building · lengths in {u}</p>
        <input
          aria-label="Project name"
          value={draft.name}
          onChange={(e) => edit((d) => (d.name = e.target.value))}
          className="mt-1 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-2 py-1"
        />
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
          {(
            [
              [
                "Exterior wall",
                draft.building.walls.exteriorThickness,
                (d: Draft, v: number) => (d.building.walls.exteriorThickness = v),
              ],
              [
                "Interior wall",
                draft.building.walls.interiorThickness,
                (d: Draft, v: number) => (d.building.walls.interiorThickness = v),
              ],
              [
                "Storey height",
                st.height,
                (d: Draft, v: number) => (d.building.storeys[sIdx]!.height = v),
              ],
              [
                "Slab",
                draft.building.slab?.thickness,
                (d: Draft, v: number) => (d.building.slab = { thickness: v }),
              ],
              [
                "Flat roof",
                draft.building.roof?.thickness,
                (d: Draft, v: number) =>
                  (d.building.roof = { kind: "flat", ...d.building.roof, thickness: v }),
              ],
              [
                "Roof overhang",
                draft.building.roof?.overhang ?? 0,
                (d: Draft, v: number) =>
                  (d.building.roof = {
                    kind: "flat",
                    thickness: d.building.roof?.thickness ?? 250,
                    overhang: v,
                  }),
              ],
            ] as const
          ).map(([label, value, set]) => (
            <label key={label} className="flex items-center justify-between gap-2">
              <span className="text-[var(--ws-muted)]">{label}</span>
              <Num
                label={`${label} (${u})`}
                value={value}
                onChange={(v) => edit((d) => set(d, v as number))}
              />
            </label>
          ))}
          {(["exteriorWall", "interiorWall"] as const).map((k) => (
            <label key={k} className="col-span-2 flex items-center justify-between gap-2">
              <span className="text-[var(--ws-muted)]">
                {k === "exteriorWall" ? "Exterior wall material" : "Interior wall material"}
              </span>
              <input
                aria-label={k}
                value={draft.building.materials?.[k] ?? ""}
                placeholder="default"
                onChange={(e) =>
                  edit((d) => {
                    // An empty field means "use the default": drop the key rather than store "".
                    const rest = Object.fromEntries(
                      Object.entries(d.building.materials ?? {}).filter(([key]) => key !== k),
                    );
                    d.building.materials = e.target.value ? { ...rest, [k]: e.target.value } : rest;
                  })
                }
                className="w-40 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1.5 py-1 text-[11.5px]"
              />
            </label>
          ))}
        </div>
      </section>

      <section>
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Storeys">
          {draft.building.storeys.map((x, i) => (
            <button
              key={x.id}
              role="tab"
              aria-selected={i === sIdx}
              onClick={() => setSi(i)}
              className={cn(
                "label-tech border px-2 py-1 text-[9.5px]",
                i === sIdx
                  ? "border-[var(--ws-accent)] text-[var(--ws-text)]"
                  : "border-[var(--ws-border)] text-[var(--ws-muted)]",
              )}
            >
              {x.name} · {x.elevation} {u}
            </button>
          ))}
          {draft.building.storeys.length < 4 && (
            <button
              onClick={() =>
                edit((d) => {
                  // A new storey copies the top storey's rooms, at the stacking elevation.
                  const top = d.building.storeys.reduce((a, b) =>
                    b.elevation > a.elevation ? b : a,
                  );
                  const n = d.building.storeys.length;
                  const slab =
                    d.building.slab?.thickness ??
                    (d.units === "m" ? 0.2 : d.units === "cm" ? 20 : 200);
                  d.building.storeys.push({
                    id: `l${n}`,
                    name: `Level ${n}`,
                    elevation: +(top.elevation + top.height + slab).toFixed(6),
                    height: top.height,
                    rooms: top.rooms.map((r) => ({ ...r, id: `${r.id}_${n}` })),
                    openings: [],
                  });
                  setSi(n);
                })
              }
              className="label-tech border border-dashed border-[var(--ws-border)] px-2 py-1 text-[9.5px] text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
            >
              + Add storey above
            </button>
          )}
        </div>
        <p className="mt-1 text-[10.5px] text-[var(--ws-muted)]">
          Upper storeys sit at the storey below + its height + slab and must fit over it. Stairs (
          {draft.building.stairs?.length ?? 0}) are edited as JSON below.
        </p>
      </section>

      <section>
        <div className="flex items-center justify-between">
          <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">
            Rooms on {st.name} (to wall centrelines; x east, y north)
          </p>
          <button
            aria-label="Add room"
            onClick={() =>
              edit((d) => {
                const rs = d.building.storeys[sIdx]!.rooms;
                const maxX = Math.max(...rs.map((r) => r.x + r.width));
                const n = rs.length + 1;
                rs.push({
                  id: `room${n}`,
                  name: `Room ${n}`,
                  type: "other",
                  x: maxX,
                  y: 0,
                  width: 3000,
                  depth: 3000,
                });
              })
            }
            className="text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
          >
            <Plus size={14} />
          </button>
        </div>
        <p className="data mt-0.5 text-[10px] text-[var(--ws-muted)]">
          id · name · type · x · y · width · depth ({u})
        </p>
        <div className="mt-1 space-y-1">
          {st.rooms.map((r, i) => (
            <div
              key={i}
              className="flex flex-wrap items-center gap-1 border-b border-[var(--ws-border)] pb-1"
            >
              <input
                aria-label="Room id"
                value={r.id}
                onChange={(e) =>
                  edit((d) => (d.building.storeys[sIdx]!.rooms[i]!.id = e.target.value))
                }
                className="data w-16 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              />
              <input
                aria-label="Room name"
                value={r.name}
                onChange={(e) =>
                  edit((d) => (d.building.storeys[sIdx]!.rooms[i]!.name = e.target.value))
                }
                className="w-28 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11.5px]"
              />
              <select
                aria-label="Room type"
                value={r.type}
                onChange={(e) =>
                  edit(
                    (d) =>
                      (d.building.storeys[sIdx]!.rooms[i]!.type = e.target
                        .value as (typeof ROOM_TYPES)[number]),
                  )
                }
                className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              >
                {ROOM_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              {(["x", "y", "width", "depth"] as const).map((k) => (
                <Num
                  key={k}
                  label={`${r.id} ${k} (${u})`}
                  width="w-16"
                  value={r[k]}
                  onChange={(v) =>
                    edit(
                      (d) => ((d.building.storeys[sIdx]!.rooms[i]![k] as number | undefined) = v),
                    )
                  }
                />
              ))}
              <button
                aria-label={`Remove room ${r.id}`}
                onClick={() => edit((d) => d.building.storeys[sIdx]!.rooms.splice(i, 1))}
                className="text-[var(--ws-muted)] hover:text-err"
              >
                <Trash2 size={13} />
              </button>
              {areas && (
                <span className="data ml-auto text-[10.5px] text-[var(--ws-muted)]">
                  {areas.rooms.find((a) => a.id === r.id)?.netM2.toFixed(2)} m² net
                </span>
              )}
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="flex items-center justify-between">
          <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">
            Doors and windows (offset from the side's west/south end)
          </p>
          <button
            aria-label="Add opening"
            onClick={() =>
              edit((d) => {
                const os = d.building.storeys[sIdx]!.openings;
                os.push({
                  id: `W${os.length + 1}`,
                  kind: "window",
                  room: d.building.storeys[sIdx]!.rooms[0]!.id,
                  side: "south",
                  offset: 500,
                  width: 1200,
                  height: 1200,
                  sill: 900,
                });
              })
            }
            className="text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
          >
            <Plus size={14} />
          </button>
        </div>
        <p className="data mt-0.5 text-[10px] text-[var(--ws-muted)]">
          id · kind · room · side · offset · width · height · sill ({u})
        </p>
        <div className="mt-1 space-y-1">
          {st.openings.map((o, i) => (
            <div
              key={i}
              className="flex flex-wrap items-center gap-1 border-b border-[var(--ws-border)] pb-1"
            >
              <input
                aria-label="Opening id"
                value={o.id}
                onChange={(e) =>
                  edit((d) => (d.building.storeys[sIdx]!.openings[i]!.id = e.target.value))
                }
                className="data w-12 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              />
              <select
                aria-label="Opening kind"
                value={o.kind}
                onChange={(e) =>
                  edit(
                    (d) =>
                      (d.building.storeys[sIdx]!.openings[i]!.kind = e.target.value as
                        "door" | "window"),
                  )
                }
                className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              >
                <option>door</option>
                <option>window</option>
              </select>
              <select
                aria-label="Room"
                value={o.room}
                onChange={(e) =>
                  edit((d) => (d.building.storeys[sIdx]!.openings[i]!.room = e.target.value))
                }
                className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              >
                {st.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id}
                  </option>
                ))}
              </select>
              <select
                aria-label="Side"
                value={o.side}
                onChange={(e) =>
                  edit(
                    (d) =>
                      (d.building.storeys[sIdx]!.openings[i]!.side = e.target
                        .value as (typeof SIDES)[number]),
                  )
                }
                className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
              >
                {SIDES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {(["offset", "width", "height", "sill"] as const).map((k) => (
                <Num
                  key={k}
                  label={`${o.id} ${k} (${u})`}
                  width="w-14"
                  value={o[k]}
                  onChange={(v) =>
                    edit((d) => {
                      const x = d.building.storeys[sIdx]!.openings[i]!;
                      if (v === undefined && k === "sill") delete x.sill;
                      else (x[k] as number | undefined) = v;
                    })
                  }
                />
              ))}
              <button
                aria-label={`Remove opening ${o.id}`}
                onClick={() => edit((d) => d.building.storeys[sIdx]!.openings.splice(i, 1))}
                className="text-[var(--ws-muted)] hover:text-err"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </section>

      <details
        onToggle={(e) =>
          setJson((e.target as HTMLDetailsElement).open ? JSON.stringify(draft, null, 2) : null)
        }
      >
        <summary className="label-tech cursor-pointer text-[9.5px] text-[var(--ws-muted)]">
          Edit as JSON (structure, requirements, assumptions)
        </summary>
        {json !== null && (
          <textarea
            aria-label="Building specification JSON"
            value={json}
            onChange={(e) => {
              setJson(e.target.value);
              try {
                setDraft(JSON.parse(e.target.value) as Draft);
              } catch {
                /* keep editing until it parses */
              }
            }}
            className="data mt-2 h-64 w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] p-2 text-[10.5px]"
          />
        )}
      </details>

      <section className="space-y-2">
        {check && !check.ok ? (
          <ul className="space-y-0.5 text-[11.5px] text-err" role="alert">
            {check.issues.slice(0, 8).map((i, k) => (
              <li key={k}>
                <span className="data">{i.path}</span> {i.message}
              </li>
            ))}
          </ul>
        ) : (
          areas && (
            <p className="data text-[11px] text-[var(--ws-muted)]">
              Valid. Expected net floor area {areas.totalNetM2.toFixed(2)} m² over{" "}
              {areas.rooms.length} rooms (the IFC must measure the same).
            </p>
          )
        )}
        <Button
          className="w-full"
          disabled={busy || !check?.ok || !changed}
          onClick={() => void send()}
        >
          {busy
            ? "Queuing…"
            : changed
              ? `Build revision ${(currentRevisionNumber ?? 0) + 1} as IFC`
              : "No changes to build"}
        </Button>
        {result && (
          <p className={cn("text-[12px]", result.ok ? "text-ok" : "text-err")} role="status">
            {result.text}
          </p>
        )}
      </section>
    </div>
  );
}
