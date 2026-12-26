import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useConvexAuth } from "convex/react";
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Building2,
  Cpu,
  FileDown,
  GitBranch,
  MessageSquareText,
  Ruler,
  Users,
} from "lucide-react";
import { Wordmark } from "../components/brand/Wordmark";
import { HeroIllustration } from "../components/blueprint/HeroIllustration";
import { DimensionLine } from "../components/blueprint/DimensionLine";
import { PromptComposer } from "../components/PromptComposer";
import type { ViewCommand } from "../components/viewer/ModelViewer";

const ModelViewer = lazy(() =>
  import("../components/viewer/ModelViewer").then((m) => ({ default: m.ModelViewer })),
);
import { Tabs } from "../components/ui/Tabs";
import { loadDemos, type DemoPart } from "../lib/demo";
import { savePending } from "../lib/pendingPrompt";
import { useStartFromParameters } from "../lib/startDesign";
import { errorText } from "../lib/errors";
import type { BuildableCategory } from "../lib/format";

const NAV = [
  ["Explore", "#explore"],
  ["Capabilities", "#capabilities"],
  ["Community", "#community"],
  ["Pricing", "#pricing"],
] as const;

function Nav() {
  const { isAuthenticated } = useConvexAuth();
  return (
    <header className="relative z-10 border-b border-white/25">
      <nav
        aria-label="Main"
        className="mx-auto flex h-16 max-w-[1400px] items-center gap-8 px-6 lg:px-10"
      >
        <Link to="/" aria-label="FORMGRID home">
          <Wordmark tone="light" />
        </Link>
        <ul className="hidden items-center gap-7 md:flex">
          {NAV.map(([label, href]) => (
            <li key={label}>
              <a href={href} className="label-tech text-[11px] text-white/80 hover:text-white">
                {label}
              </a>
            </li>
          ))}
          <li>
            <Link to="/gallery" className="label-tech text-[11px] text-white/80 hover:text-white">
              Gallery
            </Link>
          </li>
          <li>
            <Link to="/pricing" className="label-tech text-[11px] text-white/80 hover:text-white">
              Pricing
            </Link>
          </li>
          <li>
            <Link to="/docs" className="label-tech text-[11px] text-white/80 hover:text-white">
              Documentation
            </Link>
          </li>
        </ul>
        <div className="ml-auto flex items-center gap-3">
          {isAuthenticated ? (
            <Link to="/app" className="label-tech text-[11px] text-white/85 hover:text-white">
              Dashboard
            </Link>
          ) : (
            <Link to="/signin" className="label-tech text-[11px] text-white/85 hover:text-white">
              Sign in
            </Link>
          )}
          <a
            href="#start"
            className="label-tech flex h-9 items-center gap-2 border border-white bg-white px-4 text-[11px] text-carbon hover:bg-ice"
          >
            Start designing <ArrowRight size={14} />
          </a>
        </div>
      </nav>
    </header>
  );
}

function Hero() {
  return (
    <section id="start" className="relative overflow-hidden bg-blueprint text-white">
      <div className="bp-grid absolute inset-0" aria-hidden />
      <Nav />
      <div className="relative mx-auto grid max-w-[1400px] gap-10 px-6 pt-14 pb-20 lg:grid-cols-[1.15fr_0.85fr] lg:px-10 lg:pt-20 lg:pb-28">
        <div>
          <p className="label-tech mb-6 flex items-center gap-3 text-[11px] text-white/85">
            <span className="inline-block h-px w-10 bg-white/70" /> Agentic CAD · engine-built
            geometry
          </p>
          <h1 className="text-[clamp(48px,7.4vw,104px)] leading-[0.95] font-extrabold tracking-[-0.035em]">
            Engineer
            <br />
            What You
            <br />
            Imagine.
          </h1>
          <p className="mt-7 max-w-[560px] text-[19px] leading-relaxed text-white/90">
            Turn natural language into editable CAD models, architectural plans and intelligent
            engineering designs.
          </p>
          <PromptComposer className="mt-10 max-w-[720px]" />
          <p className="data mt-3 text-[11px] text-white/75">
            Every model is built and measured by a real CAD engine (SolidCraft). No generated images
            stand in for geometry.
          </p>
        </div>
        <div className="relative hidden lg:block">
          <HeroIllustration className="w-full max-w-[560px]" />
        </div>
      </div>
    </section>
  );
}

