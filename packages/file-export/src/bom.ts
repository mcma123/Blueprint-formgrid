/**
 * Bill of materials (§5.7, Phase 4): generated from one revision's engine/IFC measurements and
 * its specification. Every value says where it came from. Manufacturer, part number, supplier,
 * price and availability are NEVER filled in here: they stay empty and marked "not sourced"
 * until a sourcing step with a citation and a verification date provides them (§5.7, 4.5).
 */

export type Provenance =
  | "measured" // by the geometry engine or from the IFC geometry
  | "specified" // from the validated specification
  | "computed" // derived deterministically (e.g. mass = engine volume × library density)
  | "estimate" // a stated assumption, flagged
  | "not_sourced" // nobody has looked it up: shown empty, never invented
  | "verified"; // entered from a real listing: source URL, who and when are kept

export interface BomValue<T> {
  value: T | null;
  source: Provenance;
  note?: string;
}

export interface BomRow {
  componentId: string;
  name: string;
  category: string;
  description: string;
  dimensions: BomValue<string>;
  material: BomValue<string>;
  quantity: BomValue<number>;
  /** Grams for parts; for building quantities the unit is in `quantityUnit`. */
  massG: BomValue<number>;
  quantityUnit: string;
  extra: BomValue<string>;
  manufacturer: BomValue<string>;
  manufacturerPartNumber: BomValue<string>;
  supplier: BomValue<string>;
  supplierUrl: BomValue<string>;
  price: BomValue<number>;
  currency: BomValue<string>;
  availability: BomValue<string>;
  lastVerified: BomValue<string>;
}

export interface Bom {
  revisionNumber: number;
  kind: "parts" | "building";
  rows: BomRow[];
  notes: string[];
}

const NOT_SOURCED = (): BomValue<never> => ({
  value: null,
  source: "not_sourced",
  note: "not researched; supplier data is only shown with a source URL and verification date",
});
const sourcing = () => ({
  manufacturer: NOT_SOURCED(),
  manufacturerPartNumber: NOT_SOURCED(),
  supplier: NOT_SOURCED(),
  supplierUrl: NOT_SOURCED(),
  price: NOT_SOURCED(),
  currency: NOT_SOURCED(),
  availability: NOT_SOURCED(),
  lastVerified: NOT_SOURCED(),
});

/** Structural input (no dependency on Convex types): what a revision carries. */
export interface BomRevision {
  number: number;
  measured: { bboxMin: number[]; bboxMax: number[]; volumeMm3: number };
  inspection?: { material?: string | undefined; massG?: number | undefined } | null | undefined;
  specification?: { spec: unknown } | null | undefined;
  assembly?:
    | {
        parts: {
          id: string;
          name: string;
          quantity: number;
          bboxMin: number[];
          bboxMax: number[];
          volumeMm3: number;
          material?: string | undefined;
          massG?: number | undefined;
        }[];
      }
    | null
    | undefined;
  building?:
    | {
        elements: {
          name: string;
          ifcClass: string;
          material?: string | undefined;
          volumeM3: number;
          specId?: string | undefined;
        }[];
        spaces: { netAreaM2: number }[];
      }
    | null
    | undefined;
}

interface MechSpec {
  components?: { id: string; type: string; name?: string; parameters?: Record<string, unknown> }[];
}

const LABEL: Record<string, string> = {
  IfcWall: "Walls",
  IfcSlab: "Floor slabs",
  IfcRoof: "Roofs",
  IfcDoor: "Doors",
  IfcWindow: "Windows",
  IfcColumn: "Columns",
  IfcBeam: "Beams",
  IfcStair: "Stairs",
};

/** A supplier listing someone checked (4.5): never generated, always cited. */
export interface VerifiedListing {
  componentKey: string;
  supplier: string;
  sourceUrl: string;
  manufacturer?: string | undefined;
  mpn?: string | undefined;
  price?: number | undefined;
  currency?: string | undefined;
  availability?: string | undefined;
  verifiedAt: number;
  verifiedBy: string;
}

