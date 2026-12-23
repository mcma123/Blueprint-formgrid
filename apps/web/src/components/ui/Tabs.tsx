import { useId, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
}

/** WAI-ARIA tablist with arrow-key navigation. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className,
  tone = "ws",
  label,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  tone?: "ws" | "dark" | "light";
  label: string;
}) {
  const base = useId();
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = items[(i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length]!;
    onChange(next.id);
    document.getElementById(`${base}-${next.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={cn("flex gap-0.5", className)}>
      {items.map((t, i) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            id={`${base}-${t.id}`}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() => onChange(t.id)}
            className={cn(
              "label-tech whitespace-nowrap border-b-2 px-3 py-2 text-[10.5px] transition-colors",
              tone === "ws" &&
                (active
                  ? "border-[var(--ws-accent)] text-[var(--ws-text)]"
                  : "border-transparent text-[var(--ws-muted)] hover:text-[var(--ws-text)]"),
              tone === "dark" &&
                (active
                  ? "border-blueprint text-white"
                  : "border-transparent text-white/50 hover:text-white"),
              tone === "light" &&
                (active
                  ? "border-active text-carbon"
                  : "border-transparent text-steel hover:text-carbon"),
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
