import {
  PARAMETER_GROUP,
  type FeatureGroup,
  type MechanicalRecipe,
  type ResolvedComponent,
} from "@formgrid/design-schema";
import { CadError } from "./errors.js";
import { translateForm } from "./formTranslator.js";
import type { EngineCommand } from "./schemas.js";

/**
 * Deterministic translator: a resolved recipe → SolidCraft commands (ADR-002 §4).
 *
 * The LLM never writes engine commands. Every dimension becomes a named engine parameter
 * (`<component>_<key>`), and every position is an expression of those parameters, so a later
 * parameter change moves holes and slots with the walls (Phase 0 risk R6).
 */

export interface TranslatedDesign {
  commands: EngineCommand[];
  /** Feature group of each command (parallel to `commands`), so a group can be added or removed. */
  commandGroups: FeatureGroup[];
  /** Engine parameter name → spec key and value (mm), for the properties panel and later edits. */
  parameters: { name: string; key: string; valueMm: number; group: FeatureGroup }[];
  bodyName: string;
  /** What deterministic validation must measure afterwards (§13). */
  expected: {
    bboxMin: [number, number, number];
    bboxMax: [number, number, number];
    volumeMm3: number;
    bodyCount: 1;
    /** Vertical holes the part must have: centre (x, y) and diameter, mm. */
    holes: { x: number; y: number; diameter: number }[];
    /**
     * Free-form parts (Phase 9): the bbox is the envelope of what was ADDED (the part must lie
     * within it) and there is no analytic volume (it must be positive).
     */
    freeForm?: true;
  };
}

const fmt = (n: number) => `${+n.toFixed(6)} mm`;

/**
 * Rounds the four vertical edges of a box standing on the origin (Phase 4, engine fillet). Edges
 * are picked by a point at mid-height on each. Returns the exact volume removed:
 * 4 × (r² − πr²/4) × h = (4 − π) r² h.
 */
function roundVerticalEdges(
  length: number,
  width: number,
  height: number,
  radiusParam: string,
  radius: number,
  bodyName: string,
  emit: (c: EngineCommand) => void,
): number {
  const z = height / 2;
  emit({
    command: "solid.fillet",
    params: {
      body: bodyName,
      edges: [
        [0, 0, z],
        [length, 0, z],
        [length, width, z],
        [0, width, z],
      ],
      radius: radiusParam,
      tangent_chain: false,
    },
  });
  return (4 - Math.PI) * radius * radius * height;
}

/** Bevels the four vertical edges (engine chamfer, equal distance). Volume removed: 4 × c²/2 × h. */
function bevelVerticalEdges(
  length: number,
  width: number,
  height: number,
  sizeParam: string,
  size: number,
  bodyName: string,
  emit: (c: EngineCommand) => void,
): number {
  const z = height / 2;
  emit({
    command: "solid.chamfer",
    params: {
      body: bodyName,
      edges: [
        [0, 0, z],
        [length, 0, z],
        [length, width, z],
        [0, width, z],
      ],
      distance: sizeParam,
      tangent_chain: false,
    },
  });
  return 2 * size * size * height;
}

function paramName(componentId: string, key: string): string {
  return `${componentId.replace(/[^A-Za-z0-9_]/g, "_")}_${key}`;
}

