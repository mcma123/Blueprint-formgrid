import { useMemo } from "react";
import { parseFormBuilding, pathLength, type FormElement } from "@formgrid/design-schema";

/**
 * Free-form buildings (Phase 9, ADR-017): the elements the agent or user authored, read-only.
 * They are changed through the chat, where the agent edits the specification and the engine
 * rebuilds and re-measures it.
 */
const m = (v: number) => `${+v.toFixed(3)} m`;

function describe(el: FormElement): string {
  const g = el.geometry;
  switch (g.type) {
    case "wall":
      return `wall ${m(pathLength(g.path))} long, ${m(g.thickness)} thick, ${m(g.height)} high${g.path.segments.some((s) => s.type === "arc") ? ", curved" : ""}`;
    case "extrusion":
      return `${g.outline.shape === "circle" ? `round, r ${m(g.outline.radius)}` : "outline"}, ${m(g.height)} high from ${m(g.base)}`;
    case "box":
      return `box ${g.max.map((v, i) => m(v - g.min[i]!)).join(" × ")}`;
    case "revolution":
      return `revolved profile, ${g.angle}° about (${g.center.join(", ")})`;
    case "dome":
      return `dome r ${m(g.radius)}, rise ${m(g.rise ?? g.radius)}, ${m(g.thickness)} shell`;
    case "loft":
      return `loft through ${g.sections.length} sections`;
  }
}

export function FormElementsPanel({ spec }: { spec: unknown }) {
  const parsed = useMemo(() => parseFormBuilding(spec), [spec]);
  if (!parsed.ok)
    return (
      <p className="p-3 text-[12px] text-[var(--ws-muted)]">
        This free-form specification could not be read.
      </p>
    );
  const b = parsed.spec.building;
  return (
    <div className="space-y-4 p-3 text-[12px]">
      <p className="text-[var(--ws-muted)]">
        A free-form building: every element below was authored, not generated from a layout. To
        change it, tell the agent in the chat what to change; it edits the elements and the engine
        rebuilds and measures the result.
      </p>
      <section>
        <h3 className="label-tech mb-1 text-[9.5px] text-[var(--ws-muted)]">Levels</h3>
        {b.levels.map((l) => (
          <p key={l.id}>
            {l.name}: {m(l.elevation)}, {m(l.height)} high
          </p>
        ))}
      </section>
      <section>
        <h3 className="label-tech mb-1 text-[9.5px] text-[var(--ws-muted)]">
          Elements ({b.elements.length})
        </h3>
        <ul className="space-y-1">
          {b.elements.map((el) => (
            <li key={el.id} className="border-b border-[var(--ws-border)] pb-1">
              <span className="font-medium">{el.name ?? el.id}</span>{" "}
              <span className="text-[var(--ws-muted)]">
                ({el.role}
                {el.material ? `, ${el.material}` : ""}): {describe(el)}
                {el.cuts?.length ? `; ${el.cuts.length} cut${el.cuts.length > 1 ? "s" : ""}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {(b.openings.length > 0 || b.spaces.length > 0) && (
        <section>
          <h3 className="label-tech mb-1 text-[9.5px] text-[var(--ws-muted)]">
            Openings and spaces
          </h3>
          {b.openings.map((o) => (
            <p key={o.id}>
              {o.kind} {o.id}: {m(o.width)} × {m(o.height)} in {o.host}, centred {m(o.distance)}{" "}
              along it
            </p>
          ))}
          {b.spaces.map((s) => (
            <p key={s.id}>
              {s.name} ({s.type})
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
