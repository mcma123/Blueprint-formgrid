import { useEffect, useMemo, useRef, useState } from "react";
import { Edges, Html, Line, TransformControls } from "@react-three/drei";
import * as THREE from "three";
import { flattenPath, outlinePoints, type FormOutline } from "@formgrid/design-schema";

/**
 * Free-form part preview (Phase 10): each pending operation drawn translucent in the CAD frame
 * (millimetres, Z-up) on top of the built model, labelled "Preview — not built". Additions are
 * blue, cuts red. The selected step gets a move gizmo; nothing here is engine geometry.
 */

type Op = Record<string, unknown> & { op: string };
type V3 = [number, number, number];

const AXIS: Record<string, V3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** Rotation taking three.js +Y (cylinders, cones) onto a CAD axis. */
function alongAxis(axis: string): THREE.Euler {
  if (axis === "X") return new THREE.Euler(0, 0, -Math.PI / 2);
  if (axis === "Y") return new THREE.Euler(0, 0, 0);
  return new THREE.Euler(Math.PI / 2, 0, 0);
}

function shapeOf(o: FormOutline, holes: FormOutline[] = []): THREE.Shape {
  const pts = outlinePoints(o, 0.05);
  const s = new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1])));
  for (const h of holes)
    s.holes.push(new THREE.Path(outlinePoints(h, 0.05).map((p) => new THREE.Vector2(p[0], p[1]))));
  return s;
}