export function translateComponent(component: ResolvedComponent): TranslatedDesign {
  const { recipe } = component;
  const bodyName = component.name.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 60) || component.id;
  const parameters: TranslatedDesign["parameters"] = [];
  const commands: EngineCommand[] = [];
  const commandGroups: FeatureGroup[] = [];
  let group: FeatureGroup = "body";
  const emit = (c: EngineCommand) => {
    commands.push(c);
    commandGroups.push(group);
  };
  const holes: { x: number; y: number; diameter: number }[] = [];
  const P = (key: string, valueMm: number): string => {
    const name = paramName(component.id, key);
    group = PARAMETER_GROUP[key] ?? group;
    parameters.push({ name, key, valueMm, group });
    emit({ command: "parameters.add", params: { name, expression: fmt(valueMm) } });
    return name;
  };

  switch (recipe.type) {
    case "form":
      return translateForm(component, recipe);
    case "box": {
      const L = P("length", recipe.length);
      const W = P("width", recipe.width);
      const H = P("height", recipe.height);
      emit({
        command: "solid.box",
        params: { length: L, width: W, height: H, corner: [0, 0, 0], body_name: bodyName },
      });
      const boxCut = recipe.chamferSize
        ? bevelVerticalEdges(
            recipe.length,
            recipe.width,
            recipe.height,
            P("chamferSize", recipe.chamferSize),
            recipe.chamferSize,
            bodyName,
            emit,
          )
        : recipe.cornerRadius
          ? roundVerticalEdges(
              recipe.length,
              recipe.width,
              recipe.height,
              P("cornerRadius", recipe.cornerRadius),
              recipe.cornerRadius,
              bodyName,
              emit,
            )
          : 0;
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [0, 0, 0],
          bboxMax: [recipe.length, recipe.width, recipe.height],
          volumeMm3: recipe.length * recipe.width * recipe.height - boxCut,
          bodyCount: 1,
          holes,
        },
      };
    }

    case "cylinder": {
      const D = P("diameter", recipe.diameter);
      const H = P("height", recipe.height);
      emit({
        command: "solid.cylinder",
        params: { diameter: D, height: H, axis: "Z", base: [0, 0, 0], body_name: bodyName },
      });
      const r = recipe.diameter / 2;
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [-r, -r, 0],
          bboxMax: [r, r, recipe.height],
          volumeMm3: Math.PI * r * r * recipe.height,
          bodyCount: 1,
          holes,
        },
      };
    }

    case "plate": {
      const L = P("length", recipe.length);
      const W = P("width", recipe.width);
      const T = P("thickness", recipe.thickness);
      emit({
        command: "solid.box",
        params: { length: L, width: W, height: T, corner: [0, 0, 0], body_name: bodyName },
      });
      let volume = recipe.length * recipe.width * recipe.thickness;
      if (recipe.chamferSize)
        volume -= bevelVerticalEdges(
          recipe.length,
          recipe.width,
          recipe.thickness,
          P("chamferSize", recipe.chamferSize),
          recipe.chamferSize,
          bodyName,
          emit,
        );
      if (recipe.cornerRadius)
        volume -= roundVerticalEdges(
          recipe.length,
          recipe.width,
          recipe.thickness,
          P("cornerRadius", recipe.cornerRadius),
          recipe.cornerRadius,
          bodyName,
          emit,
        );
      if (recipe.mountingHoles) {
        volume -= addHoles(recipe.mountingHoles, L, W, T, recipe.thickness);
      }
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [0, 0, 0],
          bboxMax: [recipe.length, recipe.width, recipe.thickness],
          volumeMm3: volume,
          bodyCount: 1,
          holes,
        },
      };
    }

    case "bentRod": {
      // Sweep (Phase 4): a circle on XY swept along line–arc–line drawn on the XZ plane (whose
      // vertical axis is world −Z, so heights are negative). Exact volume: π d²/4 × path length.
      const r = recipe;
      const base = bodyName.replace(/[^A-Za-z0-9 _-]/g, "");
      const k = r.bendRadius / Math.SQRT2;
      const pathSketch = `${base} path`;
      const profileSketch = `${base} profile`;
      emit({ command: "sketch.create", params: { plane: "XZ", name: pathSketch } });
      emit({
        command: "sketch.line",
        params: {
          points: [
            [0, 0],
            [0, -(r.leg1 - r.bendRadius)],
          ],
          ids: ["p1"],
        },
      });
      emit({
        command: "sketch.arc.three_point",
        params: {
          start: [0, -(r.leg1 - r.bendRadius)],
          through: [r.bendRadius - k, -(r.leg1 - r.bendRadius) - k],
          end: [r.bendRadius, -r.leg1],
          id: "p2",
        },
      });
      emit({
        command: "sketch.line",
        params: {
          points: [
            [r.bendRadius, -r.leg1],
            [r.leg2, -r.leg1],
          ],
          ids: ["p3"],
        },
      });
      emit({ command: "sketch.finish", params: {} });
      emit({ command: "sketch.create", params: { plane: "XY", name: profileSketch } });
      emit({ command: "sketch.circle.center", params: { center: [0, 0], diameter: r.diameter } });
      emit({ command: "sketch.finish", params: {} });
      emit({
        command: "solid.sweep",
        params: {
          sketch: profileSketch,
          path_sketch: pathSketch,
          path: ["p1", "p2", "p3"],
          body_name: bodyName,
        },
      });
      const len = r.leg1 - r.bendRadius + (Math.PI * r.bendRadius) / 2 + (r.leg2 - r.bendRadius);
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [-r.diameter / 2, -r.diameter / 2, 0],
          bboxMax: [r.leg2, r.diameter / 2, r.leg1 + r.diameter / 2],
          volumeMm3: ((Math.PI * r.diameter * r.diameter) / 4) * len,
          bodyCount: 1,
          holes,
        },
      };
    }

    case "imported":
      // Imported parts are built from their source file (pipeline.buildFromSpec), never translated.
      throw new CadError(
        "UNSUPPORTED_FORMAT",
        "an imported part is built from its source file, not from commands",
      );

    case "taper": {
      // Loft (Phase 4): bottom and top rectangles on XY planes, joined by a ruled loft.
      // Exact volume of the prismatoid: h/6 × (A1 + A2 + 4·Am).
      const base = bodyName.replace(/[^A-Za-z0-9 _-]/g, "");
      const r = recipe;
      emit({ command: "sketch.create", params: { plane: "XY", name: `${base} bottom` } });
      emit({
        command: "sketch.rectangle.center",
        params: { center: [0, 0], corner: [r.bottomLength / 2, r.bottomWidth / 2] },
      });
      emit({ command: "sketch.finish", params: {} });
      emit({
        command: "sketch.create",
        params: { plane: "XY", offset: r.height, name: `${base} top` },
      });
      emit({
        command: "sketch.rectangle.center",
        params: { center: [0, 0], corner: [r.topLength / 2, r.topWidth / 2] },
      });
      emit({ command: "sketch.finish", params: {} });
      emit({
        command: "solid.loft",
        params: {
          sections: [{ sketch: `${base} bottom` }, { sketch: `${base} top` }],
          body_name: bodyName,
        },
      });
      const A1 = r.bottomLength * r.bottomWidth;
      const A2 = r.topLength * r.topWidth;
      const Am = ((r.bottomLength + r.topLength) / 2) * ((r.bottomWidth + r.topWidth) / 2);
      const hl = Math.max(r.bottomLength, r.topLength) / 2;
      const hw = Math.max(r.bottomWidth, r.topWidth) / 2;
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [-hl, -hw, 0],
          bboxMax: [hl, hw, r.height],
          volumeMm3: (r.height / 6) * (A1 + A2 + 4 * Am),
          bodyCount: 1,
          holes,
        },
      };
    }

    case "shaft": {
      // Revolve (Phase 4): a closed half-profile on the XZ plane turned 360° about Z. The
      // sketch's vertical axis maps to world −Z, so heights are drawn negative (verified).
      const pts: [number, number][] = [[0, 0]];
      let z = 0;
      for (const st of recipe.steps) {
        pts.push([st.diameter / 2, -z]);
        z += st.length;
        pts.push([st.diameter / 2, -z]);
      }
      pts.push([0, -z]);
      const sketch = `${bodyName} profile`.replace(/[^A-Za-z0-9 _-]/g, "");
      emit({ command: "sketch.create", params: { plane: "XZ", name: sketch } });
      emit({ command: "sketch.line", params: { points: pts, closed: true } });
      emit({ command: "sketch.finish", params: {} });
      emit({
        command: "solid.revolve",
        params: { sketch, axis: { type: "world", axis: "Z" }, angle: 360, body_name: bodyName },
      });
      const rMax = Math.max(...recipe.steps.map((s) => s.diameter / 2));
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [-rMax, -rMax, 0],
          bboxMax: [rMax, rMax, z],
          volumeMm3: recipe.steps.reduce(
            (a, s) => a + Math.PI * (s.diameter / 2) ** 2 * s.length,
            0,
          ),
          bodyCount: 1,
          holes,
        },
      };
    }

    case "tube": {
      // Boolean (Phase 4): an outer cylinder minus a coaxial bore cylinder (engine solid.combine cut).
      const OD = P("outerDiameter", recipe.outerDiameter);
      const ID = P("innerDiameter", recipe.innerDiameter);
      const H = P("height", recipe.height);
      const bore = `${bodyName} bore`;
      emit({
        command: "solid.cylinder",
        params: { diameter: OD, height: H, axis: "Z", base: [0, 0, 0], body_name: bodyName },
      });
      emit({
        command: "solid.cylinder",
        params: { diameter: ID, height: H, axis: "Z", base: [0, 0, 0], body_name: bore },
      });
      emit({
        command: "solid.combine",
        params: { target: bodyName, tools: bore, operation: "cut" },
      });
      const R = recipe.outerDiameter / 2;
      const r = recipe.innerDiameter / 2;
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [-R, -R, 0],
          bboxMax: [R, R, recipe.height],
          volumeMm3: Math.PI * (R * R - r * r) * recipe.height,
          bodyCount: 1,
          holes,
        },
      };
    }

    case "enclosure": {
      const { length, width, height, wallThickness: t } = recipe;
      const L = P("length", length);
      const W = P("width", width);
      const H = P("height", height);
      const T = P("wallThickness", t);
      group = "body";
      emit({
        command: "solid.box",
        params: { length: L, width: W, height: H, corner: [0, 0, 0], body_name: bodyName },
      });
      // Open the top face (picked by a point on it) and hollow inwards by the wall thickness.
      group = "shell";
      emit({
        command: "solid.shell",
        params: { faces: [[length / 2, width / 2, height]], thickness: T, direction: "inside" },
      });
      let volume = length * width * height - (length - 2 * t) * (width - 2 * t) * (height - t);
      if (recipe.mountingHoles) {
        volume -= addHoles(recipe.mountingHoles, L, W, T, t);
      }
      if (recipe.ventilation) {
        const v = recipe.ventilation;
        const SW = P("ventSlotWidth", v.slotWidth);
        const SH = P("ventSlotHeight", v.slotHeight);
        const z0 = `${T} + (${H} - ${T} - ${SH}) / 2`;
        for (let i = 0; i < v.slotCount; i++) {
          const x = `${L} / 2 - ${2 * v.slotCount - 1} * ${SW} / 2 + ${2 * i} * ${SW}`;
          for (const y of ["-1 mm", `${W} - ${T} - 1 mm`]) {
            emit({
              command: "solid.box",
              params: {
                length: SW,
                width: `${T} + 2 mm`,
                height: SH,
                corner: [x, y, z0],
                operation: "cut",
                targets: [bodyName],
              },
            });
          }
        }
        volume -= 2 * v.slotCount * v.slotWidth * v.slotHeight * t;
      }
      return {
        commands,
        commandGroups,
        parameters,
        bodyName,
        expected: {
          bboxMin: [0, 0, 0],
          bboxMax: [length, width, height],
          volumeMm3: volume,
          bodyCount: 1,
          holes,
        },
      };
    }
  }

  // Shared 4-hole rectangular pattern, centred on the part, drilled down from z = floorTop through the floor.
  function addHoles(
    h: { diameter: number; spacingX: number; spacingY: number },
    Lp: string,
    Wp: string,
    floorTop: string,
    depthMm: number,
  ): number {
    const D = P("holeDiameter", h.diameter);
    const SX = P("holeSpacingX", h.spacingX);
    const SY = P("holeSpacingY", h.spacingY);
    for (const sx of ["-", "+"]) {
      for (const sy of ["-", "+"]) {
        emit({
          command: "solid.hole",
          params: {
            position: [`${Lp} / 2 ${sx} ${SX} / 2`, `${Wp} / 2 ${sy} ${SY} / 2`, floorTop],
            diameter: D,
          },
        });
      }
    }
    const cx = "length" in recipe ? recipe.length / 2 : 0;
    const cy = "width" in recipe ? recipe.width / 2 : 0;
    for (const dx of [-1, 1]) {
      for (const dy of [-1, 1]) {
        holes.push({
          x: cx + (dx * h.spacingX) / 2,
          y: cy + (dy * h.spacingY) / 2,
          diameter: h.diameter,
        });
      }
    }
    return 4 * Math.PI * (h.diameter / 2) ** 2 * depthMm;
  }
}

export type { MechanicalRecipe };