export function buildBom(rev: BomRevision, listings: VerifiedListing[] = []): Bom {
  const bom = rev.building ? buildingBom(rev) : rev.assembly ? assemblyBom(rev) : partsBom(rev);
  for (const row of bom.rows) {
    const l = listings
      .filter((x) => x.componentKey === row.componentId)
      .sort((a, b) => b.verifiedAt - a.verifiedAt)[0];
    if (!l) continue;
    const when = new Date(l.verifiedAt).toISOString().slice(0, 10);
    const note = `entered by ${l.verifiedBy} from ${l.sourceUrl} on ${when}`;
    const v = <T>(value: T | undefined): BomValue<T> =>
      value === undefined || value === null || value === ""
        ? { value: null, source: "not_sourced", note: "not given in the verified listing" }
        : { value, source: "verified", note };
    row.supplier = v(l.supplier);
    row.supplierUrl = v(l.sourceUrl);
    row.manufacturer = v(l.manufacturer);
    row.manufacturerPartNumber = v(l.mpn);
    row.price = v(l.price);
    row.currency = v(l.currency);
    row.availability = v(l.availability);
    row.lastVerified = v(when);
  }
  return bom;
}

function partsBom(rev: BomRevision): Bom {
  const spec = (rev.specification?.spec ?? {}) as MechSpec;
  const size = rev.measured.bboxMax.map((v, i) => +(v - (rev.measured.bboxMin[i] ?? 0)).toFixed(3));
  const mass = rev.inspection?.massG;
  const rows: BomRow[] = (spec.components ?? []).map((c) => ({
    componentId: c.id,
    name: c.name ?? c.id,
    category: c.type,
    description: `Engine-built ${c.type}`,
    dimensions: {
      value: `${size.join(" × ")} mm`,
      source: "measured",
      note: "engine bounding box",
    },
    material: rev.inspection?.material
      ? { value: rev.inspection.material, source: "specified" }
      : { value: null, source: "not_sourced", note: "no material specified" },
    quantity: { value: 1, source: "specified" },
    massG:
      mass !== undefined
        ? {
            value: +mass.toFixed(2),
            source: "computed",
            note: "engine volume × engine library density",
          }
        : { value: null, source: "not_sourced", note: "no material, so no density" },
    quantityUnit: "pcs",
    extra: {
      value: `${(rev.measured.volumeMm3 / 1000).toFixed(3)} cm³`,
      source: "measured",
      note: "solid volume",
    },
    ...sourcing(),
  }));
  return {
    revisionNumber: rev.number,
    kind: "parts",
    rows,
    notes: [
      "Dimensions and volume measured by the CAD engine; mass computed from the engine's material density.",
      "Manufacturer, part number, supplier, price and availability are not sourced: nothing is invented.",
    ],
  };
}

function assemblyBom(rev: BomRevision): Bom {
  const spec = (rev.specification?.spec ?? {}) as MechSpec;
  const rows: BomRow[] = rev.assembly!.parts.map((p) => {
    const size = p.bboxMax.map((v, i) => +(v - (p.bboxMin[i] ?? 0)).toFixed(3));
    const type = spec.components?.find((c) => c.id === p.id)?.type ?? "part";
    return {
      componentId: p.id,
      name: p.name,
      category: type,
      description: `Engine-built ${type}, placed in the assembly`,
      dimensions: {
        value: `${size.join(" × ")} mm`,
        source: "measured",
        note: "placed bounding box",
      },
      material: p.material
        ? { value: p.material, source: "specified" }
        : { value: null, source: "not_sourced", note: "no material specified" },
      quantity: { value: p.quantity, source: "specified" },
      massG:
        p.massG !== undefined
          ? {
              value: +(p.massG * p.quantity).toFixed(2),
              source: "computed",
              note: `${p.massG.toFixed(2)} g each × ${p.quantity}; engine volume × library density`,
            }
          : { value: null, source: "not_sourced", note: "no material, so no density" },
      quantityUnit: "pcs",
      extra: {
        value: `${(p.volumeMm3 / 1000).toFixed(3)} cm³`,
        source: "measured",
        note: "solid volume each",
      },
      ...sourcing(),
    };
  });
  return {
    revisionNumber: rev.number,
    kind: "parts",
    rows,
    notes: [
      `Assembly of ${rows.length} parts; each part measured by the CAD engine where it is placed.`,
      "Manufacturer, part number, supplier, price and availability are not sourced: nothing is invented.",
    ],
  };
}

