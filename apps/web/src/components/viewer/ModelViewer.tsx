import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
  GizmoHelper,
  GizmoViewcube,
  Grid,
  Line,
  OrbitControls,
  OrthographicCamera,
  PerspectiveCamera,
  useGLTF,
} from "@react-three/drei";
import * as THREE from "three";

/** The part of drei's OrbitControls the camera rig uses. */
interface OrbitControlsImpl {
  target: THREE.Vector3;
  update(): void;
}

/**
 * Three.js / R3F viewer for engine-exported GLB (ADR-005). Geometry is shown exactly as the
 * engine tessellated it; nothing here alters dimensions. SolidCraft is Z-up; its GLB root node
 * already carries the glTF Z-up → Y-up rotation and the mm → m scale, so the viewer adds no
 * transform of its own (ADR-006). Measurements are reported back in model (CAD) millimetres.
 */

export type ViewPreset = "front" | "back" | "left" | "right" | "top" | "bottom" | "iso";
export interface ViewCommand {
  preset: ViewPreset | "fit";
  /** Changes on every request so the same preset can be applied twice. */
  nonce: number;
}

export interface ViewerColors {
  background: string;
  model: string;
  edge: string;
  selected: string;
  grid: string;
  section: string;
}

/** A display clipping plane along a CAD axis, at a fraction of the part's extent. */
export interface SectionPlane {
  axis: "x" | "y" | "z";
  /** 0 … 1 across the model's bounding box. */
  at: number;
  flip: boolean;
}

export type MeasureMode = "off" | "distance" | "angle";
export type CadPoint = [number, number, number];

export interface ModelViewerProps {
  url: string;
  colors: ViewerColors;
  projection?: "perspective" | "orthographic";
  wireframe?: boolean;
  transparent?: boolean;
  view?: ViewCommand;
  autoRotate?: boolean;
  selected?: string | null;
  onSelect?: (name: string | null) => void;
  /** Body names hidden from view; `isolated` shows only that body. */
  hidden?: string[];
  isolated?: string | null;
  onBodies?: (names: string[]) => void;
  section?: SectionPlane | null;
  measureMode?: MeasureMode;
  measurePoints?: CadPoint[];
  onMeasurePoint?: (p: CadPoint) => void;
  showGizmo?: boolean;
  showGrid?: boolean;
  /**
   * Extra scene content drawn in the model's CAD frame (Phase 8 edit handles). Receives the
   * GLB's CAD → world matrix once the model has loaded.
   */
  overlay?: ((ctx: { cadToWorld: THREE.Matrix4 }) => ReactNode) | undefined;
  className?: string;
  ariaLabel?: string;
}

// Directions in three.js space (Y-up) for CAD views (Z-up, front looks along +Y).
const DIRS: Record<ViewPreset, THREE.Vector3> = {
  front: new THREE.Vector3(0, 0, 1),
  back: new THREE.Vector3(0, 0, -1),
  right: new THREE.Vector3(1, 0, 0),
  left: new THREE.Vector3(-1, 0, 0),
  top: new THREE.Vector3(0, 1, 0.0001),
  bottom: new THREE.Vector3(0, -1, 0.0001),
  iso: new THREE.Vector3(1, 0.8, 1).normalize(),
};

/**
 * CAD frame ↔ three.js world. The engine writes GLB vertices in CAD millimetres (Z-up) under a
 * root node that is scaled to metres and rotated −90° about X into glTF's Y-up. The
 * mapping is read from the loaded scene (the GLB root's world matrix), never assumed, so picks
 * are reported in true CAD millimetres whatever scale or axis convention the file carries.
 */
export const toCad = (cadToWorld: THREE.Matrix4, world: THREE.Vector3): CadPoint => {
  const p = world.clone().applyMatrix4(cadToWorld.clone().invert());
  return [p.x, p.y, p.z];
};
export const fromCad = (cadToWorld: THREE.Matrix4, p: CadPoint) =>
  new THREE.Vector3(...p).applyMatrix4(cadToWorld);

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const prefersReducedMotion = () =>
  typeof window !== "undefined" && Boolean(window.matchMedia?.(REDUCED_MOTION).matches);
