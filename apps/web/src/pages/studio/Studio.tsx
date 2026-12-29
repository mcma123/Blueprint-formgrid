import { applyComponentEdits, isFormBuilding, toMillimetres } from "@formgrid/design-schema";
import { FormPreview } from "../../components/viewer/FormPreview";
import { FormPartEditor, type Op, type PickField } from "./FormPartEditor";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { Group, Panel, Separator, type PanelImperativeHandle } from "react-resizable-panels";
import {
  ArrowLeft,
  Box,
  Eye,
  EyeOff,
  Expand,
  Grid3x3,
  Layers,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PencilRuler,
  Ruler,
  Scan,
  Scissors,
  Shrink,
  Users,
} from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Wordmark } from "../../components/brand/Wordmark";
import { Tabs } from "../../components/ui/Tabs";
import {
  measureResult,
  ModelViewer,
  type CadPoint,
  type MeasureMode,
  type SectionPlane,
  type ViewCommand,
  type ViewPreset,
  type ViewerColors,
} from "../../components/viewer/ModelViewer";
import type { ComponentEdit } from "@formgrid/design-schema";
import { EditHandles } from "../../components/viewer/EditHandles";
import { CATEGORY_LABEL } from "../../lib/format";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import { ChatPanel } from "./ChatPanel";
import { ParametersPanel } from "./ParametersPanel";
import { BriefPanel } from "./BriefPanel";
import { PropertiesPanel } from "./PropertiesPanel";
import { BottomPanel, type BottomTab } from "./BottomPanel";
import { DrawingView } from "./DrawingView";
import { HistoryView } from "./HistoryView";
import { ShareDialog } from "./ShareDialog";
import { ReviewsPanel } from "./ReviewsPanel";
import { ValidationView } from "./ValidationView";
import { ArchitectureView } from "./ArchitectureView";
import { BuildingForm } from "./BuildingForm";
import { FormElementsPanel } from "./FormElementsPanel";
import { BuildingProperties } from "./BuildingProperties";
import { BomView } from "./BomView";
import { AssemblyView } from "./AssemblyView";
import { useSignedUrl } from "./useDownload";
import { useEditHistory } from "./useEditHistory";
import { ApplyBar } from "./ApplyBar";
import { PartEditPanel } from "./PartEditPanel";
import {
  componentForBody,
  describeEdit,
  editTargetFor,
  mergeEdit,
  parseSpec,
  previewBox,
  previewSpec,
} from "./canvasModel";
import { flattenRecipe, resolveMechanicalComponents } from "@formgrid/design-schema";
import type { StoredSpec } from "./types";

type Theme = "dark" | "light" | "blueprint";
type Mode =
  | "design"
  | "model"
  | "assembly"
  | "blueprint"
  | "architecture"
  | "parts"
  | "validation"
  | "history";
type LeftTab = "chat" | "parameters" | "brief";

/** Modes per project type (§5.4): only modes that do something for this project are shown. */
const MODES: Record<string, { id: Mode; label: string }[]> = {
  default: [
    { id: "design", label: "AI Design" },
    { id: "model", label: "3D Model" },
    { id: "blueprint", label: "2D Blueprint" },
    { id: "parts", label: "Parts" },
    { id: "validation", label: "Validation" },
    { id: "history", label: "History" },
  ],
  // Buildings (Phase 3): IFC-derived plans/elevations/section replace the part drawing.
  architectural: [
    { id: "design", label: "AI Design" },
    { id: "architecture", label: "Architecture" },
    { id: "model", label: "3D Model" },
    { id: "parts", label: "Quantities" },
    { id: "validation", label: "Validation" },
    { id: "history", label: "History" },
  ],
};

const VIEWER_COLORS: Record<Theme, ViewerColors> = {
  dark: {
    background: "#141619",
    model: "#b8c4d2",
    edge: "#0b0d10",
    selected: "#72b2f8",
    grid: "#24292f",
    section: "#3a424d",
  },
  light: {
    background: "#fbfcfd",
    model: "#a7b4c3",
    edge: "#1c1f24",
    selected: "#2563eb",
    grid: "#e3e9ef",
    section: "#c6d2de",
  },
  blueprint: {
    background: "#0f4a87",
    model: "#0f4a87",
    edge: "#eaf4ff",
    selected: "#ffffff",
    grid: "#245c96",
    section: "#4f86c4",
  },
};

const NO_EDITS: ComponentEdit[] = [];

