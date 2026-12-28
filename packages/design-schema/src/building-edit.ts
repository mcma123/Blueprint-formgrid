import {
  parseBuildingSpecification,
  toMetres,
  ROOM_TYPES,
  type BuildingSpecification,
  type OpeningSpec,
  type RoomSpec,
  type Side,
  type StoreySpec,
} from "./building.js";

/**
 * Floor-plan editing on the canvas (Phase 8). Pure operations on a building specification:
 * every function returns a new specification and never touches its input. Values are in the
 * specification's own units and snap to a grid. Whether the result is a valid building is
 * decided by the same schema the backend uses (`validateBuildingEdit`), never by the editor.
 */

/** Default snapping grid: 50 mm, expressed in the spec's units. */
export function defaultGrid(spec: BuildingSpecification): number {
  return 0.05 / toMetres(1, spec.units);
}

/** Round to the grid; a grid of 0 (or less) leaves the value as typed (to 1e-9). */
export function snap(value: number, grid: number): number {
  if (!Number.isFinite(value)) throw new RangeError("value must be finite");
  const r = grid > 0 ? Math.round(value / grid) * grid : value;
  return Math.round(r * 1e9) / 1e9;
}

const copy = (s: BuildingSpecification) => JSON.parse(JSON.stringify(s)) as BuildingSpecification;

function storeyOf(spec: BuildingSpecification, storeyId: string): StoreySpec {
  const st = spec.building.storeys.find((s) => s.id === storeyId);
  if (!st) throw new RangeError(`unknown storey "${storeyId}"`);
  return st;
}
function roomOf(st: StoreySpec, roomId: string): RoomSpec {
  const r = st.rooms.find((x) => x.id === roomId);
  if (!r) throw new RangeError(`unknown room "${roomId}"`);
  return r;
}
function openingOf(st: StoreySpec, openingId: string): OpeningSpec {
  const o = st.openings.find((x) => x.id === openingId);
  if (!o) throw new RangeError(`unknown opening "${openingId}"`);
  return o;
}

