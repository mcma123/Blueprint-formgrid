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
 * engine tessellated it; nothing here alters dimensions. SolidCraft is Z-up, so the model is
 * rotated into three.js Y-up at render time only (ADR-006).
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

export interface ModelViewerProps {
  url: string;
  colors: ViewerColors;
  projection?: "perspective" | "orthographic";
  wireframe?: boolean;
  view?: ViewCommand;
  autoRotate?: boolean;
  selected?: string | null;
  onSelect?: (name: string | null) => void;
  showGizmo?: boolean;
  showGrid?: boolean;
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

function Model({
  url,
  colors,
  wireframe,
  selected,
  onSelect,
  onBounds,
}: {
  url: string;
  colors: ViewerColors;
  wireframe: boolean;
  selected: string | null;
  onSelect?: ((name: string | null) => void) | undefined;
  onBounds: (b: THREE.Box3) => void;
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

  useLayoutEffect(() => {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.wireframe = wireframe;
      mat.color.set(selected && bodyName(mesh) === selected ? colors.selected : colors.model);
    });
  }, [scene, wireframe, selected, colors.model, colors.selected]);

  const group = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    if (!group.current) return;
    group.current.updateMatrixWorld(true);
    onBounds(new THREE.Box3().setFromObject(group.current));
  }, [scene, onBounds]);

  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onSelect?.(bodyName(e.object));
  };

  return (
    <group ref={group} rotation={[-Math.PI / 2, 0, 0]}>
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
  const reduced = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const apply = (preset: ViewPreset) => {
    if (!bounds || bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius || 1;
    const dir = DIRS[preset].clone().normalize();
    const dist = radius * 3.2;
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.up.set(0, 1, 0);
    camera.near = Math.max(0.01, dist / 1000);
    camera.far = dist * 50;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      (camera as THREE.OrthographicCamera).zoom =
        Math.min(size.width, size.height) / (radius * 2.6);
    }
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.copy(center);
      controls.update();
    }
  };

  const last = useRef<string>("");
  useEffect(() => {
    if (!bounds) return;
    const key = `${projection}:${view?.nonce ?? "init"}:${bounds.min.toArray().join()}`;
    if (key === last.current) return;
    last.current = key;
    apply(view && view.preset !== "fit" ? view.preset : "iso");
    // `apply` reads the latest camera/controls; re-running only on these inputs is intended.
  }, [bounds, view?.nonce, projection, controls]);

  useFrame((_, dt) => {
    if (!autoRotate || reduced || !controls || !bounds) return;
    const c = controls.target;
    const offset = camera.position.clone().sub(c);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.18);
    camera.position.copy(c).add(offset);
    camera.lookAt(c);
  });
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

export function ModelViewer({
  url,
  colors,
  projection = "perspective",
  wireframe = false,
  view,
  autoRotate = false,
  selected = null,
  onSelect,
  showGizmo = true,
  showGrid = true,
  className,
  ariaLabel = "3D model viewport",
}: ModelViewerProps) {
  const boundsRef = useRef<THREE.Box3 | null>(null);
  const [bounds, setBounds] = useBoundsState(boundsRef);
  return (
    <div className={className} role="img" aria-label={ariaLabel}>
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
          onPointerMissed={() => onSelect?.(null)}
        >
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
              selected={selected}
              onSelect={onSelect}
              onBounds={setBounds}
            />
          </Suspense>
          {showGrid && (
            <Grid
              position={[0, -0.01, 0]}
              infiniteGrid
              cellSize={10}
              sectionSize={100}
              cellColor={colors.grid}
              sectionColor={colors.section}
              fadeDistance={1200}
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
): [THREE.Box3 | null, (b: THREE.Box3) => void] {
  const [b, setB] = useState<THREE.Box3 | null>(null);
  const set = useCallback(
    (next: THREE.Box3) => {
      if (ref.current && ref.current.equals(next)) return;
      ref.current = next;
      setB(next.clone());
    },
    [ref],
  );
  return [b, set];
}
