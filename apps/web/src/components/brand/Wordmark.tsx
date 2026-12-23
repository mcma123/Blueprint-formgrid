import { cn } from "../../lib/cn";

export const PRODUCT_NAME = (import.meta.env.VITE_PRODUCT_NAME as string | undefined) ?? "FORMGRID";

/** Original geometric wordmark: a drafting-frame glyph + wide Orbitron lettering (§3.3). */
export function Wordmark({
  className,
  tone = "dark",
}: {
  className?: string;
  tone?: "dark" | "light";
}) {
  const c = tone === "light" ? "#ffffff" : "#141414";
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)} aria-label={PRODUCT_NAME}>
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
        <path d="M2 20V2h15" stroke={c} strokeWidth="2.4" fill="none" strokeLinecap="square" />
        <path d="M2 11h11" stroke={c} strokeWidth="2.4" fill="none" strokeLinecap="square" />
        <path d="M17 6v14M10 20h10" stroke="#72B2F8" strokeWidth="1.2" fill="none" />
        <circle cx="17" cy="20" r="1.6" fill="#72B2F8" />
      </svg>
      <span
        className="font-[family-name:var(--font-brand)] text-[15px] font-bold tracking-[0.32em]"
        style={{ color: c }}
      >
        {PRODUCT_NAME}
      </span>
    </span>
  );
}
