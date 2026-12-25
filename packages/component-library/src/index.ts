/**
 * @formgrid/component-library (Phase 4, 4.3.1): reusable parametric components built from the
 * engine-verified recipes (box, plate, enclosure, cylinder). Dimensions of real products come
 * from published drawings and standards, each with its source, and are always added to a spec
 * as ASSUMPTIONS for the user to check, never as facts the system vouches for.
 */

export interface LibraryComponent {
  id: string;
  name: string;
  category: "fastener" | "board" | "bracket" | "profile";
  type: "box" | "plate" | "enclosure" | "cylinder";
  /** Recipe parameters in mm. */
  parameters: Record<string, number>;
  source: string;
  note: string;
}

export const LIBRARY: readonly LibraryComponent[] = [
  {
    id: "rpi4-board",
    name: "Raspberry Pi 4 Model B board (envelope)",
    category: "board",
    type: "box",
    parameters: { length: 85, width: 56, height: 1.4 },
    source:
      "Raspberry Pi 4 Model B mechanical drawing (Raspberry Pi Ltd): 85 × 56 mm board, 1.4 mm PCB",
    note: "PCB only; connectors stand proud of the board. Mounting holes M2.5 on 58 × 49 mm.",
  },
  {
    id: "mount-plate-m3",
    name: "Mounting plate, 4 × M3 clearance",
    category: "bracket",
    type: "plate",
    parameters: {
      length: 80,
      width: 60,
      thickness: 4,
      holeDiameter: 3.4,
      holeSpacingX: 64,
      holeSpacingY: 44,
      cornerRadius: 4,
    },
    source: "ISO 273 medium clearance hole for M3: 3.4 mm",
    note: "Holes inset 8 mm from each edge.",
  },
  {
    id: "standoff-m3-10",
    name: "Standoff envelope, M3 × 10 mm (Ø5)",
    category: "fastener",
    type: "cylinder",
    parameters: { diameter: 5, height: 10 },
    source:
      "Common hex/round M3 standoff, 5 mm across, 10 mm long (check the supplier's datasheet)",
    note: "Envelope only: thread and hex are not modelled.",
  },
  {
    id: "roller-30-200",
    name: "Conveyor roller envelope, Ø30 × 200 mm",
    category: "profile",
    type: "cylinder",
    parameters: { diameter: 30, height: 200 },
    source: "Generic light-duty conveyor roller size (check the supplier's datasheet)",
    note: "Rotate a quarter turn about X or Y to lay it horizontal.",
  },
];

export function findComponent(id: string): LibraryComponent | undefined {
  return LIBRARY.find((c) => c.id === id);
}

/**
 * A spec component (and the assumption that must go with it) from a library entry, with
 * optional overrides and an assembly placement.
 */
export function libraryComponent(
  id: string,
  opts: {
    componentId: string;
    overrides?: Record<string, number>;
    placement?: {
      position: [number, number, number];
      rotation?: { axis: "X" | "Y" | "Z"; angleDeg: 0 | 90 | 180 | 270 };
    };
    quantity?: number;
  },
): {
  component: {
    id: string;
    type: LibraryComponent["type"];
    name: string;
    parameters: Record<string, number>;
    quantity: number;
    placement?: typeof opts.placement;
  };
  assumption: string;
} {
  const c = findComponent(id);
  if (!c) throw new RangeError(`no library component "${id}"`);
  return {
    component: {
      id: opts.componentId,
      type: c.type,
      name: c.name,
      parameters: { ...c.parameters, ...opts.overrides },
      quantity: opts.quantity ?? 1,
      ...(opts.placement ? { placement: opts.placement } : {}),
    },
    assumption: `${c.name}: dimensions from ${c.source}. ${c.note}`,
  };
}