/** Follows the OS / browser setting live, not only at mount. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const mq = window.matchMedia?.(REDUCED_MOTION);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

function Model({
  url,
  colors,
  wireframe,
  transparent,
  selected,
  hidden,
  isolated,
  clipping,
  onSelect,
  onBounds,
  onBodies,
  measuring,
  onPick,
}: {
  url: string;
  colors: ViewerColors;
  wireframe: boolean;
  transparent: boolean;
  selected: string | null;
  hidden: string[];
  isolated: string | null;
  clipping: THREE.Plane[];
  onSelect?: ((name: string | null) => void) | undefined;
  onBounds: (b: THREE.Box3, cadToWorld: THREE.Matrix4) => void;
  onBodies?: ((names: string[]) => void) | undefined;
  measuring: boolean;
  onPick: (p: THREE.Vector3) => void;
}) {
  const gltf = useGLTF(url);
  const scene = useMemo(() => {
    const root = gltf.scene.clone(true);
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.material = new THREE.MeshStandardMaterial({
        color: colors.model,
        metalness: 0.1,
        roughness: 0.65,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(mesh.geometry, 25),
        new THREE.LineBasicMaterial({ color: colors.edge }),
      );
      edges.name = "__edges";
      edges.raycast = () => undefined;
      mesh.add(edges);
    });
    return root;
  }, [gltf.scene, colors.model, colors.edge]);

  useEffect(() => {
    const names = new Set<string>();
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) names.add(bodyName(o));
    });
    onBodies?.([...names]);
  }, [scene, onBodies]);

  useLayoutEffect(() => {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const name = bodyName(mesh);
      mesh.visible = isolated ? name === isolated : !hidden.includes(name);
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.wireframe = wireframe;
      mat.transparent = transparent;
      mat.opacity = transparent ? 0.35 : 1;
      mat.depthWrite = !transparent;
      mat.clippingPlanes = clipping;
      mat.color.set(selected && name === selected ? colors.selected : colors.model);
      mat.needsUpdate = true;
      for (const c of mesh.children) {
        const line = c as THREE.LineSegments;
        if (line.isLineSegments) {
          (line.material as THREE.LineBasicMaterial).clippingPlanes = clipping;
          line.visible = !wireframe;
        }
      }
    });
  }, [
    scene,
    wireframe,
    transparent,
    selected,
    hidden,
    isolated,
    clipping,
    colors.model,
    colors.selected,
  ]);

  const group = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    if (!group.current) return;
    group.current.updateMatrixWorld(true);
    // The GLB's own root node (the engine's "design" node) defines the CAD frame.
    const frame = scene.children.length === 1 ? scene.children[0]! : scene;
    onBounds(new THREE.Box3().setFromObject(group.current), frame.matrixWorld.clone());
  }, [scene, onBounds]);

  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (measuring) onPick(e.point.clone());
    else onSelect?.(bodyName(e.object));
  };

  return (
    <group ref={group}>
      <primitive object={scene} onClick={click} />
    </group>
  );
}

/** The engine names GLB nodes after bodies; walk up to the first named node. */
function bodyName(o: THREE.Object3D): string {
  let cur: THREE.Object3D | null = o;
  while (cur) {
    if (cur.name && cur.name !== "__edges" && !/^mesh_?\d*$/i.test(cur.name)) return cur.name;
    cur = cur.parent;
  }
  return o.name || "Body";
}

function CameraRig({
  bounds,
  view,
  projection,
  autoRotate,
}: {
  bounds: THREE.Box3 | null;
  view?: ViewCommand | undefined;
  projection: "perspective" | "orthographic";
  autoRotate: boolean;
}) {
  const { camera, size } = useThree();
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const reduced = useReducedMotion();
  const anim = useRef<{
    from: THREE.Vector3;
    to: THREE.Vector3;
    targetFrom: THREE.Vector3;
    targetTo: THREE.Vector3;
    zoomFrom: number;
    zoomTo: number;
    t: number;
  } | null>(null);

  const apply = (preset: ViewPreset, animate: boolean) => {
    if (!bounds || bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius || 1;
    const dir = DIRS[preset].clone().normalize();
    const dist = radius * 3.2;
    const to = center.clone().addScaledVector(dir, dist);
    camera.near = Math.max(0.01, dist / 1000);
    camera.far = dist * 50;
    camera.up.set(0, 1, 0);
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera;
    const zoomTo = ortho ? Math.min(size.width, size.height) / (radius * 2.6) : 1;
    // Read the setting when the move starts: it is authoritative even if no change event fired.
    if (animate && !reduced && !prefersReducedMotion() && controls) {
      anim.current = {
        from: camera.position.clone(),
        to,
        targetFrom: controls.target.clone(),
        targetTo: center,
        zoomFrom: (camera as THREE.OrthographicCamera).zoom ?? 1,
        zoomTo,
        t: 0,
      };
      return;
    }
    camera.position.copy(to);
    if (ortho) (camera as THREE.OrthographicCamera).zoom = zoomTo;
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.copy(center);
      controls.update();
    }
  };

  // Frame the model once, on explicit view commands and on a projection change. A new revision
  // of the same part keeps the user's camera (§14.4: preserve the camera where possible).
  const framedFor = useRef<string>("");
  useEffect(() => {
    if (!bounds || !controls) return;
    const key = `${projection}:${view?.nonce ?? "init"}`;
    if (key === framedFor.current) return;
    const first = framedFor.current === "";
    framedFor.current = key;
    apply(view && view.preset !== "fit" ? view.preset : "iso", !first);
    // `apply` reads the latest camera/controls; re-running only on these inputs is intended.
  }, [bounds, view?.nonce, projection, controls]);

  useFrame((_, dt) => {
    const a = anim.current;
    // Development-only probe for the headless UI check (infrastructure/scripts/ui-snapshots.ts).
    if (import.meta.env.DEV)
      (window as { __fgCameraAnimating?: boolean }).__fgCameraAnimating = !!a;
    if (a && controls) {
      a.t = Math.min(1, a.t + dt / 0.45);
      const k = 1 - Math.pow(1 - a.t, 3);
      camera.position.lerpVectors(a.from, a.to, k);
      controls.target.lerpVectors(a.targetFrom, a.targetTo, k);
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        (camera as THREE.OrthographicCamera).zoom = a.zoomFrom + (a.zoomTo - a.zoomFrom) * k;
        camera.updateProjectionMatrix();
      }
      camera.lookAt(controls.target);
      controls.update();
      if (a.t >= 1) anim.current = null;
      return;
    }
    if (!autoRotate || reduced || !controls || !bounds) return;
    const c = controls.target;
    const offset = camera.position.clone().sub(c);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.18);
    camera.position.copy(c).add(offset);
    camera.lookAt(c);
  });
  return null;
}

