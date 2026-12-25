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
  Ruler,
  Scan,
  Scissors,
  Shrink,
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
import { CATEGORY_LABEL } from "../../lib/format";
import { cn } from "../../lib/cn";
import { ChatPanel } from "./ChatPanel";
import { ParametersPanel } from "./ParametersPanel";
import { BriefPanel } from "./BriefPanel";
import { PropertiesPanel } from "./PropertiesPanel";
import { BottomPanel, type BottomTab } from "./BottomPanel";
import { DrawingView } from "./DrawingView";
import { HistoryView } from "./HistoryView";
import { ValidationView } from "./ValidationView";
import { ArchitectureView } from "./ArchitectureView";
import { BuildingForm } from "./BuildingForm";
import { BuildingProperties } from "./BuildingProperties";
import { useSignedUrl } from "./useDownload";
import type { RevisionDetail, StoredSpec } from "./types";

type Theme = "dark" | "light" | "blueprint";
type Mode = "design" | "model" | "blueprint" | "architecture" | "parts" | "validation" | "history";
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

function PartsView({ revision }: { revision: RevisionDetail | null | undefined }) {
  if (!revision)
    return <p className="p-6 text-[13px] text-[var(--ws-muted)]">Nothing built yet.</p>;
  const spec = revision.specification?.spec as StoredSpec | undefined;
  const size = revision.measured.bboxMax.map(
    (v, i) => +(v - (revision.measured.bboxMin[i] ?? 0)).toFixed(3),
  );
  const rows = (spec?.components ?? []).map((c) => ({
    id: c.id,
    name: c.name ?? c.id,
    type: c.type,
    size: size.join(" x "),
    qty: 1,
    material: "",
  }));
  const csv = () => {
    const head = [
      "component_id",
      "name",
      "category",
      "dimensions_mm",
      "material",
      "quantity",
      "estimated_mass_g",
      "manufacturer",
      "manufacturer_part_number",
      "supplier",
      "supplier_url",
      "price",
      "currency",
      "availability",
      "date_last_verified",
      "notes",
    ];
    const lines = rows.map((r) =>
      [
        r.id,
        r.name,
        r.type,
        r.size,
        "not specified",
        r.qty,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "custom part; no supplier data (never estimated)",
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(","),
    );
    const blob = new Blob([[head.join(","), ...lines].join("\n") + "\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `parts-rev${revision.number}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="label-tech text-[11px]">Parts · revision {revision.number}</h2>
        <button
          onClick={csv}
          className="label-tech border border-[var(--ws-border)] px-3 py-1.5 text-[10px] hover:border-[var(--ws-accent)]"
        >
          Export CSV
        </button>
      </div>
      <table className="data w-full text-left text-[12px]">
        <thead className="label-tech text-[9.5px] text-[var(--ws-muted)]">
          <tr className="border-b border-[var(--ws-border)]">
            {[
              "ID",
              "Name",
              "Type",
              "Size (mm, measured)",
              "Qty",
              "Material",
              "Mass",
              "Supplier",
            ].map((h) => (
              <th key={h} className="py-2 pr-4 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-[var(--ws-border)]">
              <td className="py-2.5 pr-4">{r.id}</td>
              <td className="pr-4">{r.name}</td>
              <td className="pr-4">{r.type}</td>
              <td className="pr-4">{r.size}</td>
              <td className="pr-4">{r.qty}</td>
              <td className="pr-4 text-[var(--ws-muted)]">not specified</td>
              <td className="pr-4 text-[var(--ws-muted)]">needs material</td>
              <td className="pr-4 text-[var(--ws-muted)]">custom part</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-4 text-[12px] text-[var(--ws-muted)]">
        Supplier listings, part numbers and prices are never invented. Sourced components with
        cited, dated data arrive with the bill of materials in Phase 4.
      </p>
    </div>
  );
}

export function Studio() {
  const { projectId: rawId } = useParams();
  const projectId = rawId as Id<"projects">;
  const project = useQuery(api.projects.get, { projectId });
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
  const modes = MODES[architectural ? "architectural" : "default"]!;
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
    if (mode === "parts") return <PartsView revision={revision} />;
    if (mode === "architecture")
      return (
        <ArchitectureView
          revision={revisionId ? revision : null}
          selectedRoom={selectedRoom}
          onSelectRoom={setSelectedRoom}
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
            measureMode={measureMode}
            measurePoints={measurePoints}
            onMeasurePoint={addMeasurePoint}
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
        <nav aria-label="Workspace modes" className="mx-auto">
          <Tabs label="Workspace modes" value={mode} onChange={setMode} items={modes} />
        </nav>
        <div className="flex items-center gap-1">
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
                  onOpenJob={(id) => {
                    setFocusJob(id);
                    setBottomTab("jobs");
                    bottom.current?.expand();
                  }}
                />
              )}
              {leftTab === "parameters" && architectural && (
                <BuildingForm
                  projectId={projectId}
                  spec={spec?.spec}
                  currentRevisionNumber={revisions?.find((r) => r._id === currentId)?.number}
                />
              )}
              {leftTab === "parameters" && !architectural && (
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
              <div key={mode === "design" ? "model" : mode} className="mode-enter h-full">
                {center}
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
          </div>
        </Panel>
      </Group>
    </div>
  );
}