/** Basis matrix of a sketch plane {origin, xDir, yDir}: local (u, v, w) → CAD. */
function planeMatrix(
  p: { origin: number[]; xDir: number[]; yDir: number[] },
  k: number,
): THREE.Matrix4 {
  const x = new THREE.Vector3(...(p.xDir as V3)).normalize();
  const y = new THREE.Vector3(...(p.yDir as V3)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  return new THREE.Matrix4()
    .makeBasis(x, y, z)
    .setPosition(new THREE.Vector3(...(p.origin.map((v) => v * k) as V3)));
}

/** Where the gizmo sits for an operation, and which field it moves (CAD mm). */
export function anchorOf(o: Op, k: number): { at: V3; field: string } | null {
  const v = (f: string) => ((o[f] as number[]) ?? [0, 0, 0]).map((x) => x * k) as V3;
  switch (o.op) {
    case "box":
      return { at: v("corner"), field: "corner" };
    case "cylinder":
    case "cone":
      return { at: v("base"), field: "base" };
    case "sphere":
    case "torus":
      return { at: v("center"), field: "center" };
    case "extrude":
    case "sweep":
      return {
        at: ((o.plane as { origin: number[] })?.origin ?? [0, 0, 0]).map((x) => x * k) as V3,
        field: "plane.origin",
      };
    case "revolve": {
      const c = (o.center as number[]) ?? [0, 0];
      return { at: [c[0]! * k, c[1]! * k, 0], field: "center" };
    }
    default:
      return null;
  }
}

function OpShape({ o, k, color }: { o: Op; k: number; color: string }) {
  const mat = (
    <meshBasicMaterial
      color={color}
      transparent
      opacity={0.18}
      depthWrite={false}
      side={THREE.DoubleSide}
    />
  );
  const n = (f: string) => (o[f] as number) * k;
  const p3 = (f: string) => ((o[f] as number[]) ?? [0, 0, 0]).map((x) => x * k) as V3;
  const geometry = useMemo(() => {
    try {
      if (o.op === "extrude") {
        const pl = o.plane as { origin: number[]; xDir: number[]; yDir: number[] };
        const prof = scaleOutline(o.profile as FormOutline, k);
        const g = new THREE.ExtrudeGeometry(
          shapeOf(
            prof,
            ((o.holes as FormOutline[]) ?? []).map((h) => scaleOutline(h, k)),
          ),
          { depth: n("distance"), bevelEnabled: false },
        );
        g.applyMatrix4(planeMatrix(pl, k));
        return g;
      }
      if (o.op === "revolve") {
        const prof = outlinePoints(scaleOutline(o.profile as FormOutline, k), 0.05);
        const g = new THREE.LatheGeometry(
          [...prof, prof[0]!].map((p) => new THREE.Vector2(Math.max(0, p[0]), p[1])),
          64,
          0,
          (((o.angle as number) ?? 360) * Math.PI) / 180,
        );
        g.rotateX(Math.PI / 2);
        const c = (o.center as number[]) ?? [0, 0];
        g.translate(c[0]! * k, c[1]! * k, 0);
        return g;
      }
    } catch {
      return null;
    }
    return null;
  }, [JSON.stringify(o), k]);
  switch (o.op) {
    case "box": {
      const c = p3("corner");
      const s = p3("size");
      return (
        <mesh position={[c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2]}>
          <boxGeometry args={s} />
          {mat}
          <Edges color={color} />
        </mesh>
      );
    }
    case "cylinder":
    case "cone": {
      const b = p3("base");
      const a = AXIS[(o.axis as string) ?? "Z"]!;
      const h = n("height");
      const r0 = n("diameter") / 2;
      const r1 = o.op === "cone" ? ((o.topDiameter as number) ?? 0) * k * 0.5 : r0;
      return (
        <mesh
          position={[b[0] + (a[0] * h) / 2, b[1] + (a[1] * h) / 2, b[2] + (a[2] * h) / 2]}
          rotation={alongAxis((o.axis as string) ?? "Z")}
        >
          <cylinderGeometry args={[r1, r0, h, 48]} />
          {mat}
          <Edges color={color} threshold={30} />
        </mesh>
      );
    }
    case "sphere":
      return (
        <mesh position={p3("center")}>
          <sphereGeometry args={[n("diameter") / 2, 32, 16]} />
          {mat}
        </mesh>
      );
    case "torus":
      return (
        <mesh position={p3("center")}>
          <torusGeometry args={[n("major"), n("minor"), 16, 64]} />
          {mat}
        </mesh>
      );
    case "extrude":
    case "revolve":
      return geometry ? (
        <mesh geometry={geometry}>
          {mat}
          <Edges color={color} threshold={30} />
        </mesh>
      ) : null;
    case "loft":
      return (
        <group>
          {((o.sections as { z: number; profile: FormOutline }[]) ?? []).map((s, i) => {
            const pts = outlinePoints(scaleOutline(s.profile, k), 0.05);
            return (
              <Line
                key={i}
                points={[...pts, pts[0]!].map((p) => [p[0], p[1], s.z * k] as V3)}
                color={color}
                lineWidth={2}
              />
            );
          })}
        </group>
      );
    case "sweep": {
      const pl = o.plane as { origin: number[]; xDir: number[]; yDir: number[] };
      const m = planeMatrix(pl, k);
      const pts = flattenPath(scalePath(o.path as never, k), 0.05).map(
        (p) => new THREE.Vector3(p[0], p[1], 0).applyMatrix4(m).toArray() as V3,
      );
      return <Line points={pts} color={color} lineWidth={Math.max(2, n("diameter") / 4)} />;
    }
    case "shell":
    case "fillet":
    case "chamfer":
      return (
        <group>
          {(((o.op === "shell" ? o.openFaces : o.edges) as number[][]) ?? []).map((p, i) => (
            <mesh key={i} position={p.map((x) => x * k) as V3}>
              <sphereGeometry args={[1.5, 12, 8]} />
              <meshBasicMaterial color={color} />
            </mesh>
          ))}
        </group>
      );
    default:
      return null;
  }
}

function scaleOutline(o: FormOutline, k: number): FormOutline {
  if (k === 1) return o;
  return o.shape === "circle"
    ? { ...o, center: [o.center[0] * k, o.center[1] * k], radius: o.radius * k }
    : (scalePath(o, k) as FormOutline);
}
function scalePath<
  P extends { start: number[]; segments: { type: string; to: number[]; through?: number[] }[] },
>(p: P, k: number): P {
  if (k === 1) return p;
  const s = (q: number[]) => q.map((v) => v * k);
  return {
    ...p,
    start: s(p.start),
    segments: p.segments.map((g) => ({
      ...g,
      to: s(g.to),
      ...(g.through ? { through: s(g.through) } : {}),
    })),
  };
}

export function FormPreview({
  cadToWorld,
  operations,
  mmPerUnit,
  selected,
  onMove,
}: {
  cadToWorld: THREE.Matrix4;
  operations: Op[];
  mmPerUnit: number;
  selected: number | null;
  /** The selected step's anchor dragged to a new point (CAD mm); `final` on release. */
  onMove: (index: number, field: string, atMm: V3, final: boolean) => void;
}) {
  const group = useRef<THREE.Group>(null);
  useEffect(() => {
    if (!group.current) return;
    group.current.matrixAutoUpdate = false;
    group.current.matrix.copy(cadToWorld);
    group.current.updateMatrixWorld(true);
  }, [cadToWorld]);
  const [handle, setHandle] = useState<THREE.Object3D | null>(null);
  const sel = selected !== null ? operations[selected] : undefined;
  const anchor = sel ? anchorOf(sel, mmPerUnit) : null;
  return (
    <>
      <group ref={group}>
        {operations.map((o, i) => (
          <group key={i} visible={selected === null || selected === i || i === 0}>
            <OpShape
              o={o}
              k={mmPerUnit}
              color={o.mode === "cut" ? "#dc2626" : o.mode === "intersect" ? "#9333ea" : "#2563eb"}
            />
          </group>
        ))}
        {anchor && selected !== null && (
          <>
            <object3D ref={setHandle} position={anchor.at} />
            <Html position={anchor.at} center style={{ pointerEvents: "none" }}>
              <span className="label-tech whitespace-nowrap bg-white/80 px-1 text-[9px] text-[#2563eb]">
                Preview — not built · step {selected + 1}
              </span>
            </Html>
          </>
        )}
      </group>
      {/* The gizmo lives outside the mm→m scaled group, or it would be drawn 1000× too small;
        it still moves the handle, whose parent is the CAD frame. */}
      {anchor && selected !== null && handle && (
        <TransformControls
          object={handle}
          mode="translate"
          translationSnap={1}
          size={0.8}
          onObjectChange={() => {
            const p = handle.position;
            onMove(
              selected,
              anchor.field,
              [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)],
              false,
            );
          }}
          onMouseUp={() => {
            const p = handle.position;
            onMove(
              selected,
              anchor.field,
              [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)],
              true,
            );
          }}
        />
      )}
    </>
  );
}
