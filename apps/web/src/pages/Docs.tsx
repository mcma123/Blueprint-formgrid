import { Link } from "react-router";
import { Wordmark } from "../components/brand/Wordmark";

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "Getting started",
    body: [
      "Create an account, then describe a part in the prompt on the home page or start from a template on the dashboard.",
      "The agent replies with what it will build and lists every value it assumed. The CAD engine then builds the part, measures it and stores a revision.",
      "If no language model is configured on the server, the chat says so. The Parameters tab in the studio always works: it sends dimensions straight to the same engine pipeline.",
    ],
  },
  {
    title: "Supported parts (Phase 1)",
    body: [
      "Box: length, width, height.",
      "Enclosure: open-top box with wall thickness, optional four mounting holes in a centred rectangle, optional ventilation slots on both long walls.",
      "Plate: length, width, thickness, optional four mounting holes.",
      "Cylinder: diameter, height. All dimensions are millimetres.",
    ],
  },
  {
    title: "What “geometry validated” means",
    body: [
      "After every build the engine measures the part: bounding box, volume, closed solid and hole positions. FORMGRID compares the measurements with the specification.",
      "It does not mean the part is structurally certified, manufacturing-approved or construction-ready. That requires a qualified engineer's review.",
    ],
  },
  {
    title: "Files",
    body: [
      "Each revision stores the native SolidCraft design (.sc), STEP (exact B-rep) and GLB (viewer mesh). Each file records its SHA-256 checksum and the engine version.",
      "Download links are signed for one file and expire after five minutes.",
    ],
  },
  {
    title: "Limits",
    body: [
      "One part per design until assemblies arrive (Phase 4). Modifying an existing revision, restoring revisions and dimensioned drawings arrive in Phase 2. Buildings (IFC) arrive in Phase 3.",
      "Attachments (images, PDF, SVG, STEP, STL, GLB, up to 25 MB) are stored with the project. In this version the agent sees their names and types, not their contents.",
    ],
  },
];

export function Docs() {
  return (
    <main className="paper-grid min-h-screen">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[900px] items-center justify-between px-6">
          <Link to="/">
            <Wordmark />
          </Link>
          <Link to="/app" className="label-tech text-[11px] text-steel hover:text-carbon">
            Open dashboard
          </Link>
        </div>
      </header>
      <article className="mx-auto max-w-[900px] px-6 py-16">
        <p className="label-tech text-[11px] text-active">Documentation</p>
        <h1 className="mt-3 text-[56px] leading-[1] font-extrabold tracking-[-0.03em]">
          Using FORMGRID
        </h1>
        {SECTIONS.map((s) => (
          <section key={s.title} className="mt-12 border-t border-line pt-6">
            <h2 className="text-[24px] font-bold tracking-tight">{s.title}</h2>
            {s.body.map((p, i) => (
              <p
                key={i}
                className="mt-3 max-w-[720px] text-[15.5px] leading-relaxed text-carbon/80"
              >
                {p}
              </p>
            ))}
          </section>
        ))}
      </article>
    </main>
  );
}
