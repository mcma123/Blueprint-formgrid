import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import {
  Archive,
  ArchiveRestore,
  Copy,
  LayoutGrid,
  List,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Wordmark } from "../components/brand/Wordmark";
import { Button } from "../components/ui/Button";
import { Dialog } from "../components/ui/Dialog";
import { InvitesBanner, OrgsAndUsage, SharedProjects } from "./collab/DashboardCollab";
import { Input, Label, Select } from "../components/ui/Field";
import { Tabs } from "../components/ui/Tabs";
import {
  BUILDABLE_CATEGORIES,
  CATEGORY_LABEL,
  relativeTime,
  type BuildableCategory,
} from "../lib/format";
import { loadDemos, type DemoPart } from "../lib/demo";
import { useStartFromParameters } from "../lib/startDesign";
import { errorText } from "../lib/errors";
import { cn } from "../lib/cn";

type View = "recent" | "drafts" | "archived";

interface Row {
  _id: Id<"projects">;
  name: string;
  category: string;
  status: "draft" | "generating" | "ready" | "failed";
  archived: boolean;
  updatedAt: number;
  job: { status: string; stage: string; progress: number } | null;
  revision: { number: number; validationStatus: string } | null;
}

function StatusLine({ p }: { p: Row }) {
  if (p.status === "generating" && p.job) {
    return (
      <div className="flex items-center gap-2">
        <span className="h-1 w-16 overflow-hidden bg-line">
          <span
            className="block h-full bg-active"
            style={{ width: `${Math.round(p.job.progress * 100)}%` }}
          />
        </span>
        <span className="label-tech text-[9.5px] text-active">{p.job.stage}</span>
      </div>
    );
  }
  const map = {
    draft: ["Draft", "text-steel"],
    ready: [
      p.revision?.validationStatus === "geometry_validated"
        ? "Geometry validated"
        : "Built · check validation",
      p.revision?.validationStatus === "geometry_validated" ? "text-ok" : "text-warn",
    ],
    failed: ["Build failed", "text-err"],
    generating: ["Queued", "text-active"],
  } as const;
  const [label, cls] = map[p.status];
  return (
    <span className={cn("label-tech text-[9.5px]", cls)}>
      {label}
      {p.revision ? ` · rev ${p.revision.number}` : ""}
    </span>
  );
}

