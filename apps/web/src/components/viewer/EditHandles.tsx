import { useMemo, useRef, useState } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html, Line } from "@react-three/drei";
import * as THREE from "three";
import type { CadPoint } from "./ModelViewer";

/**
 * On-canvas edit handles (Phase 8). Everything here is drawn in CAD millimetres inside a group
 * that carries the GLB's own CAD → world matrix, so a handle dragged 10 mm along X is 10 mm in
 * the model. The outline shows the pending size only: it is labelled as a preview and is never
 * treated as geometry. The engine rebuilds the real model when the edits are applied.
 */

export interface HandleAxis {
  key: string;
  label: string;
  axes: (0 | 1 | 2)[];
  valueMm: number;
  /** Current pending value (mm). */
  pendingMm: number;
  anchor: "min" | "center" | null;
}

export interface EditHandlesProps {
  cadToWorld: THREE.Matrix4;
  /** Measured box of the part, and the outline with pending edits (CAD mm). */
  box: { min: CadPoint; max: CadPoint };
  preview: { min: CadPoint; max: CadPoint; changed: boolean };
  axes: HandleAxis[];
  /** Assembly parts get move arrows. */
  movable: boolean;
  color: string;
  onSize: (key: string, mm: number, final: boolean) => void;
  onMove: (deltaMm: CadPoint, final: boolean) => void;
}

const DIR: THREE.Vector3[] = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
];
const AXIS_COLOR = ["#e5484d", "#30a46c", "#3e63dd"] as const;

interface Controls {
  enabled: boolean;
}

/** Drag along one CAD axis; reports the signed distance (mm) from where the drag started. */
function useAxisDrag(
  group: React.RefObject<THREE.Group | null>,
  dir: THREE.Vector3,
  onDrag: (deltaMm: number, final: boolean, fine: boolean) => void,
) {
  const controls = useThree((s) => s.controls) as unknown as Controls | null;
  const st = useRef<{ plane: THREE.Plane; t0: number; last: number } | null>(null);
  const local = (e: ThreeEvent<PointerEvent>) => {
    const inv = group.current!.matrixWorld.clone().invert();
    return e.ray.clone().applyMatrix4(inv);
  };
  const hit = (ray: THREE.Ray, plane: THREE.Plane) => {
    const p = new THREE.Vector3();
    return ray.intersectPlane(plane, p) ? p.dot(dir) : null;
  };
  return {
    onPointerDown: (e: ThreeEvent<PointerEvent>) => {
      if (!group.current) return;
      e.stopPropagation();
      (e.target as unknown as Element).setPointerCapture?.(e.pointerId);
      const ray = local(e);
      const point = e.point.clone().applyMatrix4(group.current.matrixWorld.clone().invert());
      // The drag plane contains the axis and faces the camera as much as it can.
      const n = dir.clone().cross(ray.direction.clone().cross(dir)).normalize();
      if (n.lengthSq() < 1e-12) return;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, point);
      const t0 = hit(ray, plane) ?? point.dot(dir);
      st.current = { plane, t0, last: 0 };
      if (controls) controls.enabled = false;
    },
    onPointerMove: (e: ThreeEvent<PointerEvent>) => {
      const s = st.current;
      if (!s) return;
      e.stopPropagation();
      const t = hit(local(e), s.plane);
      if (t === null) return;
      s.last = t - s.t0;
      onDrag(s.last, false, e.shiftKey);
    },
    onPointerUp: (e: ThreeEvent<PointerEvent>) => {
      const s = st.current;
      if (!s) return;
      e.stopPropagation();
      (e.target as unknown as Element).releasePointerCapture?.(e.pointerId);
      st.current = null;
      if (controls) controls.enabled = true;
      onDrag(s.last, true, e.shiftKey);
    },
  };
}

/**
 * Development-only probe for the headless UI check (infrastructure/scripts/ui-snapshots.ts):
 * each handle's position on the canvas, in CSS pixels from the canvas's top-left corner.
 */