function buildingBom(rev: BomRevision): Bom {
  const groups = new Map<
    string,
    { cls: string; material: string | null; count: number; volume: number }
  >();
  for (const e of rev.building!.elements) {
    const key = `${e.ifcClass}|${e.material ?? ""}`;
    const g = groups.get(key) ?? {
      cls: e.ifcClass,
      material: e.material ?? null,
      count: 0,
      volume: 0,
    };
    g.count += 1;
    g.volume += e.volumeM3;
    groups.set(key, g);
  }
  const rows: BomRow[] = [...groups.values()]
    .sort(
      (a, b) => a.cls.localeCompare(b.cls) || (a.material ?? "").localeCompare(b.material ?? ""),
    )
    .map((g, i) => ({
      componentId: `Q${i + 1}`,
      name: LABEL[g.cls] ?? g.cls,
      category: g.cls,
      description: `${LABEL[g.cls] ?? g.cls}${g.material ? ` in ${g.material}` : ""}`,
      dimensions: { value: null, source: "measured", note: "see the IFC model per element" },
      material: g.material
        ? { value: g.material, source: "specified" }
        : { value: null, source: "not_sourced" },
      quantity: { value: g.count, source: "measured", note: "elements in the IFC model" },
      massG: {
        value: null,
        source: "not_sourced",
        note: "no density data for building materials yet",
      },
      quantityUnit: "pcs",
      extra: {
        value: `${g.volume.toFixed(3)} m³`,
        source: "measured",
        note: "solid volume from the IFC geometry",
      },
      ...sourcing(),
    }));
  return {
    revisionNumber: rev.number,
    kind: "building",
    rows,
    notes: [
      "Quantities and volumes measured from the IFC model of this revision.",
      `Net floor area ${rev.building!.spaces.reduce((a, s) => a + s.netAreaM2, 0).toFixed(2)} m² (IfcSpace geometry).`,
      "Conceptual quantities for early estimating, not a priced bill of quantities; supplier data is not sourced.",
    ],
  };
}

export const BOM_CSV_COLUMNS = [
  "component_id",
  "name",
  "category",
  "description",
  "dimensions",
  "material",
  "quantity",
  "quantity_unit",
  "estimated_mass_g",
  "volume",
  "manufacturer",
  "manufacturer_part_number",
  "supplier",
  "supplier_url",
  "price",
  "currency",
  "availability",
  "date_last_verified",
  "value_sources",
] as const;

/** RFC 4180: quote fields containing comma, quote, CR or LF; double embedded quotes. */
export function csvField(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function bomToCsv(bom: Bom): string {
  const lines = [BOM_CSV_COLUMNS.join(",")];
  for (const r of bom.rows) {
    const sources = [
      `dimensions=${r.dimensions.source}`,
      `material=${r.material.source}`,
      `quantity=${r.quantity.source}`,
      `mass=${r.massG.source}`,
      `supplier_fields=${r.supplier.source}`,
    ].join("; ");
    lines.push(
      [
        r.componentId,
        r.name,
        r.category,
        r.description,
        r.dimensions.value,
        r.material.value,
        r.quantity.value,
        r.quantityUnit,
        r.massG.value,
        r.extra.value,
        r.manufacturer.value,
        r.manufacturerPartNumber.value,
        r.supplier.value,
        r.supplierUrl.value,
        r.price.value,
        r.currency.value,
        r.availability.value,
        r.lastVerified.value,
        sources,
      ]
        .map(csvField)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
