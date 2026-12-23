/** Engine-generated demo catalogue (public/demo/catalog.json, built by `pnpm demo:assets`). */
export interface DemoPart {
  id: string;
  title: string;
  category: string;
  label: string;
  brief: string;
  componentType: "box" | "enclosure" | "plate" | "cylinder";
  parameters: Record<string, number>;
  engine: string;
  measured: { size: [number, number, number]; volumeMm3: number; faces: number };
  features: { name: string; type: string }[];
  parametersMm: { name: string; key: string; valueMm: number }[];
}

let cache: Promise<DemoPart[]> | null = null;

export function loadDemos(): Promise<DemoPart[]> {
  cache ??= fetch("/demo/catalog.json")
    .then((r) => {
      if (!r.ok) throw new Error(`demo catalogue: HTTP ${r.status}`);
      return r.json() as Promise<{ demos: DemoPart[] }>;
    })
    .then((j) => j.demos);
  return cache;
}
