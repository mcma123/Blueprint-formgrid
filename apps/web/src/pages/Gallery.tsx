import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import { ArrowLeft, GitBranch } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Wordmark } from "../components/brand/Wordmark";
import { ModelViewer } from "../components/viewer/ModelViewer";
import { Button } from "../components/ui/Button";
import { errorText } from "../lib/errors";

const COLORS = {
  background: "#16181c",
  model: "#b8c4d2",
  edge: "#0b0d10",
  selected: "#72b2f8",
  grid: "#2a2f36",
  section: "#3b4350",
};

const STATUS: Record<string, string> = {
  geometry_validated: "Geometry validated by the engine",
  requires_engineering_review: "Needs engineering review",
};

function Header() {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto flex h-16 max-w-[1400px] items-center justify-between px-6">
        <Link to="/">
          <Wordmark />
        </Link>
        <nav className="label-tech flex gap-6 text-[11px] text-steel">
          <Link to="/pricing" className="hover:text-carbon">
            Pricing
          </Link>
          <Link to="/app" className="hover:text-carbon">
            Open dashboard
          </Link>
        </nav>
      </div>
    </header>
  );
}

function useRemix() {
  const { isAuthenticated } = useConvexAuth();
  const remix = useMutation(api.gallery.remix);
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (id: Id<"gallerySubmissions">) => {
    if (!isAuthenticated) {
      navigate(`/signin?next=${encodeURIComponent(`/gallery/${id}`)}`);
      return;
    }
    setBusy(id);
    setError(null);
    try {
      const projectId = await remix({ submissionId: id });
      navigate(`/app/p/${projectId}`);
    } catch (e) {
      setError(errorText(e).message);
      setBusy(null);
    }
  };
  return { run, busy, error };
}

