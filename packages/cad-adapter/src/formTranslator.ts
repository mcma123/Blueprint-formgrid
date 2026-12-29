import {
  arc3,
  formPartEnvelope,
  planeNormal,
  planePoint,
  type FormPartRecipe,
  type PartPlane,
  type ResolvedComponent,
} from "@formgrid/design-schema";
import type { EngineCommand } from "./schemas.js";
import type { TranslatedDesign } from "./translator.js";

/**
 * Free-form parts (Phase 9, ADR-017) → SolidCraft commands. Every operation becomes one engine
 * feature on ONE body: the first creates it, the rest join, cut or intersect with it
 * (`operation` + `targets`), or shell, fillet or chamfer it. Sketch planes are given
 * explicitly in world coordinates ({origin, x_dir, y_dir}), so the extrusion direction is
 * x_dir × y_dir (verified on the engine, 2026-12-29). Every command is validated against the
 * installed engine's schema and the allowlist before it runs (CadSession.runBatch).
 */

type Outline = Extract<FormPartRecipe["operations"][number], { op: "extrude" }>["profile"];

const MODE = { add: "join", cut: "cut", intersect: "intersect" } as const;
const unit = (v: number[]) => {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
};

function drawOutline(o: Outline, emit: (c: EngineCommand) => void) {
  if (o.shape === "circle") {
    emit({ command: "sketch.circle.center", params: { center: o.center, diameter: 2 * o.radius } });
    return;
  }
  let cur = o.start;
  for (const s of o.segments) {
    emit(
      s.type === "line"
        ? { command: "sketch.line", params: { points: [cur, s.to] } }
        : {
            command: "sketch.arc.three_point",
            params: { start: cur, through: s.through, end: s.to },
          },
    );
    cur = s.to;
  }
}

const enginePlane = (p: PartPlane) => ({ origin: p.origin, x_dir: p.xDir, y_dir: p.yDir });