/** Picked points (CAD mm) as markers and the segments between them. */
function MeasureMarks({
  points,
  color,
  radius,
  cadToWorld,
}: {
  points: CadPoint[];
  color: string;
  radius: number;
  cadToWorld: THREE.Matrix4 | null;
}) {
  if (!cadToWorld) return null;
  const world = points.map((p) => fromCad(cadToWorld, p));
  return (
    <group>
      {world.map((p, i) => (
        <mesh key={i} position={p} raycast={() => undefined} renderOrder={10}>
          <sphereGeometry args={[radius, 12, 12]} />
          <meshBasicMaterial color={color} depthTest={false} />
        </mesh>
      ))}
      {world.length > 1 && <Line points={world} color={color} lineWidth={2} depthTest={false} />}
    </group>
  );
}

function ClippingOn() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    gl.localClippingEnabled = true;
  }, [gl]);
  return null;
}

class ViewerErrorBoundary extends Component<
  { children: ReactNode; onError: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.onError : this.props.children;
  }
}

/** Clipping plane in three.js space for a CAD-axis section (X → x, Y → −z, Z → y). */
export function sectionPlane(section: SectionPlane, bounds: THREE.Box3): THREE.Plane {
  const axis = { x: 0, y: 2, z: 1 }[section.axis];
  const sign = section.axis === "y" ? -1 : 1;
  const min = bounds.min.getComponent(axis);
  const max = bounds.max.getComponent(axis);
  // The cut position along the CAD axis, then in three.js coordinates.
  const cadMin = sign > 0 ? min : -max;
  const cadMax = sign > 0 ? max : -min;
  const cadAt = cadMin + (cadMax - cadMin) * section.at;
  const threeAt = sign * cadAt;
  // Keep the material on the side where the CAD coordinate is below the cut (or above, flipped).
  const keepBelow = !section.flip;
  const normal = new THREE.Vector3().setComponent(axis, (keepBelow ? -1 : 1) * sign);
  // Plane: normal · p + constant = 0 at p = threeAt along the axis.
  return new THREE.Plane(normal, -normal.getComponent(axis) * threeAt);
}