function ProjectActions({
  p,
  onRename,
  onDelete,
}: {
  p: Row;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const duplicate = useMutation(api.projects.duplicate);
  const setArchived = useMutation(api.projects.setArchived);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setOpen(false);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e).message);
    }
  };
  return (
    <div className="relative">
      <button
        aria-label={`Actions for ${p.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded p-1.5 text-steel hover:bg-black/5 hover:text-carbon"
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <ul
          role="menu"
          className="absolute right-0 z-20 mt-1 w-44 border border-line bg-white py-1 text-[13px] shadow-[0_8px_24px_rgba(20,20,20,0.08)]"
          onMouseLeave={() => setOpen(false)}
        >
          {[
            { icon: Pencil, label: "Rename", fn: async () => onRename() },
            { icon: Copy, label: "Duplicate", fn: () => duplicate({ projectId: p._id }) },
            p.archived
              ? {
                  icon: ArchiveRestore,
                  label: "Restore",
                  fn: () => setArchived({ projectId: p._id, archived: false }),
                }
              : {
                  icon: Archive,
                  label: "Archive",
                  fn: () => setArchived({ projectId: p._id, archived: true }),
                },
            { icon: Trash2, label: "Delete", fn: async () => onDelete(), danger: true },
          ].map((a) => (
            <li key={a.label} role="none">
              <button
                role="menuitem"
                onClick={() => void run(a.fn)}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-ice",
                  "danger" in a && "text-err",
                )}
              >
                <a.icon size={14} /> {a.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="absolute right-0 mt-1 w-56 bg-white text-[11px] text-err">
          {error}
        </p>
      )}
    </div>
  );
}

function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useMutation(api.projects.create);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<BuildableCategory>("mechanical");
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={open} onClose={onClose} title="New project">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const id = await create({ name, category });
            navigate(`/app/p/${id}`);
          } catch (err) {
            setError(errorText(err).message);
          }
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="np-name">Name</Label>
          <Input
            id="np-name"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="np-cat">Category</Label>
          <Select
            id="np-cat"
            value={category}
            onChange={(e) => setCategory(e.target.value as BuildableCategory)}
          >
            {BUILDABLE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
            <option disabled>Architecture (Phase 3)</option>
          </Select>
        </div>
        {error && (
          <p role="alert" className="text-[13px] text-err">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="dark">
            Create project
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RenameDialog({ project, onClose }: { project: Row | null; onClose: () => void }) {
  const rename = useMutation(api.projects.rename);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(project?.name ?? "");
    setError(null);
  }, [project]);
  return (
    <Dialog open={project !== null} onClose={onClose} title="Rename project">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!project) return;
          try {
            await rename({ projectId: project._id, name });
            onClose();
          } catch (err) {
            setError(errorText(err).message);
          }
        }}
      >
        <Input
          aria-label="Project name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        {error && (
          <p role="alert" className="text-[13px] text-err">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="dark">
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ project, onClose }: { project: Row | null; onClose: () => void }) {
  const remove = useMutation(api.projects.remove);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={project !== null} onClose={onClose} title="Delete project">
      <p className="text-[14px]">
        Delete <strong>{project?.name}</strong>, all of its revisions and every stored file? This
        cannot be undone.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-err">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          className="border-err bg-err hover:bg-[#b91c1c]"
          onClick={async () => {
            if (!project) return;
            try {
              await remove({ projectId: project._id });
              onClose();
            } catch (e) {
              setError(errorText(e).message);
            }
          }}
        >
          Delete permanently
        </Button>
      </div>
    </Dialog>
  );
}

export function Dashboard() {
  const viewer = useQuery(api.users.viewer);
  const { signOut } = useAuthActions();
  const [view, setView] = useState<View>("recent");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [category, setCategory] = useState<string>("");
  const [newOpen, setNewOpen] = useState(false);
  const [renaming, setRenaming] = useState<Row | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [templates, setTemplates] = useState<DemoPart[]>([]);
  const [templateBusy, setTemplateBusy] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const startFrom = useStartFromParameters();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    loadDemos().then(setTemplates, () => setTemplates([]));
  }, []);

  const { results, status, loadMore } = usePaginatedQuery(
    api.projects.list,
    {
      archived: view === "archived",
      ...(debounced.trim() ? { search: debounced.trim() } : {}),
      ...(category ? { category: category as BuildableCategory } : {}),
    },
    { initialNumItems: 24 },
  );
  const rows = useMemo(
    () =>
      (results as Row[]).filter(
        (p) => view !== "drafts" || p.status === "draft" || p.status === "failed",
      ),
    [results, view],
  );

  return (
    <div className="min-h-screen bg-[#f6f8fa]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-6 px-6">
          <Link to="/">
            <Wordmark />
          </Link>
          <span className="label-tech text-[10px] text-steel">Projects</span>
          <Link to="/app/train" className="label-tech text-[10px] text-steel hover:text-active">
            Train
          </Link>
          <Link to="/gallery" className="label-tech text-[10px] text-steel hover:text-active">
            Gallery
          </Link>
          <Link to="/app/billing" className="label-tech text-[10px] text-steel hover:text-active">
            Plan
          </Link>
          <div className="ml-auto flex items-center gap-4">
            <span className="data text-[12px] text-steel">{viewer?.username ?? ""}</span>
            <Button variant="ghost" size="sm" onClick={() => void signOut()}>
              <LogOut size={14} /> Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1400px] px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <h1 className="text-[44px] leading-none font-extrabold tracking-[-0.03em]">
              Your designs
            </h1>
            <p className="mt-2 text-[14px] text-steel">
              Every project keeps its conversation, specifications, revisions and files.
            </p>
          </div>
          <Button variant="dark" size="lg" onClick={() => setNewOpen(true)}>
            <Plus size={16} /> New project
          </Button>
        </div>

        <InvitesBanner />
        <SharedProjects />

        {templates.length > 0 && (
          <section aria-labelledby="tpl" className="mt-10">
            <h2 id="tpl" className="label-tech text-[10.5px] text-steel">
              Start from a template
            </h2>
            <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
              {templates.map((t) => (
                <button
                  key={t.id}
                  disabled={templateBusy !== null}
                  onClick={async () => {
                    setTemplateBusy(t.id);
                    setTemplateError(null);
                    try {
                      await startFrom({
                        name: t.title,
                        category: t.category as BuildableCategory,
                        componentType: t.componentType,
                        parameters: t.parameters,
                      });
                    } catch (e) {
                      setTemplateError(errorText(e).message);
                      setTemplateBusy(null);
                    }
                  }}
                  className="flex w-[230px] shrink-0 items-center gap-3 border border-line bg-white p-2 text-left hover:border-carbon disabled:opacity-50"
                >
                  <img src={`/demo/${t.id}.png`} alt="" className="h-14 w-16 object-cover" />
                  <span>
                    <span className="block text-[13px] font-semibold leading-tight">
                      {templateBusy === t.id ? "Creating…" : t.title}
                    </span>
                    <span className="data text-[10.5px] text-steel">
                      {t.measured.size.join("×")} mm
                    </span>
                  </span>
                </button>
              ))}
            </div>
            {templateError && (
              <p role="alert" className="text-[13px] text-err">
                {templateError}
              </p>
            )}
          </section>
        )}

        <div className="mt-10 flex flex-wrap items-center gap-3 border-b border-line">
          <Tabs
            tone="light"
            label="Project views"
            value={view}
            onChange={setView}
            items={[
              { id: "recent", label: "Recent" },
              { id: "drafts", label: "Drafts" },
              { id: "archived", label: "Archived" },
            ]}
          />
          <div className="ml-auto flex items-center gap-2 pb-2">
            <div className="relative">
              <Search size={14} className="absolute top-2.5 left-2.5 text-steel" />
              <Input
                aria-label="Search projects"
                placeholder="Search projects"
                className="h-8 w-56 pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select
              aria-label="Category"
              className="h-8 w-48"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {BUILDABLE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </Select>
            <div className="flex border border-line" role="group" aria-label="Layout">
              <button
                aria-pressed={layout === "grid"}
                aria-label="Grid view"
                onClick={() => setLayout("grid")}
                className={cn("p-1.5", layout === "grid" ? "bg-carbon text-white" : "text-steel")}
              >
                <LayoutGrid size={15} />
              </button>
              <button
                aria-pressed={layout === "list"}
                aria-label="List view"
                onClick={() => setLayout("list")}
                className={cn("p-1.5", layout === "list" ? "bg-carbon text-white" : "text-steel")}
              >
                <List size={15} />
              </button>
            </div>
          </div>
        </div>

        {status === "LoadingFirstPage" ? (
          <p className="label-tech mt-10 text-[11px] text-steel">Loading projects…</p>
        ) : rows.length === 0 ? (
          <div className="mt-10 border border-dashed border-steel/40 p-10 text-center">
            <p className="text-[15px]">
              {debounced
                ? "No project matches that search."
                : view === "archived"
                  ? "Nothing archived."
                  : "No projects yet."}
            </p>
            {view === "recent" && !debounced && (
              <p className="mt-2 text-[13px] text-steel">
                Create one, start from a template above, or describe a part on the{" "}
                <Link to="/" className="underline">
                  home page
                </Link>
                .
              </p>
            )}
          </div>
        ) : layout === "grid" ? (
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {rows.map((p) => (
              <li key={p._id} className="group relative flex flex-col border border-line bg-white">
                <Link
                  to={`/app/p/${p._id}`}
                  className="paper-grid flex aspect-[16/9] items-center justify-center border-b border-line"
                >
                  <span className="data text-[11px] text-steel">
                    {p.revision ? `REV ${p.revision.number}` : "NO GEOMETRY YET"}
                  </span>
                </Link>
                <div className="flex items-start gap-2 p-4">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/app/p/${p._id}`}
                      className="block truncate text-[15px] font-bold hover:underline"
                    >
                      {p.name}
                    </Link>
                    <p className="label-tech mt-1 text-[9.5px] text-steel">
                      {CATEGORY_LABEL[p.category] ?? p.category}
                    </p>
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <StatusLine p={p} />
                      <span className="data text-[10.5px] text-steel">
                        {relativeTime(p.updatedAt)}
                      </span>
                    </div>
                  </div>
                  <ProjectActions
                    p={p}
                    onRename={() => setRenaming(p)}
                    onDelete={() => setDeleting(p)}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <table className="mt-6 w-full border border-line bg-white text-left text-[13px]">
            <thead className="label-tech border-b border-line text-[9.5px] text-steel">
              <tr>
                {["Name", "Category", "Status", "Modified", ""].map((h) => (
                  <th key={h} className="px-4 py-2.5 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p._id} className="border-b border-line last:border-0 hover:bg-ice/40">
                  <td className="px-4 py-2.5">
                    <Link to={`/app/p/${p._id}`} className="font-semibold hover:underline">
                      {p.name}
                    </Link>
                  </td>
                  <td className="px-4 text-steel">{CATEGORY_LABEL[p.category] ?? p.category}</td>
                  <td className="px-4">
                    <StatusLine p={p} />
                  </td>
                  <td className="data px-4 text-[11px] text-steel">{relativeTime(p.updatedAt)}</td>
                  <td className="w-10 px-2">
                    <ProjectActions
                      p={p}
                      onRename={() => setRenaming(p)}
                      onDelete={() => setDeleting(p)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {status === "CanLoadMore" && (
          <div className="mt-6 text-center">
            <Button variant="outline" onClick={() => loadMore(24)}>
              Load more
            </Button>
          </div>
        )}
        <OrgsAndUsage />
      </main>
      <NewProjectDialog open={newOpen} onClose={() => setNewOpen(false)} />
      <RenameDialog project={renaming} onClose={() => setRenaming(null)} />
      <DeleteDialog project={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