function GalleryCard({
  demo,
  onRemix,
  busy,
}: {
  demo: DemoPart;
  onRemix: () => void;
  busy: boolean;
}) {
  return (
    <article className="group flex flex-col border border-line bg-white">
      <div className="relative aspect-[4/3] overflow-hidden border-b border-line bg-[#eef1f4]">
        <img
          src={`/demo/${demo.id}.png`}
          alt={`Engine render of the ${demo.title}`}
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
        />
        <span className="label-tech absolute top-3 left-3 border border-carbon/20 bg-white/90 px-2 py-1 text-[9.5px] text-carbon">
          Demo · built by {demo.engine}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-1 p-4">
        <p className="label-tech text-[10px] text-steel">{demo.label}</p>
        <h3 className="text-[17px] font-bold tracking-tight">{demo.title}</h3>
        <p className="data text-[11px] text-steel">
          {demo.measured.size.join(" × ")} mm · {demo.features.length} features
        </p>
        <div className="mt-auto flex gap-2 pt-4">
          <Link
            to={`/demo/${demo.id}`}
            className="label-tech flex h-8 items-center gap-1.5 border border-carbon px-3 text-[10px] hover:bg-carbon hover:text-white"
          >
            Open <ArrowUpRight size={13} />
          </Link>
          <button
            onClick={onRemix}
            disabled={busy}
            className="label-tech flex h-8 items-center gap-1.5 border border-line px-3 text-[10px] text-steel hover:border-carbon hover:text-carbon disabled:opacity-50"
          >
            <GitBranch size={13} /> {busy ? "Creating…" : "Remix"}
          </button>
        </div>
      </div>
    </article>
  );
}

