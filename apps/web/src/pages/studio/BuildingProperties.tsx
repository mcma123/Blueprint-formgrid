import { parseBuildingSpecification } from "@formgrid/design-schema";
import { validationLabel, validationTone } from "./labels";
import type { RevisionDetail } from "./types";
import { cn } from "../../lib/cn";

function Row({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-0.5">
      <span className="text-[var(--ws-muted)]">{k}</span>
      <span className={cn("text-right", mono && "data")}>{v}</span>
    </div>
  );
}

/**
 * Right panel for building revisions (§14.3): the IFC element picked in the 3D view, or the
 * room picked in the schedule, with values measured from the IFC; building totals below.
 */
export function BuildingProperties({
  revision,
  selected,
  selectedRoom,
}: {
  revision: RevisionDetail;
  selected: string | null;
  selectedRoom: string | null;
}) {
  const b = revision.building!;
  const el = selected ? b.elements.find((e) => e.name === selected) : undefined;
  const room = selectedRoom ? b.spaces.find((s) => s.specId === selectedRoom) : undefined;
  const parsed = parseBuildingSpecification(revision.specification?.spec);
  const spec = parsed.ok ? parsed.spec : null;
  const roomSpec = spec?.building.storeys
    .flatMap((s) => s.rooms)
    .find((r) => r.id === selectedRoom);
  const roomOpenings =
    spec?.building.storeys.flatMap((s) => s.openings).filter((o) => o.room === selectedRoom) ?? [];
  const elOpening = el?.specId
    ? spec?.building.storeys.flatMap((s) => s.openings).find((o) => o.id === el.specId)
    : undefined;
  const c = b.counts;
  return (
    <div className="space-y-4 p-4 text-[12.5px]">
      <section>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Selection</p>
        {el ? (
          <div className="mt-1">
            <Row k="Element" v={el.name} mono={false} />
            <Row k="IFC class" v={el.ifcClass} />
            <Row k="GlobalId" v={el.globalId} />
            <Row k="Storey" v={el.storey} mono={false} />
            <Row k="Material" v={el.material ?? "none"} mono={false} />
            <Row k="Solid volume" v={`${el.volumeM3.toFixed(4)} m³`} />
            {elOpening && (
              <>
                <Row k="Opening" v={`${elOpening.width} × ${elOpening.height} ${spec!.units}`} />
                <Row k="In room" v={`${elOpening.room}, ${elOpening.side} side`} mono={false} />
              </>
            )}
          </div>
        ) : room ? (
          <div className="mt-1">
            <Row k="Room" v={room.name} mono={false} />
            <Row k="Type" v={room.type} mono={false} />
            <Row k="IfcSpace GlobalId" v={room.globalId} />
            <Row k="Net area (IFC)" v={`${room.netAreaM2.toFixed(3)} m²`} />
            <Row k="Expected" v={`${room.expectedNetAreaM2.toFixed(3)} m²`} />
            {roomSpec && (
              <Row k="Centreline size" v={`${roomSpec.width} × ${roomSpec.depth} ${spec!.units}`} />
            )}
            <Row k="Doors / windows" v={roomOpenings.map((o) => o.id).join(", ") || "none"} />
          </div>
        ) : (
          <p className="mt-1 text-[var(--ws-muted)]">
            Click an element in the 3D view, or a room in the room schedule (Architecture mode).
          </p>
        )}
      </section>
      <section>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">
          Building (measured from the IFC)
        </p>
        <div className="mt-1">
          <Row k="Schema" v={`${b.ifcSchema} · ${revision.engineVersion}`} />
          <Row k="Storeys" v={b.storeys.map((s) => s.name).join(", ")} mono={false} />
          <Row k="Rooms" v={b.spaces.length} />
          <Row k="Net floor area" v={`${b.netFloorAreaM2.toFixed(2)} m²`} />
          <Row
            k="Walls · doors · windows"
            v={`${c.IfcWall ?? 0} · ${c.IfcDoor ?? 0} · ${c.IfcWindow ?? 0}`}
          />
          <Row k="Slab · roof" v={`${c.IfcSlab ?? 0} · ${c.IfcRoof ?? 0}`} />
          {(c.IfcColumn || c.IfcBeam) && (
            <Row k="Columns · beams" v={`${c.IfcColumn ?? 0} · ${c.IfcBeam ?? 0}`} />
          )}
          <Row
            k="Envelope"
            v={
              revision.measured.bboxMax
                .map((v, i) => ((v - (revision.measured.bboxMin[i] ?? 0)) / 1000).toFixed(3))
                .join(" × ") + " m"
            }
          />
        </div>
      </section>
      <section>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Validation</p>
        <p className={cn("mt-1 font-semibold", validationTone(revision.validationStatus))}>
          {validationLabel(revision.validationStatus)}
        </p>
        <p className="mt-1 text-[11.5px] text-[var(--ws-muted)]">
          Deterministic checks on the IFC. A conceptual building model: not structurally certified
          or construction-ready.
        </p>
      </section>
    </div>
  );
}