export function translateForm(
  component: ResolvedComponent,
  recipe: FormPartRecipe,
): TranslatedDesign {
  const bodyName = component.name.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 60) || component.id;
  const base = bodyName.replace(/[^A-Za-z0-9 _-]/g, "");
  const commands: EngineCommand[] = [];
  const emit = (c: EngineCommand) => commands.push(c);

  recipe.operations.forEach((o, i) => {
    const combine =
      i === 0
        ? { body_name: bodyName }
        : "mode" in o
          ? { operation: MODE[o.mode], targets: [bodyName] }
          : {};
    const sketch = (suffix = "") => `${base} op${i + 1}${suffix}`;
    switch (o.op) {
      case "box":
        emit({
          command: "solid.box",
          params: {
            length: o.size[0],
            width: o.size[1],
            height: o.size[2],
            corner: o.corner,
            ...combine,
          },
        });
        return;
      case "cylinder":
        emit({
          command: "solid.cylinder",
          params: {
            diameter: o.diameter,
            height: o.height,
            axis: o.axis,
            base: o.base,
            ...combine,
          },
        });
        return;
      case "sphere":
        emit({
          command: "solid.sphere",
          params: { center: o.center, diameter: o.diameter, ...combine },
        });
        return;
      case "cone":
        emit({
          command: "solid.cone",
          params: {
            base: o.base,
            axis: o.axis,
            diameter: o.diameter,
            top_diameter: o.topDiameter,
            height: o.height,
            ...combine,
          },
        });
        return;
      case "torus":
        emit({
          command: "solid.torus",
          params: { center: o.center, major: o.major, minor: o.minor, ...combine },
        });
        return;
      case "extrude":
        emit({ command: "sketch.create", params: { plane: enginePlane(o.plane), name: sketch() } });
        drawOutline(o.profile, emit);
        for (const h of o.holes ?? []) drawOutline(h, emit);
        emit({ command: "sketch.finish", params: {} });
        emit({
          command: "solid.extrude",
          params: {
            sketch: sketch(),
            distance: o.distance,
            ...(o.taper ? { taper: o.taper } : {}),
            ...combine,
          },
        });
        return;
      case "revolve":
        // The profile's x is the radius and y the height: a vertical plane through `center`,
        // turned about the sketch's own y axis (the vertical line through `center`).
        emit({
          command: "sketch.create",
          params: {
            plane: { origin: [o.center[0], o.center[1], 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] },
            name: sketch(),
          },
        });
        drawOutline(o.profile, emit);
        emit({ command: "sketch.finish", params: {} });
        emit({
          command: "solid.revolve",
          params: {
            sketch: sketch(),
            axis: { type: "sketch_axis", axis: "y" },
            angle: o.angle,
            ...combine,
          },
        });
        return;
      case "loft":
        o.sections.forEach((s, k) => {
          emit({
            command: "sketch.create",
            params: {
              plane: { origin: [0, 0, s.z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] },
              name: sketch(` s${k + 1}`),
            },
          });
          drawOutline(s.profile, emit);
          emit({ command: "sketch.finish", params: {} });
        });
        emit({
          command: "solid.loft",
          params: {
            sections: o.sections.map((_, k) => ({ sketch: sketch(` s${k + 1}`) })),
            ...combine,
          },
        });
        return;
      case "sweep": {
        const path = sketch(" path");
        const profile = sketch(" profile");
        emit({ command: "sketch.create", params: { plane: enginePlane(o.plane), name: path } });
        let cur = o.path.start;
        const ids: string[] = [];
        o.path.segments.forEach((s, k) => {
          const id = `p${k + 1}`;
          ids.push(id);
          emit(
            s.type === "line"
              ? { command: "sketch.line", params: { points: [cur, s.to], ids: [id] } }
              : {
                  command: "sketch.arc.three_point",
                  params: { start: cur, through: s.through, end: s.to, id },
                },
          );
          cur = s.to;
        });
        emit({ command: "sketch.finish", params: {} });
        // The bar's cross-section: a circle on the plane square to the path where it starts.
        const first = o.path.segments[0]!;
        let t2: [number, number];
        if (first.type === "line")
          t2 = [first.to[0] - o.path.start[0], first.to[1] - o.path.start[1]];
        else {
          const a = arc3(o.path.start, first.through, first.to)!;
          const s = Math.sign(a.sweep) || 1;
          t2 = [-Math.sin(a.a0) * s, Math.cos(a.a0) * s];
        }
        const ux = unit(o.plane.xDir);
        const uy = unit(o.plane.yDir);
        const tangent = unit([0, 1, 2].map((j) => ux[j]! * t2[0] + uy[j]! * t2[1]));
        const nrm = planeNormal(o.plane);
        // Profile plane: x along the path plane's normal, y = tangent × x, so x × y = tangent.
        const px = nrm;
        const py = [
          tangent[1]! * px[2]! - tangent[2]! * px[1]!,
          tangent[2]! * px[0]! - tangent[0]! * px[2]!,
          tangent[0]! * px[1]! - tangent[1]! * px[0]!,
        ];
        emit({
          command: "sketch.create",
          params: {
            plane: { origin: planePoint(o.plane, o.path.start), x_dir: px, y_dir: py },
            name: profile,
          },
        });
        emit({ command: "sketch.circle.center", params: { center: [0, 0], diameter: o.diameter } });
        emit({ command: "sketch.finish", params: {} });
        emit({
          command: "solid.sweep",
          params: { sketch: profile, path_sketch: path, path: ids, ...combine },
        });
        return;
      }
      case "shell":
        emit({
          command: "solid.shell",
          params: { faces: o.openFaces, thickness: o.thickness, direction: "inside" },
        });
        return;
      case "fillet":
        emit({
          command: "solid.fillet",
          params: { body: bodyName, edges: o.edges, radius: o.radius, tangent_chain: false },
        });
        return;
      case "chamfer":
        emit({
          command: "solid.chamfer",
          params: { body: bodyName, edges: o.edges, distance: o.distance, tangent_chain: false },
        });
        return;
    }
  });

  const env = formPartEnvelope(recipe);
  return {
    commands,
    commandGroups: commands.map(() => "body"),
    parameters: [],
    bodyName,
    expected: {
      bboxMin: env.min,
      bboxMax: env.max,
      volumeMm3: Number.NaN,
      bodyCount: 1,
      holes: [],
      freeForm: true,
    },
  };
}