/** Community gallery (5.2.4): moderated designs that their owners chose to publish. */
export function Gallery() {
  const entries = useQuery(api.gallery.published);
  const { run, busy, error } = useRemix();
  return (
    <main className="paper-grid min-h-screen">
      <Header />
      <section className="mx-auto max-w-[1400px] px-6 py-16">
        <p className="label-tech text-[11px] text-active">Community gallery</p>
        <h1 className="mt-3 max-w-[820px] text-[clamp(36px,5vw,60px)] leading-[1] font-extrabold tracking-[-0.03em]">
          Designs people built with FORMGRID and chose to share.
        </h1>
        <p className="mt-5 max-w-[660px] text-[15px] leading-relaxed text-steel">
          Every entry was built and measured by the engine, offered by its owner and checked by a
          moderator before it appeared here. A remix copies the design into a new project of your
          own and rebuilds it; the original stays untouched.
        </p>
        {error && (
          <p role="alert" className="mt-6 text-[13px] text-err">
            {error}
          </p>
        )}
        {!entries ? (
          <p className="label-tech mt-10 text-steel">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="mt-10 text-[14px] text-steel" data-testid="gallery-empty">
            Nothing has been published yet. Owners can offer a design from the studio's Share
            dialog.
          </p>
        ) : (
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {entries.map((e) => (
              <article
                key={e.id}
                data-testid="gallery-entry"
                className="flex flex-col border border-line bg-white p-4"
              >
                <p className="label-tech text-[10px] text-steel">
                  {e.category.replace(/_/g, " ")} · by {e.ownerName}
                </p>
                <h2 className="mt-1 text-[17px] font-bold tracking-tight">{e.title}</h2>
                {e.description && (
                  <p className="mt-1 line-clamp-3 text-[13px] text-steel">{e.description}</p>
                )}
                <p className="data mt-2 text-[11px] text-steel">
                  {e.sizeMm.join(" × ")} mm · {STATUS[e.validationStatus] ?? e.validationStatus}
                </p>
                <div className="mt-auto flex gap-2 pt-4">
                  <Link
                    to={`/gallery/${e.id}`}
                    className="label-tech flex h-8 items-center border border-carbon px-3 text-[10px] hover:bg-carbon hover:text-white"
                  >
                    Open
                  </Link>
                  {e.allowRemix && (
                    <button
                      onClick={() => void run(e.id)}
                      disabled={busy !== null}
                      className="label-tech flex h-8 items-center gap-1.5 border border-line px-3 text-[10px] text-steel hover:border-carbon hover:text-carbon disabled:opacity-50"
                    >
                      <GitBranch size={13} /> {busy === e.id ? "Creating…" : "Remix"}
                    </button>
                  )}
                  <span className="data ml-auto self-center text-[10px] text-steel">
                    {e.remixCount} remix{e.remixCount === 1 ? "" : "es"}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

/** One published entry: 3D preview, measured facts and remix. */
export function GalleryEntry() {
  const { entryId } = useParams();
  const id = entryId as Id<"gallerySubmissions">;
  const entry = useQuery(api.gallery.entry, { submissionId: id });
  const preview = useAction(api.gallery.previewUrl);
  const [url, setUrl] = useState<string | null>(null);
  const { run, busy, error } = useRemix();
  useEffect(() => {
    if (!entry?.hasPreview) return;
    preview({ submissionId: id }).then(
      (r) => setUrl(r.url),
      () => setUrl(null),
    );
  }, [entry?.hasPreview, id, preview]);
  if (entry === undefined) return <div className="h-screen bg-workspace" />;
  return (
    <main className="ws flex h-screen flex-col">
      <header className="flex h-12 items-center gap-4 border-b border-[var(--ws-border)] px-4">
        <Link
          to="/gallery"
          aria-label="Back to the gallery"
          className="flex items-center gap-1 text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
        >
          <ArrowLeft size={15} />
        </Link>
        <Wordmark tone="light" className="scale-90" />
        <span className="label-tech text-[10px] text-[var(--ws-muted)]">Gallery · read only</span>
        <h1 className="text-sm font-semibold">{entry.title}</h1>
      </header>
      <div className="grid flex-1 lg:grid-cols-[1fr_340px]">
        <div className="relative">
          {url ? (
            <ModelViewer
              url={url}
              colors={COLORS}
              className="absolute inset-0"
              ariaLabel={`${entry.title} 3D model`}
            />
          ) : (
            <p className="label-tech p-6 text-[var(--ws-muted)]">
              {entry.hasPreview ? "Loading 3D preview…" : "No 3D preview for this entry."}
            </p>
          )}
        </div>
        <aside className="overflow-auto border-l border-[var(--ws-border)] bg-[var(--ws-panel)] p-5 text-[13px]">
          <p className="label-tech text-[10px] text-[var(--ws-muted)]">By {entry.ownerName}</p>
          {entry.description && <p className="mt-1">{entry.description}</p>}
          <p className="label-tech mt-6 text-[10px] text-[var(--ws-muted)]">
            Measured by the engine
          </p>
          <p className="data mt-1">{entry.sizeMm.join(" × ")} mm</p>
          <p className="mt-1">{STATUS[entry.validationStatus] ?? entry.validationStatus}</p>
          {entry.parameters.length > 0 && (
            <>
              <p className="label-tech mt-6 text-[10px] text-[var(--ws-muted)]">Parameters</p>
              <table className="mt-1 w-full">
                <tbody>
                  {entry.parameters.map((p) => (
                    <tr key={p.key + p.name}>
                      <td className="py-0.5 text-[var(--ws-muted)]">{p.name.replace(/_/g, " ")}</td>
                      <td className="data py-0.5 text-right">{p.valueMm} mm</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {entry.engineVersion && (
            <p className="data mt-6 text-[11px] text-[var(--ws-muted)]">
              SolidCraft {entry.engineVersion}
            </p>
          )}
          <div className="mt-6">
            {entry.allowRemix ? (
              <Button className="w-full" disabled={busy !== null} onClick={() => void run(id)}>
                <GitBranch size={14} /> {busy ? "Creating your copy…" : "Remix into my project"}
              </Button>
            ) : (
              <p className="text-[12px] text-[var(--ws-muted)]">
                The owner has not allowed remixes.
              </p>
            )}
            {error && (
              <p role="alert" className="mt-2 text-[12px] text-err">
                {error}
              </p>
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
