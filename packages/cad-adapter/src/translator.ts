import {
  PARAMETER_GROUP,
  type FeatureGroup,
  type MechanicalRecipe,
  type ResolvedComponent,
} from "@formgrid/design-schema";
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
    case "box": {
      const L = P("length", recipe.length);
      const W = P("width", recipe.width);
      const H = P("height", recipe.height);
      emit({
        command: "solid.box",
        params: { length: L, width: W, height: H, corner: [0, 0, 0], body_name: bodyName },
      });
      const boxCut = recipe.cornerRadius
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
