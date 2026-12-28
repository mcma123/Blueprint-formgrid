import { useEffect } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { Button } from "../../components/ui/Button";

/**
 * "N changes · Apply & rebuild · Discard" (Phase 8). Shown while canvas edits are pending.
 * Apply is refused while the preview fails the same checks the backend runs.
 */
export function ApplyBar({
  count,
  labels,
  problems,
  busy,
  error,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onApply,
  onDiscard,
  className,
}: {
  count: number;
  labels: string[];
  problems: string[];
  busy: boolean;
  error: string | null;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onApply: () => void;
  onDiscard: () => void;
  className?: string;
}) {
  // Ctrl+Z / Ctrl+Y (and Ctrl+Shift+Z), except while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        onUndo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        onRedo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onUndo, onRedo]);
  if (count === 0 && !canRedo && !error) return null;
  return (
    <div
      data-testid="apply-bar"
      role="region"
      aria-label="Pending edits"
      className={
        "border border-[var(--ws-accent)] bg-[var(--ws-panel)] px-3 py-2 text-[12px] shadow-lg " +
        (className ?? "")
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="label-tech text-[10px] text-[var(--ws-accent)]">
          {count} {count === 1 ? "change" : "changes"} · preview, not built
        </span>
        <button
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          disabled={!canUndo}
          onClick={onUndo}
          className="p-1 text-[var(--ws-muted)] hover:text-[var(--ws-text)] disabled:opacity-30"
        >
          <Undo2 size={13} />
        </button>
        <button
          title="Redo (Ctrl+Y)"
          aria-label="Redo"
          disabled={!canRedo}
          onClick={onRedo}
          className="p-1 text-[var(--ws-muted)] hover:text-[var(--ws-text)] disabled:opacity-30"
        >
          <Redo2 size={13} />
        </button>
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" variant="wsGhost" onClick={onDiscard} disabled={busy || count === 0}>
            Discard
          </Button>
          <Button
            size="sm"
            onClick={onApply}
            disabled={busy || count === 0 || problems.length > 0}
            data-testid="apply-edits"
          >
            {busy ? "Sending…" : "Apply & rebuild"}
          </Button>
        </span>
      </div>
      {labels.length > 0 && (
        <p
          className="data mt-1 max-w-[60ch] truncate text-[10.5px] text-[var(--ws-muted)]"
          title={labels.join("\n")}
        >
          {labels.slice(-3).join(" · ")}
        </p>
      )}
      {problems.length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-[11px] text-err" data-testid="edit-problems">
          {problems.slice(0, 4).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-1 text-[11px] text-err">
          {error}
        </p>
      )}
    </div>
  );
}