function useScreenProbe(key: string) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ camera, size }) => {
    if (!import.meta.env.DEV || !ref.current) return;
    const v = ref.current.getWorldPosition(new THREE.Vector3()).project(camera);
    const w = window as { __fgHandles?: Record<string, [number, number]> };
    (w.__fgHandles ??= {})[key] = [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height];
  });
  return ref;
}

/** 1 mm steps, 0.1 mm with Shift held. */
const step = (v: number, fine: boolean) => {
  const g = fine ? 0.1 : 1;
  return Math.round(v / g) * g;
};

function SizeHandle({
  group,
  axis,
  at,
  radius,
  onSize,
}: {
  group: React.RefObject<THREE.Group | null>;
  axis: HandleAxis;
  at: THREE.Vector3;
  radius: number;
  onSize: EditHandlesProps["onSize"];
}) {
  const i = axis.axes[0]!;
  const start = useRef(axis.pendingMm);
  const [editing, setEditing] = useState(false);
  const probe = useScreenProbe(axis.key);
  const [text, setText] = useState("");
  const drag = useAxisDrag(group, DIR[i]!, (d, final, fine) => {
    const k = axis.anchor === "center" ? 2 : 1;
    const v = Math.max(0.1, step(start.current + d * k, fine));
    onSize(axis.key, +v.toFixed(3), final);
  });
  return (
    <group position={at}>
      <mesh
        ref={probe}
        renderOrder={20}
        onPointerDown={(e) => {
          start.current = axis.pendingMm;
          drag.onPointerDown(e);
        }}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.onPointerUp}
        onPointerOver={() => (document.body.style.cursor = "grab")}
        onPointerOut={() => (document.body.style.cursor = "")}
        userData={{ editHandle: axis.key }}
      >
        <sphereGeometry args={[radius, 16, 16]} />
        <meshBasicMaterial color={AXIS_COLOR[i]} depthTest={false} transparent opacity={0.9} />
      </mesh>
      <Html
        position={DIR[i]!.clone().multiplyScalar(radius * 2.2)}
        zIndexRange={[30, 20]}
        style={{ pointerEvents: "auto" }}
      >
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(text);
              if (Number.isFinite(v) && v > 0) onSize(axis.key, v, true);
              setEditing(false);
            }}
          >
            <input
              autoFocus
              aria-label={`${axis.label} in mm`}
              data-testid={`dim-input-${axis.key}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => setEditing(false)}
              onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
              className="data w-20 border border-[var(--ws-accent)] bg-[var(--ws-panel)] px-1 py-0.5 text-[11px] text-[var(--ws-text)]"
            />
          </form>
        ) : (
          <button
            data-testid={`dim-label-${axis.key}`}
            title="Click to type a value; drag the dot to resize (Shift for 0.1 mm)"
            onClick={() => {
              setText(String(+axis.pendingMm.toFixed(3)));
              setEditing(true);
            }}
            className="data whitespace-nowrap border border-[var(--ws-border)] bg-[var(--ws-panel)] px-1.5 py-0.5 text-[10.5px] text-[var(--ws-text)] hover:border-[var(--ws-accent)]"
          >
            {axis.label} {+axis.pendingMm.toFixed(2)} mm
            {Math.abs(axis.pendingMm - axis.valueMm) > 1e-9 && (
              <span className="text-[var(--ws-muted)]"> (was {+axis.valueMm.toFixed(2)})</span>
            )}
          </button>
        )}
      </Html>
    </group>
  );
}

function MoveArrow({
  group,
  axis,
  from,
  length,
  radius,
  onMove,
}: {
  group: React.RefObject<THREE.Group | null>;
  axis: 0 | 1 | 2;
  from: THREE.Vector3;
  length: number;
  radius: number;
  onMove: EditHandlesProps["onMove"];
}) {
  const dir = DIR[axis]!;
  const tip = from.clone().addScaledVector(dir, length);
  const probe = useScreenProbe(`move-${"xyz"[axis]}`);
  const drag = useAxisDrag(group, dir, (d, final, fine) => {
    const delta: CadPoint = [0, 0, 0];
    delta[axis] = step(d, fine);
    onMove(delta, final);
  });
  const quat = useMemo(
    () => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir),
    [dir],
  );
  return (
    <group>
      <Line points={[from, tip]} color={AXIS_COLOR[axis]} lineWidth={2} depthTest={false} />
      <mesh
        ref={probe}
        position={tip}
        quaternion={quat}
        renderOrder={20}
        onPointerDown={drag.onPointerDown}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.onPointerUp}
        onPointerOver={() => (document.body.style.cursor = "grab")}
        onPointerOut={() => (document.body.style.cursor = "")}
        userData={{ editHandle: `move-${"xyz"[axis]}` }}
      >
        <coneGeometry args={[radius * 1.4, radius * 4, 16]} />
        <meshBasicMaterial color={AXIS_COLOR[axis]} depthTest={false} />
      </mesh>
    </group>
  );
}

function boxEdges(min: CadPoint, max: CadPoint): THREE.Vector3[] {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const c = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ].map((p) => new THREE.Vector3(...p));
  const e = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  return e.map((i) => c[i]!);
}

export function EditHandles({
  cadToWorld,
  box,
  preview,
  axes,
  movable,
  color,
  onSize,
  onMove,
}: EditHandlesProps) {
  const group = useRef<THREE.Group>(null);
  const size = new THREE.Vector3(...preview.max).sub(new THREE.Vector3(...preview.min));
  const diag = Math.max(size.length(), 1);
  const radius = diag / 45;
  const center = new THREE.Vector3(...preview.min)
    .add(new THREE.Vector3(...preview.max))
    .multiplyScalar(0.5);
  return (
    <group ref={group} matrix={cadToWorld} matrixAutoUpdate={false}>
      {preview.changed && (
        <>
          <lineSegments raycast={() => undefined} renderOrder={15}>
            <bufferGeometry>
              <bufferAttribute
                attach="attributes-position"
                args={[
                  new Float32Array(boxEdges(preview.min, preview.max).flatMap((v) => v.toArray())),
                  3,
                ]}
              />
            </bufferGeometry>
            <lineDashedMaterial
              color={color}
              depthTest={false}
              dashSize={radius}
              gapSize={radius / 2}
            />
          </lineSegments>
          <Html
            position={[center.x, center.y, preview.max[2] + radius * 3]}
            center
            zIndexRange={[25, 15]}
            style={{ pointerEvents: "none" }}
          >
            <span
              data-testid="preview-label"
              className="label-tech whitespace-nowrap border border-[var(--ws-accent)] bg-[var(--ws-panel)] px-1.5 py-0.5 text-[9.5px] text-[var(--ws-accent)]"
            >
              Preview — not built
            </span>
          </Html>
        </>
      )}
      {!preview.changed && (
        <Line
          points={boxEdges(box.min, box.max)}
          segments
          color={color}
          lineWidth={1}
          depthTest={false}
          transparent
          opacity={0.5}
        />
      )}
      {axes
        .filter((a) => a.anchor !== null)
        .map((a) => {
          const i = a.axes[0]!;
          const at = center.clone().setComponent(i, preview.max[i]);
          return (
            <SizeHandle
              key={a.key}
              group={group}
              axis={a}
              at={at}
              radius={radius}
              onSize={onSize}
            />
          );
        })}
      {movable &&
        ([0, 1, 2] as const).map((i) => (
          <MoveArrow
            key={i}
            group={group}
            axis={i}
            from={center}
            length={diag * 0.35}
            radius={radius * 0.6}
            onMove={onMove}
          />
        ))}
    </group>
  );
}