function Gallery({ demos }: { demos: DemoPart[] }) {
  const { isAuthenticated } = useConvexAuth();
  const startFrom = useStartFromParameters();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remix = async (d: DemoPart) => {
    if (!isAuthenticated) {
      savePending({
        prompt: "",
        category: d.category as BuildableCategory,
        meshQuality: "fine",
        remixId: d.id,
      });
      navigate("/signin?next=compose");
      return;
    }
    setBusy(d.id);
    try {
      await startFrom({
        name: `${d.title} (remix)`,
        category: d.category as BuildableCategory,
        componentType: d.componentType,
        parameters: d.parameters,
      });
    } catch (e) {
      setError(errorText(e).message);
      setBusy(null);
    }
  };
  return (
    <section id="explore" className="paper-grid border-b border-line">
      <div className="mx-auto max-w-[1400px] px-6 py-24 lg:px-10">
        <div className="mb-12 flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="label-tech mb-4 text-[11px] text-active">01 · Explore</p>
            <h2 className="max-w-[760px] text-[clamp(36px,5vw,68px)] leading-[1] font-extrabold tracking-[-0.03em]">
              Designs built by the engine, not drawn by a model.
            </h2>
          </div>
          <p className="max-w-[420px] text-[15px] leading-relaxed text-steel">
            Each demo below was generated from a written brief by FORMGRID's pipeline and measured
            by SolidCraft. Remix one to get your own editable copy, rebuilt in your project.
          </p>
        </div>
        {error && (
          <p role="alert" className="mb-4 text-sm text-err">
            {error}
          </p>
        )}
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {demos.map((d) => (
            <GalleryCard key={d.id} demo={d} busy={busy === d.id} onRemix={() => void remix(d)} />
          ))}
        </div>
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          {[
            {
              icon: Building2,
              label: "Architecture · Phase 3",
              text: "Single-storey buildings as IFC models: walls, doors, windows, rooms and floor areas, built with IfcOpenShell.",
            },
            {
              icon: Cpu,
              label: "Robotics & assemblies · Phase 4",
              text: "Multi-part assemblies with joints, a parts list and supplier research with cited, dated sources.",
            },
          ].map((r) => (
            <div
              key={r.label}
              className="flex items-start gap-4 border border-dashed border-steel/40 bg-white/60 p-5"
            >
              <r.icon size={22} strokeWidth={1.4} className="mt-0.5 shrink-0 text-steel" />
              <div>
                <p className="label-tech text-[10px] text-steel">Planned · {r.label}</p>
                <p className="mt-1 text-[14px] text-carbon/80">{r.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

type DemoTab = "brief" | "model" | "drawing" | "parts" | "assembly";
const DARK = {
  background: "#16181c",
  model: "#b8c4d2",
  edge: "#0b0d10",
  selected: "#72b2f8",
  grid: "#2a2f36",
  section: "#3b4350",
};

function ProductDemo({ demo }: { demo: DemoPart | undefined }) {
  const [tab, setTab] = useState<DemoTab>("model");
  const [view, setView] = useState<ViewCommand>({ preset: "iso", nonce: 0 });
  useEffect(() => {
    setView({ preset: tab === "drawing" ? "top" : "iso", nonce: Date.now() });
  }, [tab]);
  return (
    <section id="demo" className="bg-carbon text-white">
      <div className="mx-auto grid max-w-[1400px] gap-12 px-6 py-24 lg:grid-cols-[0.8fr_1.2fr] lg:px-10">
        <div className="flex flex-col">
          <p className="label-tech mb-4 text-[11px] text-blueprint">02 · From brief to part</p>
          <h2 className="text-[clamp(38px,5.2vw,76px)] leading-[0.98] font-extrabold tracking-[-0.03em]">
            One sentence in.
            <br />
            <span className="text-blueprint">Measured geometry</span> out.
          </h2>
          <p className="mt-6 max-w-[440px] text-[16px] leading-relaxed text-white/70">
            The brief becomes a typed specification. A deterministic translator turns it into engine
            commands, the engine builds it, and every dimension is measured back before you see it.
          </p>
          {demo && (
            <dl className="data mt-auto grid grid-cols-2 gap-px border border-white/10 bg-white/10 pt-0 text-[12px]">
              {[
                ["Size", `${demo.measured.size.join(" × ")} mm`],
                ["Volume", `${demo.measured.volumeMm3.toLocaleString()} mm³`],
                ["Faces", String(demo.measured.faces)],
                ["Engine", demo.engine],
              ].map(([k, v]) => (
                <div key={k} className="bg-carbon p-4">
                  <dt className="label-tech text-[9.5px] text-white/45">{k}</dt>
                  <dd className="mt-1 text-white">{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="border border-white/15 bg-[#16181c]">
          <div className="flex items-center justify-between border-b border-white/10 pr-3">
            <Tabs
              label="Demonstration views"
              tone="dark"
              value={tab}
              onChange={setTab}
              items={[
                { id: "brief", label: "Design brief" },
                { id: "model", label: "3D model" },
                { id: "drawing", label: "Technical drawing" },
                { id: "parts", label: "Parts list" },
                { id: "assembly", label: "Assembly" },
              ]}
            />
            <span className="data hidden text-[10px] text-white/40 sm:block">
              {demo?.id ?? "loading"}
            </span>
          </div>
          <div className="relative h-[520px]">
            {!demo && <p className="p-6 text-sm text-white/60">Loading the demo model…</p>}
            {demo && (tab === "model" || tab === "drawing") && (
              <Suspense
                fallback={<p className="p-6 text-sm text-white/60">Loading the 3D viewer…</p>}
              >
                <ModelViewer
                  url={`/demo/${demo.id}.glb`}
                  colors={
                    tab === "drawing"
                      ? {
                          ...DARK,
                          background: "#0f4a87",
                          model: "#0f4a87",
                          edge: "#eaf4ff",
                          grid: "#2a5f99",
                          section: "#5d8fc9",
                        }
                      : DARK
                  }
                  projection={tab === "drawing" ? "orthographic" : "perspective"}
                  autoRotate={tab === "model"}
                  view={view}
                  showGizmo={tab === "model"}
                  className="h-full"
                  ariaLabel={`${demo.title}, engine-generated 3D model`}
                />
                {tab === "drawing" && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between border-t border-white/15 bg-[#0d3a6b]/90 px-4 py-3">
                    <p className="data text-[10.5px] text-white/80">
                      Orthographic top view of the engine model · overall {demo.measured.size[0]} ×{" "}
                      {demo.measured.size[1]} mm (measured)
                      <br />
                      Dimensioned drawing sheets with title blocks arrive in Phase 2.
                    </p>
                    <svg width="150" height="40" className="text-white/80" aria-hidden>
                      <DimensionLine
                        x1={10}
                        y1={22}
                        x2={140}
                        y2={22}
                        label={`${demo.measured.size[0]} mm`}
                      />
                    </svg>
                  </div>
                )}
              </Suspense>
            )}
            {demo && tab === "brief" && (
              <div className="h-full overflow-auto p-6">
                <p className="label-tech text-[10px] text-white/45">Brief (user)</p>
                <p className="mt-2 max-w-[560px] text-[19px] leading-snug">“{demo.brief}”</p>
                <p className="label-tech mt-8 text-[10px] text-white/45">
                  Specification parameters → engine parameters
                </p>
                <pre className="data mt-2 overflow-auto border border-white/10 bg-black/30 p-4 text-[11.5px] leading-relaxed text-blueprint">
                  {demo.parametersMm
                    .map((p) => `${p.name.padEnd(22)} = ${p.valueMm} mm`)
                    .join("\n")}
                </pre>
              </div>
            )}
            {demo && tab === "parts" && (
              <div className="h-full overflow-auto p-6">
                <table className="data w-full text-left text-[12px]">
                  <thead className="label-tech text-[9.5px] text-white/45">
                    <tr className="border-b border-white/10">
                      {["ID", "Name", "Type", "Size (mm)", "Qty", "Material"].map((h) => (
                        <th key={h} className="py-2 pr-4 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-white/10">
                      <td className="py-3 pr-4">part</td>
                      <td className="pr-4">{demo.title}</td>
                      <td className="pr-4">{demo.componentType}</td>
                      <td className="pr-4">{demo.measured.size.join(" × ")}</td>
                      <td className="pr-4">1</td>
                      <td className="pr-4 text-white/50">not specified</td>
                    </tr>
                  </tbody>
                </table>
                <p className="mt-4 text-[12px] text-white/50">
                  Mass needs a material and is not estimated without one. Supplier data is never
                  invented: sourcing with cited prices arrives in Phase 4.
                </p>
              </div>
            )}
            {demo && tab === "assembly" && (
              <div className="h-full overflow-auto p-6">
                <p className="label-tech text-[10px] text-white/45">
                  Feature tree reported by the engine
                </p>
                <ul className="data mt-3 space-y-1 text-[12px]">
                  <li className="text-white">▾ {demo.title}</li>
                  {demo.features.map((f, i) => (
                    <li key={i} className="pl-5 text-white/75">
                      ├ {f.name} <span className="text-white/40">({f.type})</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-[12px] text-white/50">
                  Single-part design. Multi-part assemblies with joints arrive in Phase 4.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

const CAPABILITIES = [
  {
    n: "01",
    icon: MessageSquareText,
    title: "Natural language to CAD",
    text: "Describe a part. The agent writes a typed specification, keeps your requirements apart from its assumptions, and asks when a critical value is missing.",
    status: "Live",
  },
  {
    n: "02",
    icon: Ruler,
    title: "Parametric editing",
    text: "Every dimension is a named engine parameter. Hole and slot positions are expressions of those parameters, so they follow when the part grows.",
    status: "Live",
  },
  {
    n: "03",
    icon: Building2,
    title: "Architectural design",
    text: "Buildings as IFC: storeys, spaces, walls with real openings and floor areas, produced with IfcOpenShell and viewed in the browser.",
    status: "Phase 3",
  },
  {
    n: "04",
    icon: Boxes,
    title: "Mechanical design",
    text: "Boxes, enclosures with mounting holes and ventilation, plates and cylinders today; sketches, fillets, assemblies and joints next.",
    status: "Live · expanding",
  },
  {
    n: "05",
    icon: FileDown,
    title: "Export & manufacturing",
    text: "Native SolidCraft design, STEP and GLB per revision, each stored with its checksum and engine version. Other formats appear only once verified.",
    status: "Live",
  },
  {
    n: "06",
    icon: Users,
    title: "Community projects",
    text: "Publish a design to the moderated community gallery and remix others into your own projects.",
    status: "Live",
  },
];

function Capabilities() {
  return (
    <section id="capabilities" className="border-b border-line bg-white">
      <div className="mx-auto max-w-[1400px] px-6 py-24 lg:px-10">
        <p className="label-tech mb-4 text-[11px] text-active">03 · Capabilities</p>
        <h2 className="max-w-[900px] text-[clamp(36px,5vw,68px)] leading-[1] font-extrabold tracking-[-0.03em]">
          The AI reasons. The engine constructs. Validation verifies.
        </h2>
        <div className="mt-14 grid border-t border-l border-line md:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map((c) => (
            <article
              key={c.n}
              className="flex min-h-[260px] flex-col border-r border-b border-line p-7"
            >
              <div className="flex items-center justify-between">
                <span className="data text-[12px] text-steel">{c.n}</span>
                <span
                  className={`label-tech text-[9.5px] ${c.status.startsWith("Live") ? "text-ok" : "text-steel"}`}
                >
                  {c.status}
                </span>
              </div>
              <c.icon size={26} strokeWidth={1.3} className="mt-8 text-carbon" />
              <h3 className="mt-4 text-[22px] font-bold tracking-tight">{c.title}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-steel">{c.text}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function CommunityPricing() {
  return (
    <section className="bg-ice">
      <div className="mx-auto grid max-w-[1400px] gap-px px-6 py-24 lg:grid-cols-2 lg:px-10">
        <div id="community" className="bg-white p-10">
          <p className="label-tech text-[11px] text-active">04 · Community</p>
          <h2 className="mt-4 text-[40px] leading-[1.02] font-extrabold tracking-[-0.025em]">
            Remix, don't redraw.
          </h2>
          <p className="mt-4 max-w-[480px] text-[15px] leading-relaxed text-steel">
            Owners offer designs from the studio; a moderator checks each one before it appears in
            the community gallery. The demos above stay labelled as demos.
          </p>
          <Link
            to="/gallery"
            className="label-tech mt-6 inline-flex h-9 items-center border border-carbon px-4 text-[11px] hover:bg-carbon hover:text-white"
          >
            Open the community gallery
          </Link>
        </div>
        <div id="pricing" className="bg-white p-10">
          <p className="label-tech text-[11px] text-active">05 · Pricing</p>
          <h2 className="mt-4 text-[40px] leading-[1.02] font-extrabold tracking-[-0.025em]">
            Free, Pro and Team.
          </h2>
          <p className="mt-4 max-w-[480px] text-[15px] leading-relaxed text-steel">
            Every plan runs the same engine pipeline; paid plans raise the usage limits. Billed
            monthly in rand through PayFast, cancel any time.
          </p>
          <Link
            to="/pricing"
            className="label-tech mt-6 inline-flex h-9 items-center border border-carbon px-4 text-[11px] hover:bg-carbon hover:text-white"
          >
            See plans and limits
          </Link>
        </div>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section className="relative overflow-hidden bg-blueprint text-white">
      <div className="bp-grid absolute inset-0" aria-hidden />
      <div className="relative mx-auto flex max-w-[1400px] flex-col items-start gap-8 px-6 py-24 lg:flex-row lg:items-end lg:justify-between lg:px-10">
        <h2 className="text-[clamp(40px,6vw,88px)] leading-[0.95] font-extrabold tracking-[-0.035em]">
          Start with a sentence.
          <br />
          Leave with a STEP file.
        </h2>
        <a
          href="#start"
          className="label-tech flex h-14 items-center gap-3 border border-white bg-white px-8 text-[12px] text-carbon hover:bg-ice"
        >
          Start designing <ArrowRight size={16} />
        </a>
      </div>
      <footer className="relative border-t border-white/25">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-4 px-6 py-6 lg:px-10">
          <Wordmark tone="light" />
          <p className="data text-[11px] text-white/75">
            CAD engine: SolidCraft (MIT/Apache-2.0) · Geometry validated ≠ engineering approved
          </p>
        </div>
      </footer>
    </section>
  );
}

export function Landing() {
  const [demos, setDemos] = useState<DemoPart[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadDemos().then(setDemos, (e: unknown) => setError(String(e)));
  }, []);
  return (
    <main>
      <Hero />
      {error ? <p className="p-6 text-sm text-err">{error}</p> : <Gallery demos={demos} />}
      <ProductDemo demo={demos[0]} />
      <Capabilities />
      <CommunityPricing />
      <FinalCta />
    </main>
  );
}
