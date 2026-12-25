export function mm(n: number, digits = 2): string {
  return `${Number(n.toFixed(digits))} mm`;
}

export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} d ago`;
  return new Date(ts).toLocaleDateString();
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const CATEGORY_LABEL: Record<string, string> = {
  mechanical: "Mechanical part",
  electronics_enclosure: "Electronics enclosure",
  product: "Product",
  robotics: "Robotics component",
  industrial_machinery: "Industrial machinery",
  architectural: "Architecture",
  structural_concept: "Structural concept",
};

/** Categories an engine pipeline can build: SolidCraft parts (Phase 1) and IFC buildings (Phase 3). */
export const BUILDABLE_CATEGORIES = [
  "mechanical",
  "electronics_enclosure",
  "product",
  "industrial_machinery",
  "robotics",
  "architectural",
] as const;
export type BuildableCategory = (typeof BUILDABLE_CATEGORIES)[number];
