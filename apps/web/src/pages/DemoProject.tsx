import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Wordmark } from "../components/brand/Wordmark";
import { ModelViewer, type ViewCommand, type ViewPreset } from "../components/viewer/ModelViewer";
import { loadDemos, type DemoPart } from "../lib/demo";

const COLORS = {
  background: "#16181c",
  model: "#b8c4d2",
  edge: "#0b0d10",
  selected: "#72b2f8",
  grid: "#2a2f36",
  section: "#3b4350",
};

/** Read-only view of an engine-built demo (gallery "Open"). */
export function DemoProject() {
  const { demoId } = useParams();
  const [demo, setDemo] = useState<DemoPart | null | undefined>(undefined);
  const [view, setView] = useState<ViewCommand>({ preset: "iso", nonce: 0 });
  useEffect(() => {
    loadDemos().then(
      (d) => setDemo(d.find((x) => x.id === demoId) ?? null),
      () => setDemo(null),
    );
  }, [demoId]);
  if (demo === undefined) return <div className="h-screen bg-workspace" />;
  if (demo === null)
    return (
      <div className="p-10">
        Demo not found.{" "}
        <Link to="/" className="underline">
          Back
        </Link>
      </div>
    );
  return (
    <main className="ws flex h-screen flex-col">
      <header className="flex h-12 items-center gap-4 border-b border-[var(--ws-border)] px-4">
        <Link
          to="/#explore"
          className="flex items-center gap-1 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
        >
          <ArrowLeft size={15} />
        </Link>
        <Wordmark tone="light" className="scale-90" />
        <span className="label-tech text-[10px] text-[var(--ws-muted)]">Demo · read only</span>
        <h1 className="text-sm font-semibold">{demo.title}</h1>
      </header>
      <div className="grid flex-1 lg:grid-cols-[1fr_340px]">
        <div className="relative">
          <ModelViewer
            url={`/demo/${demo.id}.glb`}
            colors={COLORS}
            view={view}
            className="absolute inset-0"
            ariaLabel={`${demo.title} 3D model`}
          />
          <div className="absolute bottom-3 left-3 flex gap-1">
            {(["iso", "front", "top", "right"] as ViewPreset[]).map((p) => (
              <button
                key={p}
                onClick={() => setView({ preset: p, nonce: Date.now() })}
                className="label-tech border border-[var(--ws-border)] bg-[var(--ws-panel)] px-2 py-1 text-[10px] hover:border-[var(--ws-accent)]"
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <aside className="overflow-auto border-l border-[var(--ws-border)] bg-[var(--ws-panel)] p-5 text-[13px]">
          <p className="label-tech text-[10px] text-[var(--ws-muted)]">Brief</p>
          <p className="mt-1">{demo.brief}</p>
          <p className="label-tech mt-6 text-[10px] text-[var(--ws-muted)]">
            Measured by {demo.engine}
          </p>
          <dl className="data mt-2 space-y-1 text-[12px]">
            <div className="flex justify-between">
              <dt>Size</dt>
              <dd>{demo.measured.size.join(" × ")} mm</dd>
            </div>
            <div className="flex justify-between">
              <dt>Volume</dt>
              <dd>{demo.measured.volumeMm3.toLocaleString()} mm³</dd>
            </div>
            <div className="flex justify-between">
              <dt>Faces</dt>
              <dd>{demo.measured.faces}</dd>
            </div>
          </dl>
          <p className="label-tech mt-6 text-[10px] text-[var(--ws-muted)]">Parameters</p>
          <dl className="data mt-2 space-y-1 text-[12px]">
            {demo.parametersMm.map((p) => (
              <div key={p.name} className="flex justify-between gap-2">
                <dt className="text-[var(--ws-muted)]">{p.key}</dt>
                <dd>{p.valueMm} mm</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </main>
  );
}