/** A new id `prefix<n>` not used by any room, opening or storey in the building. */
export function uniqueElementId(spec: BuildingSpecification, prefix: string): string {
  const used = new Set<string>();
  for (const st of spec.building.storeys) {
    used.add(st.id);
    st.rooms.forEach((r) => used.add(r.id));
    st.openings.forEach((o) => used.add(o.id));
  }
  spec.building.stairs.forEach((s) => used.add(s.id));
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

/** Length of a room side (the wall an opening sits on). */
export function sideLength(r: RoomSpec, side: Side): number {
  return side === "south" || side === "north" ? r.width : r.depth;
}

export interface RoomPatch {
  name?: string;
  type?: RoomSpec["type"];
  x?: number;
  y?: number;
  width?: number;
  depth?: number;
}

/** Set room values exactly (snapped). Openings are relative to the room and move with it. */
export function setRoom(
  spec: BuildingSpecification,
  storeyId: string,
  roomId: string,
  patch: RoomPatch,
  grid = defaultGrid(spec),
): BuildingSpecification {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  const r = roomOf(st, roomId);
  if (patch.name !== undefined) r.name = patch.name.trim().slice(0, 80) || r.name;
  if (patch.type !== undefined) {
    if (!(ROOM_TYPES as readonly string[]).includes(patch.type))
      throw new RangeError(`unknown room type "${patch.type}"`);
    r.type = patch.type;
  }
  if (patch.x !== undefined) r.x = snap(patch.x, grid);
  if (patch.y !== undefined) r.y = snap(patch.y, grid);
  if (patch.width !== undefined) r.width = snap(patch.width, grid);
  if (patch.depth !== undefined) r.depth = snap(patch.depth, grid);
  return next;
}

/** Move a room as a whole (its openings move with it: offsets are relative to the room). */
export function moveRoom(
  spec: BuildingSpecification,
  storeyId: string,
  roomId: string,
  to: { x: number; y: number },
  grid = defaultGrid(spec),
): BuildingSpecification {
  return setRoom(spec, storeyId, roomId, { x: to.x, y: to.y }, grid);
}

/**
 * Drag one edge of a room to `position` (an x for west/east, a y for south/north). The opposite
 * edge stays where it is; openings stay where they are in the building.
 */
export function resizeRoom(
  spec: BuildingSpecification,
  storeyId: string,
  roomId: string,
  edge: Side,
  position: number,
  grid = defaultGrid(spec),
): BuildingSpecification {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  const r = roomOf(st, roomId);
  const p = snap(position, grid);
  const shift = (sides: Side[], by: number) => {
    for (const o of st.openings)
      if (o.room === r.id && sides.includes(o.side))
        o.offset = Math.max(0, Math.round((o.offset - by) * 1e9) / 1e9);
  };
  if (edge === "east") r.width = Math.round((p - r.x) * 1e9) / 1e9;
  else if (edge === "north") r.depth = Math.round((p - r.y) * 1e9) / 1e9;
  else if (edge === "west") {
    const by = p - r.x;
    r.width = Math.round((r.x + r.width - p) * 1e9) / 1e9;
    r.x = p;
    shift(["south", "north"], by);
  } else {
    const by = p - r.y;
    r.depth = Math.round((r.y + r.depth - p) * 1e9) / 1e9;
    r.y = p;
    shift(["west", "east"], by);
  }
  return next;
}

export function addRoom(
  spec: BuildingSpecification,
  storeyId: string,
  room: Omit<RoomSpec, "id"> & { id?: string },
  grid = defaultGrid(spec),
): { spec: BuildingSpecification; id: string } {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  const id = room.id ?? uniqueElementId(next, "room");
  st.rooms.push({
    id,
    name: room.name,
    type: room.type,
    x: snap(room.x, grid),
    y: snap(room.y, grid),
    width: snap(room.width, grid),
    depth: snap(room.depth, grid),
  });
  return { spec: next, id };
}

/** Delete a room and every door and window on its walls. */
export function deleteRoom(
  spec: BuildingSpecification,
  storeyId: string,
  roomId: string,
): BuildingSpecification {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  roomOf(st, roomId);
  st.rooms = st.rooms.filter((r) => r.id !== roomId);
  st.openings = st.openings.filter((o) => o.room !== roomId);
  return next;
}

export interface OpeningPatch {
  room?: string;
  side?: Side;
  offset?: number;
  width?: number;
  height?: number;
  sill?: number | null;
}

export function setOpening(
  spec: BuildingSpecification,
  storeyId: string,
  openingId: string,
  patch: OpeningPatch,
  grid = defaultGrid(spec),
): BuildingSpecification {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  const o = openingOf(st, openingId);
  if (patch.room !== undefined) {
    roomOf(st, patch.room);
    o.room = patch.room;
  }
  if (patch.side !== undefined) o.side = patch.side;
  if (patch.offset !== undefined) o.offset = Math.max(0, snap(patch.offset, grid));
  if (patch.width !== undefined) o.width = snap(patch.width, grid);
  if (patch.height !== undefined) o.height = snap(patch.height, grid);
  if (patch.sill === null) delete o.sill;
  else if (patch.sill !== undefined) o.sill = Math.max(0, snap(patch.sill, grid));
  return next;
}

export function addOpening(
  spec: BuildingSpecification,
  storeyId: string,
  opening: Omit<OpeningSpec, "id"> & { id?: string },
  grid = defaultGrid(spec),
): { spec: BuildingSpecification; id: string } {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  roomOf(st, opening.room);
  const id = opening.id ?? uniqueElementId(next, opening.kind === "door" ? "door" : "window");
  const o: OpeningSpec = {
    id,
    kind: opening.kind,
    room: opening.room,
    side: opening.side,
    offset: Math.max(0, snap(opening.offset, grid)),
    width: snap(opening.width, grid),
    height: snap(opening.height, grid),
  };
  if (opening.sill !== undefined) o.sill = Math.max(0, snap(opening.sill, grid));
  st.openings.push(o);
  return { spec: next, id };
}

export function deleteOpening(
  spec: BuildingSpecification,
  storeyId: string,
  openingId: string,
): BuildingSpecification {
  const next = copy(spec);
  const st = storeyOf(next, storeyId);
  openingOf(st, openingId);
  st.openings = st.openings.filter((o) => o.id !== openingId);
  return next;
}

export function setStoreyHeight(
  spec: BuildingSpecification,
  storeyId: string,
  height: number,
  grid = defaultGrid(spec),
): BuildingSpecification {
  const next = copy(spec);
  storeyOf(next, storeyId).height = snap(height, grid);
  return next;
}

export interface BuildingEditCheck {
  ok: boolean;
  spec?: BuildingSpecification;
  issues: { path: string; message: string }[];
  /** Messages per element id (room, opening or storey) so the editor can mark them. */
  byElement: Record<string, string[]>;
}

/** The backend's own building validation, with each issue mapped to the element it is about. */
export function validateBuildingEdit(spec: BuildingSpecification): BuildingEditCheck {
  const r = parseBuildingSpecification(spec);
  if (r.ok) return { ok: true, spec: r.spec, issues: [], byElement: {} };
  const byElement: Record<string, string[]> = {};
  for (const i of r.issues) {
    const m = /^building\.storeys\.(\d+)(?:\.(rooms|openings)\.(\d+))?/.exec(i.path);
    const st = m ? spec.building.storeys[Number(m[1])] : undefined;
    const el =
      st && m?.[2] === "rooms"
        ? st.rooms[Number(m[3])]?.id
        : st && m?.[2] === "openings"
          ? st.openings[Number(m[3])]?.id
          : st?.id;
    const key = el ?? "building";
    (byElement[key] ??= []).push(i.message);
  }
  return { ok: false, issues: r.issues, byElement };
}