export function Studio() {
  const { projectId: rawId } = useParams();
  const projectId = rawId as Id<"projects">;
  const project = useQuery(api.projects.get, { projectId });
  const [shareOpen, setShareOpen] = useState(false);
  const canEdit = project ? project.role === "owner" || project.role === "editor" : false;
  const viewer = useQuery(api.users.viewer);
  const revisions = useQuery(api.revisions.listForProject, { projectId });
  const jobs = useQuery(api.designJobs.listForProject, { projectId });
  const spec = useQuery(api.specifications.current, { projectId });
  const setThemePref = useMutation(api.users.setWorkspaceTheme);

  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    if (viewer?.preferences.workspaceTheme) setTheme(viewer.preferences.workspaceTheme);
  }, [viewer?.preferences.workspaceTheme]);

  const [mode, setMode] = useState<Mode>("design");
  const [leftTab, setLeftTab] = useState<LeftTab>("chat");
  const [bottomTab, setBottomTab] = useState<BottomTab>("jobs");
  const [focusJob, setFocusJob] = useState<Id<"designJobs"> | null>(null);
  const [viewedId, setViewedId] = useState<Id<"designRevisions"> | null>(null);
  const currentId = project?.currentRevisionId;
  // Follow the newest revision unless the user picked an older one to inspect.
  useEffect(() => {
    setViewedId(null);
  }, [currentId]);
  const revisionId = viewedId ?? currentId;
  const revision = useQuery(api.revisions.get, revisionId ? { revisionId } : "skip");
  const glb = revision?.artifacts.find((a) => a.kind === "glb");
  const { url: modelUrl, error: urlError } = useSignedUrl(glb?._id as Id<"artifacts"> | undefined);

  const [selected, setSelected] = useState<string | null>(null);
  const [selectedRoom, setSelectedRoom] = useState<string | null>(null);
  const [storey, setStorey] = useState<string>("all");
  const [projection, setProjection] = useState<"perspective" | "orthographic">("perspective");
  const [wireframe, setWireframe] = useState(false);
  const [transparent, setTransparent] = useState(false);
  const [section, setSection] = useState<SectionPlane | null>(null);
  const [measureMode, setMeasureMode] = useState<MeasureMode>("off");
  const [measurePoints, setMeasurePoints] = useState<CadPoint[]>([]);
  const [bodies, setBodies] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [isolated, setIsolated] = useState<string | null>(null);
  const onBodies = useCallback((names: string[]) => setBodies(names), []);
  // Measurements belong to one revision's geometry: clear them when the revision changes.
  useEffect(() => setMeasurePoints([]), [revisionId]);
  const addMeasurePoint = useCallback(
    (p: CadPoint) =>
      setMeasurePoints((pts) => {
        const max = measureMode === "angle" ? 3 : 2;
        return pts.length >= max ? [p] : [...pts, p];
      }),
    [measureMode],
  );
  const measured = measureResult(measurePoints, measureMode);

  // Canvas editing (Phase 8): pending edits of the current revision, applied as one batch.
  const baseSpec = useMemo(
    () => (revision?.specification ? parseSpec(revision.specification.spec) : null),
    [revision?.specification],
  );
  const canvasEditable =
    canEdit &&
    project?.category !== "architectural" &&
    !!baseSpec &&
    !!revision &&
    revision._id === currentId;
  const canvasEdits = useEditHistory<ComponentEdit[]>(NO_EDITS, `${currentId ?? "none"}`);
  const preview = useMemo(
    () => previewSpec(baseSpec, canvasEdits.value),
    [baseSpec, canvasEdits.value],
  );
  const [editMode, setEditMode] = useState(false);
  useEffect(() => {
    if (!canvasEditable) setEditMode(false);
  }, [canvasEditable]);
  const applyCanvas = useMutation(api.specifications.applyCanvasEdits);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const editComponent = editMode ? componentForBody(revision, baseSpec, selected) : null;
  const editTarget = editMode ? editTargetFor(revision, baseSpec, editComponent) : null;
  const pendingPart = useMemo(() => {
    if (!editTarget || !preview.spec) return null;
    const r = resolveMechanicalComponents(preview.spec);
    const c = r.ok ? r.components.find((x) => x.id === editTarget.componentId) : undefined;
    if (!c) return null;
    return {
      values: flattenRecipe(c.recipe),
      quantity: c.quantity,
      ...(editTarget.position ? { position: c.placement?.position ?? editTarget.position } : {}),
      ...(c.placement?.rotation ? { rotation: c.placement.rotation } : {}),
    };
  }, [editTarget, preview.spec]);
  /** True while a handle drag is in progress: its events replace one history step. */
  const dragging = useRef(false);
  const moveStart = useRef<CadPoint | null>(null);
  const recordEdit = useCallback(
    (e: ComponentEdit, drag?: { final: boolean }, label?: string) => {
      const name = baseSpec?.components.find((c) => c.id === e.componentId)?.name ?? e.componentId;
      const next = mergeEdit(canvasEdits.value, e);
      const text = label ? `${name}: ${label}` : describeEdit(e, name);
      if (drag && dragging.current) canvasEdits.replace(next, text);
      else canvasEdits.push(next, text);
      dragging.current = !!drag && !drag.final;
      setApplyError(null);
    },
    [baseSpec, canvasEdits],
  );
  const applyEdits = async () => {
    if (!currentId || canvasEdits.count === 0) return;
    setApplying(true);
    setApplyError(null);
    try {
      await applyCanvas({ projectId, baseRevisionId: currentId, edits: canvasEdits.value });
      canvasEdits.discard();
      setEditMode(false);
    } catch (e) {
      setApplyError(errorText(e).message);
    } finally {
      setApplying(false);
    }
  };
  // Free-form parts (Phase 10): the operations editor, its preview, and point picking.
  const formComponent = useMemo(() => {
    if (!baseSpec) return null;
    const picked = editComponent
      ? baseSpec.components.find((c) => c.id === editComponent)
      : undefined;
    if (picked?.type === "form") return picked;
    const only = baseSpec.components.length === 1 ? baseSpec.components[0]! : undefined;
    return only?.type === "form" ? only : null;
  }, [baseSpec, editComponent]);
  const mmPerUnit = baseSpec ? toMillimetres(1, baseSpec.units) : 1;
  const formOps = useMemo<Op[]>(() => {
    if (!formComponent) return [];
    const e = [...canvasEdits.value]
      .reverse()
      .find((x) => x.op === "form" && x.componentId === formComponent.id);
    return ((e?.op === "form" ? e.operations : formComponent.form?.operations) ?? []) as Op[];
  }, [formComponent, canvasEdits.value]);
  const formProblems = useMemo(() => {
    const m = new Map<number, string[]>();
    if (!formComponent || !baseSpec || canvasEdits.count === 0) return m;
    try {
      const r = resolveMechanicalComponents(applyComponentEdits(baseSpec, canvasEdits.value));
      if (!r.ok)
        for (const i of r.issues) {
          const at = /operations\.(\d+)/.exec(i.path);
          const k = at ? Number(at[1]) : -1;
          m.set(k, [...(m.get(k) ?? []), i.message]);
        }
    } catch (e) {
      m.set(-1, [e instanceof Error ? e.message : String(e)]);
    }
    return m;
  }, [formComponent, baseSpec, canvasEdits.value, canvasEdits.count]);
  const [formSel, setFormSel] = useState<number | null>(null);
  const [picking, setPicking] = useState<PickField | null>(null);
  useEffect(() => {
    if (!editMode) {
      setPicking(null);
      setFormSel(null);
    }
  }, [editMode]);
  useEffect(() => {
    if (!picking) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setPicking(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [picking]);
  const editForm = (ops: Op[], label: string, drag?: { final: boolean }) => {
    if (formComponent)
      recordEdit({ componentId: formComponent.id, op: "form", operations: ops }, drag, label);
  };
  const onViewerPoint = (p: CadPoint) => {
    if (picking && formComponent) {
      const pt = p.map((v) => +(v / mmPerUnit).toFixed(6));
      editForm(
        formOps.map((o, i) =>
          i === picking.index
            ? { ...o, [picking.field]: [...((o[picking.field] as number[][]) ?? []), pt] }
            : o,
        ),
        `step ${picking.index + 1}: picked a point`,
      );
      setPicking(null);
      return;
    }
    addMeasurePoint(p);
  };
  // Buildings (Phase 10): "Edit design" opens the plan editor on the drawings, with the
  // element picked in the 3D view selected.
  const buildingEditable =
    canEdit &&
    project?.category === "architectural" &&
    !!revision?.building &&
    !!revision.specification &&
    revision._id === currentId;
  const [archEdit, setArchEdit] = useState(0);
  const archSelection =
    revision?.building?.elements.find((e) => e.name === selected)?.specId ?? null;
  const [view, setView] = useState<ViewCommand>({ preset: "iso", nonce: 0 });
  const viewport = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const on = () => setFullscreen(document.fullscreenElement === viewport.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void viewport.current?.requestFullscreen?.();
  }, []);

  const left = useRef<PanelImperativeHandle | null>(null);
  const right = useRef<PanelImperativeHandle | null>(null);
  const bottom = useRef<PanelImperativeHandle | null>(null);
  const toggle = (p: React.RefObject<PanelImperativeHandle | null>) => {
    const h = p.current;
    if (!h) return;
    if (h.isCollapsed()) h.expand();
    else h.collapse();
  };
  useEffect(() => {
    if (mode === "model") left.current?.collapse();
    else if (left.current?.isCollapsed()) left.current.expand();
  }, [mode]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      if (e.key === "1") toggle(left);
      if (e.key === "2") toggle(right);
      if (e.key === "3") toggle(bottom);
      if (e.key.toLowerCase() === "f") toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  const activeJob = useMemo(
    () => jobs?.find((j) => ["queued", "running", "validating", "exporting"].includes(j.status)),
    [jobs],
  );
  const colors = VIEWER_COLORS[theme];
  const architectural = project?.category === "architectural";
  const baseModes = MODES[architectural ? "architectural" : "default"]!;
  // Assembly mode only when the revision on screen is an assembly (Phase 4).
  const modes = revision?.assembly
    ? baseModes.flatMap((m) =>
        m.id === "model" ? [m, { id: "assembly" as Mode, label: "Assembly" }] : [m],
      )
    : baseModes;
  // Storey isolation (§14.3): hide every element that is not on the chosen storey.
  const storeyHidden =
    storey !== "all" && revision?.building
      ? revision.building.elements.filter((e) => e.storey !== storey).map((e) => e.name)
      : [];

  if (project === undefined)
    return (
      <div className="ws flex h-screen items-center justify-center label-tech text-[11px] text-[var(--ws-muted)]">
        Opening project…
      </div>
    );

  const center = (() => {
    if (mode === "parts")
      return (
        <BomView
          revisionId={revisionId ?? undefined}
          {...(canvasEditable && revision?.assembly
            ? {
                quantities: Object.fromEntries(
                  (preview.spec?.components ?? baseSpec?.components ?? []).map((c) => [
                    c.id,
                    c.quantity,
                  ]),
                ),
                onQuantity: (componentId: string, quantity: number) =>
                  recordEdit({ componentId, op: "quantity", quantity }),
              }
            : {})}
          projectName={project?.name ?? "project"}
          projectId={projectId}
        />
      );
    if (mode === "assembly")
      return (
        <AssemblyView
          revision={revisionId ? revision : null}
          onIsolate={(body) => {
            setIsolated(body);
            setMode("model");
          }}
        />
      );
    if (mode === "architecture")
      return (
        <ArchitectureView
          revision={revisionId ? revision : null}
          selectedRoom={selectedRoom}
          onSelectRoom={setSelectedRoom}
          editProjectId={canEdit && revision && revision._id === currentId ? projectId : undefined}
          openEdit={archEdit}
          editSelection={archSelection}
        />
      );
    if (mode === "validation") return <ValidationView revision={revisionId ? revision : null} />;
    if (mode === "blueprint")
      return (
        <DrawingView
          revision={revisionId ? revision : null}
          defaultPaper={theme === "blueprint" ? "blueprint" : "white"}
        />
      );
    if (mode === "history")
      return (
        <HistoryView
          projectId={projectId}
          revisions={revisions}
          currentRevisionId={currentId}
          viewedId={revisionId}
          onView={(id) => {
            setViewedId(id === currentId ? null : id);
            setMode("model");
          }}
        />
      );
    return (
      <div ref={viewport} className="relative h-full" style={{ background: colors.background }}>
        {modelUrl ? (
          <ModelViewer
            url={modelUrl}
            colors={colors}
            projection={projection}
            wireframe={wireframe}
            transparent={transparent}
            view={view}
            selected={selected}
            onSelect={setSelected}
            hidden={storeyHidden.length ? [...hidden, ...storeyHidden] : hidden}
            isolated={isolated}
            onBodies={onBodies}
            section={section}
            measureMode={picking ? "distance" : measureMode}
            measurePoints={picking ? [] : measurePoints}
            onMeasurePoint={onViewerPoint}
            overlay={
              editMode && formComponent
                ? ({ cadToWorld }) => (
                    <FormPreview
                      cadToWorld={cadToWorld}
                      operations={formOps}
                      mmPerUnit={mmPerUnit}
                      selected={formSel}
                      onMove={(i, field, at, final) => {
                        const v = at.map((x) => +(x / mmPerUnit).toFixed(6));
                        editForm(
                          formOps.map((o, k) => {
                            if (k !== i) return o;
                            if (field === "plane.origin")
                              return { ...o, plane: { ...(o.plane as object), origin: v } };
                            if (o.op === "revolve") return { ...o, center: [v[0], v[1]] };
                            return { ...o, [field]: v };
                          }),
                          `step ${i + 1}: moved`,
                          { final },
                        );
                      }}
                    />
                  )
                : editTarget
                  ? ({ cadToWorld }) => (
                      <EditHandles
                        cadToWorld={cadToWorld}
                        box={{ min: editTarget.min, max: editTarget.max }}
                        preview={previewBox(editTarget, preview.spec)}
                        axes={editTarget.axes.map((a) => ({
                          ...a,
                          pendingMm: pendingPart?.values[a.key] ?? a.valueMm,
                        }))}
                        movable={!!editTarget.position}
                        color={colors.selected}
                        onSize={(key, mm, final) =>
                          recordEdit(
                            {
                              componentId: editTarget.componentId,
                              op: "param",
                              key,
                              value: mm,
                              unit: "mm",
                            },
                            { final },
                          )
                        }
                        onMove={(delta, final) => {
                          const cur = pendingPart?.position ?? editTarget.position ?? [0, 0, 0];
                          const start = moveStart.current ?? cur;
                          moveStart.current = final ? null : start;
                          recordEdit(
                            {
                              componentId: editTarget.componentId,
                              op: "placement",
                              position: [
                                +(start[0] + delta[0]).toFixed(3),
                                +(start[1] + delta[1]).toFixed(3),
                                +(start[2] + delta[2]).toFixed(3),
                              ],
                              unit: "mm",
                            },
                            { final },
                          );
                        }}
                      />
                    )
                  : undefined
            }
            className="absolute inset-0"
            ariaLabel={`3D model of ${project.name}, revision ${revision?.number ?? ""}`}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <Box size={30} strokeWidth={1.2} className="text-[var(--ws-muted)]" />
            <p className="text-[13px] text-[var(--ws-muted)]">
              {urlError
                ? `Model file unavailable: ${urlError}`
                : activeJob
                  ? `The engine is working: ${activeJob.stage}…`
                  : revisionId
                    ? "Loading model…"
                    : "No geometry yet. Describe a part in the chat or use Parameters."}
            </p>
          </div>
        )}
        {modelUrl && (
          <div
            className="absolute bottom-3 left-3 flex flex-wrap items-center gap-1"
            role="toolbar"
            aria-label="Viewport"
          >
            {(["iso", "front", "back", "left", "right", "top", "bottom"] as ViewPreset[]).map(
              (p) => (
                <button
                  key={p}
                  onClick={() => setView({ preset: p, nonce: Date.now() })}
                  className="label-tech border border-[var(--ws-border)] bg-[var(--ws-panel)] px-2 py-1 text-[9.5px] text-[var(--ws-text)] hover:border-[var(--ws-accent)]"
                >
                  {p}
                </button>
              ),
            )}
            <span className="mx-1 h-5 w-px bg-[var(--ws-border)]" />
            <button
              aria-label="Fit to model"
              title="Fit to model"
              onClick={() => setView({ preset: "fit", nonce: Date.now() })}
              className="border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 hover:border-[var(--ws-accent)]"
            >
              <Scan size={13} />
            </button>
            <button
              aria-pressed={wireframe}
              title="Wireframe"
              onClick={() => setWireframe((w) => !w)}
              className={cn(
                "border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 hover:border-[var(--ws-accent)]",
                wireframe && "border-[var(--ws-accent)]",
              )}
            >
              <Grid3x3 size={13} />
            </button>
            <button
              aria-pressed={transparent}
              title="Transparency"
              onClick={() => setTransparent((t) => !t)}
              className={cn(
                "border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 hover:border-[var(--ws-accent)]",
                transparent && "border-[var(--ws-accent)]",
              )}
            >
              <Layers size={13} />
            </button>
            <span className="flex items-center border border-[var(--ws-border)] bg-[var(--ws-panel)]">
              <Scissors size={13} className="mx-1.5 text-[var(--ws-muted)]" aria-hidden />
              <select
                aria-label="Section plane"
                value={section?.axis ?? "off"}
                onChange={(e) =>
                  setSection(
                    e.target.value === "off"
                      ? null
                      : {
                          axis: e.target.value as SectionPlane["axis"],
                          at: section?.at ?? 0.5,
                          flip: section?.flip ?? false,
                        },
                  )
                }
                className="label-tech bg-transparent py-1 pr-1 text-[9.5px] text-[var(--ws-text)]"
              >
                <option value="off">No section</option>
                <option value="x">Section X</option>
                <option value="y">Section Y</option>
                <option value="z">Section Z</option>
              </select>
              {section && (
                <>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={section.at}
                    aria-label="Section position"
                    onChange={(e) => setSection({ ...section, at: Number(e.target.value) })}
                    className="mx-1 w-20"
                  />
                  <button
                    title="Flip the kept side"
                    onClick={() => setSection({ ...section, flip: !section.flip })}
                    className="label-tech px-1.5 text-[9px] text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
                  >
                    flip
                  </button>
                </>
              )}
            </span>
            <span className="flex items-center border border-[var(--ws-border)] bg-[var(--ws-panel)]">
              <Ruler size={13} className="mx-1.5 text-[var(--ws-muted)]" aria-hidden />
              <select
                aria-label="Measure"
                value={measureMode}
                onChange={(e) => {
                  setMeasureMode(e.target.value as MeasureMode);
                  setMeasurePoints([]);
                }}
                className="label-tech bg-transparent py-1 pr-1 text-[9.5px] text-[var(--ws-text)]"
              >
                <option value="off">Measure off</option>
                <option value="distance">Distance</option>
                <option value="angle">Angle</option>
              </select>
            </span>
            {revision?.building && (
              <span className="flex items-center border border-[var(--ws-border)] bg-[var(--ws-panel)]">
                <Layers size={13} className="mx-1.5 text-[var(--ws-muted)]" aria-hidden />
                <select
                  aria-label="Storey"
                  value={storey}
                  onChange={(e) => setStorey(e.target.value)}
                  className="label-tech bg-transparent py-1 pr-1 text-[9.5px] text-[var(--ws-text)]"
                >
                  <option value="all">All storeys</option>
                  {revision.building.storeys.map((st) => (
                    <option key={st.name} value={st.name}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </span>
            )}
            {bodies.length > 0 && !revision?.building && (
              <span className="flex items-center border border-[var(--ws-border)] bg-[var(--ws-panel)]">
                {bodies.map((b) => {
                  const off = hidden.includes(b);
                  return (
                    <span key={b} className="flex items-center">
                      <button
                        title={off ? `Show ${b}` : `Hide ${b}`}
                        aria-pressed={!off}
                        onClick={() =>
                          setHidden(off ? hidden.filter((h) => h !== b) : [...hidden, b])
                        }
                        className="p-1.5 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
                      >
                        {off ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                      <button
                        title={isolated === b ? "Show all bodies" : `Isolate ${b}`}
                        aria-pressed={isolated === b}
                        onClick={() => setIsolated(isolated === b ? null : b)}
                        className={cn(
                          "label-tech max-w-24 truncate pr-2 text-[9px]",
                          isolated === b ? "text-[var(--ws-accent)]" : "text-[var(--ws-muted)]",
                        )}
                      >
                        {b}
                      </button>
                    </span>
                  );
                })}
              </span>
            )}
            {(canvasEditable || buildingEditable) && (
              <button
                aria-pressed={editMode}
                data-testid="edit-toggle"
                title={
                  buildingEditable
                    ? "Edit the building by hand: walls, domes, openings, rooms and levels"
                    : "Edit the design by hand: drag handles, type sizes, change steps"
                }
                onClick={() => {
                  if (buildingEditable) {
                    setArchEdit((n) => n + 1);
                    setMode("architecture");
                    return;
                  }
                  setEditMode((m) => !m);
                  setMeasureMode("off");
                  setMeasurePoints([]);
                }}
                className={cn(
                  "label-tech flex items-center gap-1 border border-[var(--ws-border)] bg-[var(--ws-panel)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]",
                  editMode && "border-[var(--ws-accent)] text-[var(--ws-accent)]",
                )}
              >
                <PencilRuler size={12} aria-hidden /> Edit design
              </button>
            )}
            <button
              onClick={() =>
                setProjection((p) => (p === "perspective" ? "orthographic" : "perspective"))
              }
              className="label-tech border border-[var(--ws-border)] bg-[var(--ws-panel)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
            >
              {projection === "perspective" ? "Perspective" : "Orthographic"}
            </button>
            <button
              aria-label={fullscreen ? "Exit full screen" : "Full screen viewport"}
              title="Full screen (Alt+F)"
              onClick={toggleFullscreen}
              className="border border-[var(--ws-border)] bg-[var(--ws-panel)] p-1.5 hover:border-[var(--ws-accent)]"
            >
              {fullscreen ? <Shrink size={13} /> : <Expand size={13} />}
            </button>
          </div>
        )}
        {revision && modelUrl && (
          <div className="data pointer-events-none absolute top-3 left-3 space-y-0.5 text-[10.5px] text-[var(--ws-muted)]">
            <p>
              REV {revision.number}
              {viewedId && viewedId !== currentId
                ? " · older revision (view only)"
                : !revision.isCurrent
                  ? " · not current"
                  : ""}{" "}
              · Z-up · mm
            </p>
            {activeJob && !viewedId && (
              <p className="text-warn">
                A new revision is being built; this is revision {revision.number} until it is
                measured and validated.
              </p>
            )}
            {section && <p>Section: display clipping only, not an engine section</p>}
          </div>
        )}
        {modelUrl && editMode && formComponent && (
          <div className="absolute top-14 left-3 z-10">
            <FormPartEditor
              operations={formOps}
              unit={baseSpec?.units ?? "mm"}
              mmPerUnit={mmPerUnit}
              selected={formSel}
              onSelect={setFormSel}
              problems={formProblems}
              picking={picking}
              onPick={setPicking}
              onChange={(ops, label) => editForm(ops, label)}
            />
          </div>
        )}
        {modelUrl && editMode && !formComponent && (
          <div className="absolute top-14 left-3 z-10">
            <PartEditPanel
              target={editTarget}
              pending={pendingPart}
              onEdit={(e) => recordEdit(e)}
            />
          </div>
        )}
        {modelUrl && measureMode !== "off" && (
          <div
            className="data absolute top-3 right-28 max-w-sm border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2.5 text-[11px]"
            role="status"
          >
            <p className="label-tech text-[9px] text-[var(--ws-muted)]">
              {measureMode === "distance"
                ? "Distance: click 2 points"
                : "Angle: click 3 points (vertex 2nd)"}
            </p>
            <p className="mt-1">{measured ?? `${measurePoints.length} point(s) picked`}</p>
            {revision && (
              <p className="mt-1 text-[10px] text-[var(--ws-muted)]">
                Engine bounding box:{" "}
                {revision.measured.bboxMax
                  .map((v, i) => +(v - (revision.measured.bboxMin[i] ?? 0)).toFixed(3))
                  .join(" × ")}{" "}
                mm. Picks are on the exported mesh; the engine's measurements in Properties are the
                reference.
              </p>
            )}
            {measurePoints.length > 0 && (
              <button
                onClick={() => setMeasurePoints([])}
                className="label-tech mt-1.5 text-[9px] text-[var(--ws-accent)] hover:underline"
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>
    );
  })();

  return (
    <div className="ws flex h-screen flex-col" data-theme={theme}>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--ws-border)] bg-[var(--ws-panel)] px-3">
        <Link
          to="/app"
          aria-label="Back to projects"
          className="text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
        >
          <ArrowLeft size={16} />
        </Link>
        <Wordmark tone={theme === "light" ? "dark" : "light"} className="scale-[0.82]" />
        <div className="min-w-0">
          <h1 className="truncate text-[13px] font-semibold">{project.name}</h1>
        </div>
        <span className="label-tech hidden text-[9px] text-[var(--ws-muted)] md:inline">
          {CATEGORY_LABEL[project.category]}
        </span>
        {project.role !== "owner" && (
          <span
            className="label-tech border border-[var(--ws-border)] px-1.5 py-0.5 text-[9px] text-[var(--ws-accent)]"
            title="Your role on this project"
          >
            {project.role}
          </span>
        )}
        {project.orgName && (
          <span className="label-tech hidden text-[9px] text-[var(--ws-muted)] lg:inline">
            {project.orgName}
          </span>
        )}
        <nav aria-label="Workspace modes" className="mx-auto">
          <Tabs label="Workspace modes" value={mode} onChange={setMode} items={modes} />
        </nav>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setShareOpen(true)}
            className="label-tech mr-2 flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] text-[var(--ws-text)] hover:border-[var(--ws-accent)]"
          >
            <Users size={12} /> Share
          </button>
          <button
            aria-label="Toggle left panel (Alt+1)"
            title="Left panel (Alt+1)"
            onClick={() => toggle(left)}
            className="p-1.5 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
          >
            <PanelLeft size={15} />
          </button>
          <button
            aria-label="Toggle bottom panel (Alt+3)"
            title="Bottom panel (Alt+3)"
            onClick={() => toggle(bottom)}
            className="p-1.5 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
          >
            <PanelBottom size={15} />
          </button>
          <button
            aria-label="Toggle right panel (Alt+2)"
            title="Right panel (Alt+2)"
            onClick={() => toggle(right)}
            className="p-1.5 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
          >
            <PanelRight size={15} />
          </button>
          <select
            aria-label="Workspace theme"
            value={theme}
            onChange={(e) => {
              const t = e.target.value as Theme;
              setTheme(t);
              void setThemePref({ theme: t });
            }}
            className="label-tech ml-2 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1.5 py-1 text-[9.5px] text-[var(--ws-text)]"
          >
            <option value="dark">Dark technical</option>
            <option value="light">Light technical</option>
            <option value="blueprint">Classic blueprint</option>
          </select>
        </div>
      </header>
      <ShareDialog
        projectId={projectId}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        orgId={project.orgId}
      />

      {activeJob && (
        <div
          className="flex h-7 shrink-0 items-center gap-3 border-b border-[var(--ws-border)] bg-[var(--ws-raised)] px-3 text-[11px]"
          role="status"
        >
          <span className="pulse h-1.5 w-1.5 rounded-full bg-[var(--ws-accent)]" />
          <span className="label-tech text-[9.5px]">Engine job · {activeJob.status}</span>
          <span className="data text-[var(--ws-muted)]">{activeJob.stage}</span>
          <span className="h-1 w-40 overflow-hidden bg-[var(--ws-border)]">
            <span
              className="block h-full bg-[var(--ws-accent)] transition-[width]"
              style={{ width: `${Math.round(activeJob.progress * 100)}%` }}
            />
          </span>
        </div>
      )}

      <Group orientation="horizontal" className="min-h-0 flex-1">
        <Panel
          id="left"
          panelRef={left}
          defaultSize="25"
          minSize={260}
          collapsible
          className="bg-[var(--ws-panel)]"
        >
          <div className="flex h-full flex-col">
            <Tabs
              label="Design input"
              value={leftTab}
              onChange={setLeftTab}
              className="border-b border-[var(--ws-border)] px-2"
              items={[
                { id: "chat", label: "AI chat" },
                { id: "parameters", label: "Parameters" },
                { id: "brief", label: "Requirements" },
              ]}
            />
            <div className="min-h-0 flex-1 overflow-y-auto">
              {leftTab === "chat" && (
                <ChatPanel
                  projectId={projectId}
                  readOnly={!canEdit}
                  allowImport={canEdit && project.category !== "architectural"}
                  onOpenJob={(id) => {
                    setFocusJob(id);
                    setBottomTab("jobs");
                    bottom.current?.expand();
                  }}
                />
              )}
              {leftTab === "parameters" && !canEdit && (
                <p className="p-3 text-[12px] text-[var(--ws-muted)]">
                  Your role ({project.role}) can view the design but not change its parameters.
                </p>
              )}
              {leftTab === "parameters" &&
                canEdit &&
                architectural &&
                isFormBuilding(spec?.spec) && <FormElementsPanel spec={spec?.spec} />}
              {leftTab === "parameters" &&
                canEdit &&
                architectural &&
                !isFormBuilding(spec?.spec) && (
                  <BuildingForm
                    projectId={projectId}
                    spec={spec?.spec}
                    currentRevisionNumber={revisions?.find((r) => r._id === currentId)?.number}
                  />
                )}
              {leftTab === "parameters" && canEdit && !architectural && (
                <ParametersPanel
                  projectId={projectId}
                  spec={spec?.spec}
                  currentRevisionId={currentId}
                  currentRevisionNumber={revisions?.find((r) => r._id === currentId)?.number}
                />
              )}
              {leftTab === "brief" && (
                <BriefPanel spec={spec?.spec as StoredSpec | undefined} source={spec?.source} />
              )}
            </div>
          </div>
        </Panel>
        <Separator className="w-px" />
        <Panel id="center" minSize={320}>
          <Group orientation="vertical">
            <Panel id="viewport" minSize={200}>
              <div key={mode === "design" ? "model" : mode} className="mode-enter relative h-full">
                {center}
                {canvasEditable && (
                  <ApplyBar
                    className="absolute right-3 bottom-14 z-20 max-w-md"
                    count={canvasEdits.count}
                    labels={canvasEdits.labels}
                    problems={preview.problems}
                    busy={applying}
                    error={applyError}
                    canUndo={canvasEdits.canUndo}
                    canRedo={canvasEdits.canRedo}
                    onUndo={canvasEdits.undo}
                    onRedo={canvasEdits.redo}
                    onApply={() => void applyEdits()}
                    onDiscard={() => {
                      canvasEdits.discard();
                      setApplyError(null);
                    }}
                  />
                )}
              </div>
            </Panel>
            <Separator className="h-px" />
            <Panel
              id="bottom"
              panelRef={bottom}
              defaultSize="26"
              minSize={120}
              collapsible
              className="bg-[var(--ws-panel)]"
            >
              <BottomPanel
                tab={bottomTab}
                onTab={setBottomTab}
                jobs={jobs}
                revisions={revisions}
                viewed={revision}
                currentRevisionId={currentId}
                onViewRevision={(id) => setViewedId(id === currentId ? null : id)}
                focusJob={focusJob}
              />
            </Panel>
          </Group>
        </Panel>
        <Separator className="w-px" />
        <Panel
          id="right"
          panelRef={right}
          defaultSize="22"
          minSize={240}
          collapsible
          className="bg-[var(--ws-panel)]"
        >
          <div className="h-full overflow-y-auto">
            {revisionId && revision?.building ? (
              <BuildingProperties
                revision={revision}
                selected={selected}
                selectedRoom={selectedRoom}
              />
            ) : (
              <PropertiesPanel revision={revisionId ? revision : null} selected={selected} />
            )}
            {revisionId && <ReviewsPanel revisionId={revisionId} />}
          </div>
        </Panel>
      </Group>
    </div>
  );
}
