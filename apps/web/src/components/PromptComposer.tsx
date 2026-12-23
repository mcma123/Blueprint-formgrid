import { useEffect, useRef, useState } from "react";
import { useConvexAuth } from "convex/react";
import { useNavigate } from "react-router";
import { ArrowRight, FileBox, ImagePlus, PenLine, X } from "lucide-react";
import { BUILDABLE_CATEGORIES, CATEGORY_LABEL, type BuildableCategory } from "../lib/format";
import { savePending } from "../lib/pendingPrompt";
import { checkAttachment, useStartDesign } from "../lib/startDesign";
import { errorText } from "../lib/errors";
import { cn } from "../lib/cn";

const PLACEHOLDERS = [
  "Describe a machine you want to build…",
  "Design an enclosure for a Raspberry Pi with ventilation and mounting holes…",
  "Create a 120 × 80 mm mounting plate with four M5 holes…",
  "Generate an electronics enclosure for a motor controller…",
];

const ATTACH = [
  { kind: "image", label: "Reference image", icon: ImagePlus, accept: ".png,.jpg,.jpeg,.webp" },
  { kind: "cad", label: "CAD file", icon: FileBox, accept: ".step,.stp,.stl,.glb" },
  {
    kind: "sketch",
    label: "Drawing or sketch",
    icon: PenLine,
    accept: ".pdf,.svg,.png,.jpg,.jpeg",
  },
] as const;

/**
 * The working hero input (§4.2): a real prompt that creates a project and starts the agent.
 * Signed-out users keep their prompt across sign-in; files can only be attached once signed in,
 * because uploads are stored inside a project the user owns.
 */
export function PromptComposer({ className }: { className?: string }) {
  const { isAuthenticated } = useConvexAuth();
  const start = useStartDesign();
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState("");
  const [category, setCategory] = useState<BuildableCategory>("electronics_enclosure");
  const [quality, setQuality] = useState<"standard" | "fine" | "finest">("standard");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ph, setPh] = useState(0);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (prompt) return;
    const t = setInterval(() => setPh((i) => (i + 1) % PLACEHOLDERS.length), 3800);
    return () => clearInterval(t);
  }, [prompt]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      const problem = checkAttachment(f);
      if (problem) {
        setError(problem);
        continue;
      }
      if (next.length >= 5) {
        setError("At most 5 attachments per message");
        break;
      }
      next.push(f);
    }
    setFiles(next);
  };

  const submit = async () => {
    const text = prompt.trim();
    if (!text) {
      setError("Describe what you want to design first.");
      return;
    }
    setError(null);
    if (!isAuthenticated) {
      savePending({ prompt: text, category, meshQuality: quality });
      navigate("/signin?next=compose");
      return;
    }
    setBusy(true);
    try {
      await start({ prompt: text, category, meshQuality: quality, files });
    } catch (e) {
      setError(errorText(e).message);
      setBusy(false);
    }
  };

  return (
    <form
      className={cn(
        "border border-white/70 bg-white text-carbon shadow-[0_1px_0_rgba(20,20,20,0.04)]",
        className,
      )}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor="hero-prompt" className="sr-only">
        Describe your design
      </label>
      <textarea
        id="hero-prompt"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
        }}
        rows={3}
        maxLength={8000}
        placeholder={PLACEHOLDERS[ph]}
        className="block w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[17px] leading-relaxed outline-none placeholder:text-steel/70"
      />
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-5 pb-2" aria-label="Attachments">
          {files.map((f, i) => (
            <li
              key={`${f.name}-${i}`}
              className="data flex items-center gap-1.5 border border-line bg-ice/60 px-2 py-1 text-[11px]"
            >
              {f.name}
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2.5">
        {ATTACH.map((a) => (
          <span key={a.kind}>
            <input
              ref={(el) => {
                inputs.current[a.kind] = el;
              }}
              type="file"
              multiple
              accept={a.accept}
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={!isAuthenticated}
              title={
                isAuthenticated ? `Attach ${a.label.toLowerCase()}` : "Sign in to attach files"
              }
              onClick={() => inputs.current[a.kind]?.click()}
              className="label-tech flex items-center gap-1.5 px-1.5 py-1 text-[10px] text-steel hover:text-carbon disabled:cursor-not-allowed disabled:opacity-40"
            >
              <a.icon size={14} strokeWidth={1.6} />
              {a.label}
            </button>
          </span>
        ))}
        <span className="mx-1 hidden h-5 w-px bg-line sm:block" />
        <label className="label-tech flex items-center gap-1.5 text-[10px] text-steel">
          Type
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as BuildableCategory)}
            className="data border border-line bg-white px-1.5 py-1 text-[11px] text-carbon normal-case tracking-normal"
          >
            {BUILDABLE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
            <option disabled>Architecture (Phase 3)</option>
          </select>
        </label>
        <label
          className="label-tech flex items-center gap-1.5 text-[10px] text-steel"
          title="Mesh fidelity of the 3D preview and mesh exports. STEP is exact either way."
        >
          Quality
          <select
            value={quality}
            onChange={(e) => setQuality(e.target.value as typeof quality)}
            className="data border border-line bg-white px-1.5 py-1 text-[11px] text-carbon normal-case tracking-normal"
          >
            <option value="standard">Standard mesh</option>
            <option value="fine">Fine mesh</option>
            <option value="finest">Finest mesh</option>
          </select>
        </label>
        <button
          type="submit"
          disabled={busy}
          className="label-tech ml-auto flex h-10 items-center gap-2 bg-carbon px-5 text-[11px] text-white hover:bg-active disabled:opacity-60"
        >
          {busy ? "Creating project…" : "Generate"}
          <ArrowRight size={15} />
        </button>
      </div>
      {error && (
        <p role="alert" className="border-t border-err/30 bg-err/5 px-5 py-2 text-[13px] text-err">
          {error}
        </p>
      )}
    </form>
  );
}