export function ModelViewer({
  url,
  colors,
  projection = "perspective",
  wireframe = false,
  transparent = false,
  view,
  autoRotate = false,
  selected = null,
  onSelect,
  hidden = [],
  isolated = null,
  onBodies,
  section = null,
  measureMode = "off",
  measurePoints = [],
  onMeasurePoint,
  showGizmo = true,
  showGrid = true,
  overlay,
  className,
  ariaLabel = "3D model viewport",
}: ModelViewerProps) {
  const boundsRef = useRef<THREE.Box3 | null>(null);
  const [bounds, setBounds, frame] = useBoundsState(boundsRef);
  const clipping = useMemo(
    () => (section && bounds ? [sectionPlane(section, bounds)] : []),
    [section, bounds],
  );
  const markerRadius = bounds ? bounds.getBoundingSphere(new THREE.Sphere()).radius / 120 : 0.5;
  /** World units per CAD millimetre, read from the model (the engine exports in metres). */
  const mm = frame ? frame.getMaxScaleOnAxis() : 1;

  return (
    <div
      className={className}
      role="img"
      aria-label={ariaLabel}
      style={{ cursor: measureMode !== "off" ? "crosshair" : undefined }}
    >
      <ViewerErrorBoundary
        key={url}
        onError={
          <div
            className="flex h-full items-center justify-center p-6 text-center text-sm"
            style={{ color: colors.section }}
          >
            The model file could not be loaded. Its download link may have expired: reopen the
            revision to get a fresh one.
          </div>
        }
      >
        <Canvas
          dpr={[1, 2]}
          gl={{ antialias: true, preserveDrawingBuffer: false }}
          onPointerMissed={() => {
            if (measureMode === "off") onSelect?.(null);
          }}
        >
          <ClippingOn />
          <color attach="background" args={[colors.background]} />
          {projection === "perspective" ? (
            <PerspectiveCamera makeDefault fov={35} position={[200, 160, 200]} />
          ) : (
            <OrthographicCamera makeDefault position={[200, 160, 200]} zoom={2} />
          )}
          <ambientLight intensity={0.55} />
          <directionalLight position={[300, 500, 200]} intensity={1.6} />
          <directionalLight position={[-300, 200, -250]} intensity={0.5} />
          <Suspense fallback={null}>
            <Model
              url={url}
              colors={colors}
              wireframe={wireframe}
              transparent={transparent}
              selected={selected}
              hidden={hidden}
              isolated={isolated}
              clipping={clipping}
              onSelect={onSelect}
              onBounds={setBounds}
              onBodies={onBodies}
              measuring={measureMode !== "off"}
              onPick={(p) => frame && onMeasurePoint?.(toCad(frame, p))}
            />
          </Suspense>
          {overlay && frame && overlay({ cadToWorld: frame })}
          <MeasureMarks
            points={measurePoints}
            color={colors.selected}
            radius={markerRadius}
            cadToWorld={frame}
          />
          {showGrid && (
            <Grid
              position={[0, -0.01 * mm, 0]}
              infiniteGrid
              cellSize={10 * mm}
              sectionSize={100 * mm}
              cellColor={colors.grid}
              sectionColor={colors.section}
              fadeDistance={1200 * mm}
              cellThickness={0.6}
              sectionThickness={1}
            />
          )}
          <OrbitControls makeDefault enableDamping dampingFactor={0.12} />
          <CameraRig bounds={bounds} view={view} projection={projection} autoRotate={autoRotate} />
          {showGizmo && (
            <GizmoHelper alignment="top-right" margin={[64, 64]}>
              <GizmoViewcube
                color={colors.background}
                hoverColor={colors.selected}
                textColor={colors.section}
                strokeColor={colors.section}
                faces={["Right", "Left", "Top", "Bottom", "Front", "Back"]}
              />
            </GizmoHelper>
          )}
        </Canvas>
      </ViewerErrorBoundary>
    </div>
  );
}

function useBoundsState(
  ref: React.RefObject<THREE.Box3 | null>,
): [THREE.Box3 | null, (b: THREE.Box3, cadToWorld: THREE.Matrix4) => void, THREE.Matrix4 | null] {
  const [b, setB] = useState<THREE.Box3 | null>(null);
  const [frame, setFrame] = useState<THREE.Matrix4 | null>(null);
  const set = useCallback(
    (next: THREE.Box3, cadToWorld: THREE.Matrix4) => {
      setFrame((cur) => (cur && cur.equals(cadToWorld) ? cur : cadToWorld));
      if (ref.current && ref.current.equals(next)) return;
      ref.current = next;
      setB(next.clone());
    },
    [ref],
  );
  return [b, set, frame];
}

/** Distance (mm) between two CAD points, or the angle (degrees) at the middle of three. */
export function measureResult(points: CadPoint[], mode: MeasureMode): string | null {
  const v = points.map((p) => new THREE.Vector3(...p));
  if (mode === "distance" && v.length >= 2) {
    const d = v[1]!.clone().sub(v[0]!);
    return `${d.length().toFixed(3)} mm (ΔX ${d.x.toFixed(3)}, ΔY ${d.y.toFixed(3)}, ΔZ ${d.z.toFixed(3)})`;
  }
  if (mode === "angle" && v.length >= 3) {
    const a = v[0]!.clone().sub(v[1]!);
    const b = v[2]!.clone().sub(v[1]!);
    return `${THREE.MathUtils.radToDeg(a.angleTo(b)).toFixed(3)}°`;
  }
  return null;
}
