import { stairRect, toMetres, type BuildingSpecification } from "./building.js";
import type { FormBuildingSpecification, FormElement, FormOutline, Pt } from "./building-form.js";

/**
 * "Make free-form" (Phase 10, ADR-018): a room-based building (1.0) as an equivalent free-form
 * building (2.0, metres), so it can be reshaped by hand. It reproduces what the BIM worker
 * builds for 1.0 (apps/bim-worker/src/formgrid_bim/layout.py + build.py):
 * - exterior walls: the footprint boundary, as one closed ring wall per ring (mitred corners);
 * - interior walls: room edges not on the boundary, merged into straight runs;
 * - spaces: each room rectangle minus the wall bodies (and any stair void) around it;
 * - slab: the footprint grown by half the exterior wall; roof: grown by that plus the overhang,
 *   less what the storey above covers; stair voids cut the upper slab.
 * Everything here is rectilinear, so regions are exact unions of cells on a compressed grid
 * (a mitred buffer of a union of rectangles is the union of the grown rectangles).
 */

type Rect = { x0: number; y0: number; x1: number; y1: number };
const r9 = (n: number) => Math.round(n * 1e9) / 1e9;
const grow = (r: Rect, d: number): Rect => ({
  x0: r.x0 - d,
  y0: r.y0 - d,
  x1: r.x1 + d,
  y1: r.y1 + d,
});

/** Closed rings (outer counter-clockwise, holes clockwise) of a region given by an inside test on a grid. */
function regionRings(
  xs: number[],
  ys: number[],
  inside: (cx: number, cy: number) => boolean,
): Pt[][] {
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const cell: boolean[][] = [];
  for (let i = 0; i < nx; i++) {
    cell.push([]);
    for (let j = 0; j < ny; j++)
      cell[i]!.push(inside((xs[i]! + xs[i + 1]!) / 2, (ys[j]! + ys[j + 1]!) / 2));
  }
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && cell[i]![j]!;
  // Directed boundary edges with the region on their left (so outer rings run anticlockwise).
  const next = new Map<string, Pt[]>();
  const key = (p: Pt) => `${p[0]},${p[1]}`;
  const push = (a: Pt, b: Pt) => next.set(key(a), [...(next.get(key(a)) ?? []), b]);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      if (!at(i, j)) continue;
      const [x0, x1, y0, y1] = [xs[i]!, xs[i + 1]!, ys[j]!, ys[j + 1]!];
      if (!at(i, j - 1)) push([x0, y0], [x1, y0]);
      if (!at(i + 1, j)) push([x1, y0], [x1, y1]);
      if (!at(i, j + 1)) push([x1, y1], [x0, y1]);
      if (!at(i - 1, j)) push([x0, y1], [x0, y0]);
    }
  const rings: Pt[][] = [];
  while (next.size) {
    const [k0, outs] = next.entries().next().value as [string, Pt[]];
    const start = k0.split(",").map(Number) as Pt;
    const ring: Pt[] = [start];
    let cur = start;
    let out = outs;
    for (let guard = 0; guard < 100000; guard++) {
      const nb = out.shift()!;
      if (!out.length) next.delete(key(cur));
      if (nb[0] === start[0] && nb[1] === start[1]) break;
      ring.push(nb);
      cur = nb;
      out = next.get(key(cur)) ?? [];
      if (!out.length) break;
    }
    rings.push(dropCollinear(ring));
  }
  return rings.filter((r) => r.length >= 3);
}

function dropCollinear(ring: Pt[]): Pt[] {
  const n = ring.length;
  return ring.filter((b, i) => {
    const a = ring[(i - 1 + n) % n]!;
    const c = ring[(i + 1) % n]!;
    return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-12;
  });
}

const signedArea = (r: Pt[]) =>
  r.reduce(
    (s, p, i) => s + p[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * p[1],
    0,
  ) / 2;

function pointIn(p: Pt, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

const ringOutline = (ring: Pt[]): FormOutline => ({
  shape: "path",
  start: ring[0]!,
  segments: [...ring.slice(1), ring[0]!].map((to) => ({ type: "line" as const, to })),
});

/** Regions as outlines grouped into outer rings with their holes. */
function regions(
  rects: Rect[],
  minus: Rect[] = [],
): { outline: FormOutline; holes: FormOutline[]; area: number }[] {
  const all = [...rects, ...minus];
  const xs = [...new Set(all.flatMap((r) => [r9(r.x0), r9(r.x1)]))].sort((a, b) => a - b);
  const ys = [...new Set(all.flatMap((r) => [r9(r.y0), r9(r.y1)]))].sort((a, b) => a - b);
  const inR = (r: Rect, x: number, y: number) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1;
  const rings = regionRings(
    xs,
    ys,
    (x, y) => rects.some((r) => inR(r, x, y)) && !minus.some((r) => inR(r, x, y)),
  );
  const outers = rings.filter((r) => signedArea(r) > 0);
  const holes = rings.filter((r) => signedArea(r) < 0);
  return outers.map((o) => {
    const mine = holes.filter((h) => pointIn(h[0]!, o));
    return {
      outline: ringOutline(o),
      holes: mine.map(ringOutline),
      area: signedArea(o) + mine.reduce((s, h) => s + signedArea(h), 0),
    };
  });
}

interface WallRun {
  a: Pt;
  b: Pt;
  t: number;
}

/** Interior walls: unit grid edges between two room cells that lie on some room's edge. */
function interiorRuns(rects: Rect[], t: number): WallRun[] {
  const xs = [...new Set(rects.flatMap((r) => [r9(r.x0), r9(r.x1)]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [r9(r.y0), r9(r.y1)]))].sort((a, b) => a - b);
  const inside = (x: number, y: number) =>
    rects.some((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1);
  const onEdge = (horizontal: boolean, c: number, lo: number, hi: number) =>
    rects.some((r) =>
      horizontal
        ? (Math.abs(r.y0 - c) < 1e-9 || Math.abs(r.y1 - c) < 1e-9) &&
          r.x0 <= lo + 1e-9 &&
          r.x1 >= hi - 1e-9
        : (Math.abs(r.x0 - c) < 1e-9 || Math.abs(r.x1 - c) < 1e-9) &&
          r.y0 <= lo + 1e-9 &&
          r.y1 >= hi - 1e-9,
    );
  const pieces: WallRun[] = [];
  for (const y of ys)
    for (let i = 0; i + 1 < xs.length; i++) {
      const [x0, x1] = [xs[i]!, xs[i + 1]!];
      const cx = (x0 + x1) / 2;
      if (inside(cx, y - 1e-7) && inside(cx, y + 1e-7) && onEdge(true, y, x0, x1))
        pieces.push({ a: [x0, y], b: [x1, y], t });
    }
  for (const x of xs)
    for (let j = 0; j + 1 < ys.length; j++) {
      const [y0, y1] = [ys[j]!, ys[j + 1]!];
      const cy = (y0 + y1) / 2;
      if (inside(x - 1e-7, cy) && inside(x + 1e-7, cy) && onEdge(false, x, y0, y1))
        pieces.push({ a: [x, y0], b: [x, y1], t });
    }
  // Merge collinear pieces through points where nothing else meets them (degree 2).
  const degree = new Map<string, number>();
  const k = (p: Pt) => `${p[0]},${p[1]}`;
  for (const p of pieces) for (const e of [p.a, p.b]) degree.set(k(e), (degree.get(k(e)) ?? 0) + 1);
  const merged: WallRun[] = [];
  const used = new Set<WallRun>();
  for (const p of pieces) {
    if (used.has(p)) continue;
    used.add(p);
    let { a, b } = p;
    const horizontal = a[1] === b[1];
    for (let grew = true; grew;) {
      grew = false;
      for (const q of pieces) {
        if (used.has(q) || (q.a[1] === q.b[1]) !== horizontal) continue;
        if (k(q.a) === k(b) && degree.get(k(b)) === 2) {
          b = q.b;
          used.add(q);
          grew = true;
        } else if (k(q.b) === k(a) && degree.get(k(a)) === 2) {
          a = q.a;
          used.add(q);
          grew = true;
        }
      }
    }
    merged.push({ a, b, t });
  }
  return merged;
}

/** Distance along a polyline (closed when `closed`) to point p, or null when p is not on it. */
function distanceAlong(pts: Pt[], closed: boolean, p: Pt): number | null {
  const ring = closed ? [...pts, pts[0]!] : pts;
  let acc = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[i + 1]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len);
    const q: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (t >= -1e-9 && t <= 1 + 1e-9 && Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6)
      return acc + t * len;
    acc += len;
  }
  return null;
}

export function buildingToForm(spec: BuildingSpecification): FormBuildingSpecification {
  const m = (v: number) => r9(toMetres(v, spec.units));
  const b = spec.building;
  const te = m(b.walls.exteriorThickness);
  const ti = m(b.walls.interiorThickness);
  const slabT = b.slab?.thickness !== undefined ? m(b.slab.thickness) : 0.2;
  const roofT = b.roof?.thickness !== undefined ? m(b.roof.thickness) : 0.25;
  const overhang = b.roof?.overhang !== undefined ? m(b.roof.overhang) : 0;
  const mat = (k: string, d: string) => b.materials?.[k] ?? d;
  const elements: FormElement[] = [];
  const openings: FormBuildingSpecification["building"]["openings"] = [];
  const spaces: FormBuildingSpecification["building"]["spaces"] = [];
  const ordered = [...b.storeys].sort((p, q) => p.elevation - q.elevation);
  const rectsOf = (st: (typeof b.storeys)[number]) =>
    st.rooms.map((r) => ({ x0: m(r.x), y0: m(r.y), x1: m(r.x + r.width), y1: m(r.y + r.depth) }));
  const voidsTo = (id: string) =>
    b.stairs
      .filter((s) => s.to === id)
      .map((s) => {
        const q = stairRect(s);
        return { x0: m(q.x0), y0: m(q.y0), x1: m(q.x1), y1: m(q.y1) };
      });

  ordered.forEach((st, si) => {
    const rects = rectsOf(st);
    const lv = st.id;
    const h = m(st.height);
    // Walls: one closed ring wall per footprint ring, then the interior runs.
    const walls: { id: string; pts: Pt[]; closed: boolean; t: number }[] = [];
    for (const reg of regions(rects))
      for (const o of [reg.outline, ...reg.holes]) {
        if (o.shape !== "path") continue;
        const pts = [o.start, ...o.segments.map((s) => s.to)].slice(0, -1);
        const id = `${st.id}_EW${walls.length + 1}`;
        walls.push({ id, pts, closed: true, t: te });
        elements.push({
          id,
          name: `Exterior wall ${walls.length}${ordered.length > 1 ? ` (${st.name})` : ""}`,
          role: "wall",
          level: lv,
          material: mat("exteriorWall", "Masonry"),
          geometry: {
            type: "wall",
            path: {
              start: pts[0]!,
              segments: [...pts.slice(1), pts[0]!].map((to) => ({ type: "line" as const, to })),
            },
            thickness: te,
            height: h,
            base: 0,
          },
        });
      }
    for (const run of interiorRuns(rects, ti)) {
      const id = `${st.id}_IW${walls.length + 1}`;
      // Pushed out by half a thickness at both ends, as layout.WallLine.extended (closes corners).
      const len = Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
      const [ux, uy] = [(run.b[0] - run.a[0]) / len, (run.b[1] - run.a[1]) / len];
      run.a = [r9(run.a[0] - (ux * ti) / 2), r9(run.a[1] - (uy * ti) / 2)];
      run.b = [r9(run.b[0] + (ux * ti) / 2), r9(run.b[1] + (uy * ti) / 2)];
      walls.push({ id, pts: [run.a, run.b], closed: false, t: ti });
      elements.push({
        id,
        name: `Interior wall ${walls.length}${ordered.length > 1 ? ` (${st.name})` : ""}`,
        role: "wall",
        level: lv,
        material: mat("interiorWall", "Plasterboard partition"),
        geometry: {
          type: "wall",
          path: { start: run.a, segments: [{ type: "line", to: run.b }] },
          thickness: ti,
          height: h,
          base: 0,
        },
      });
    }
    // Wall bodies (each centreline segment grown by half its thickness all round, as layout.py).
    const bodies: Rect[] = walls.flatMap((w) => {
      const ring = w.closed ? [...w.pts, w.pts[0]!] : w.pts;
      return ring.slice(0, -1).map((a, i) => {
        const c = ring[i + 1]!;
        const bx = {
          x0: Math.min(a[0], c[0]),
          y0: Math.min(a[1], c[1]),
          x1: Math.max(a[0], c[0]),
          y1: Math.max(a[1], c[1]),
        };
        // Open (interior) runs were already lengthened by t/2 at each end: widen them only.
        if (w.closed) return grow(bx, w.t / 2);
        return bx.x0 === bx.x1
          ? { ...bx, x0: bx.x0 - w.t / 2, x1: bx.x1 + w.t / 2 }
          : { ...bx, y0: bx.y0 - w.t / 2, y1: bx.y1 + w.t / 2 };
      });
    });
    const voids = voidsTo(st.id);
    st.rooms.forEach((r, ri) => {
      const net = regions([rects[ri]!], [...bodies, ...voids]).sort((p, q) => q.area - p.area)[0];
      if (net)
        spaces.push({
          id: r.id,
          name: r.name,
          type: r.type,
          level: lv,
          outline: net.outline,
          ...(net.holes.length ? { holes: net.holes } : {}),
        });
    });
    // Openings: centre on the room side, then the wall run that carries it.
    for (const o of st.openings) {
      const room = st.rooms.find((x) => x.id === o.room)!;
      const rc = rects[st.rooms.indexOf(room)]!;
      const [a, c]: [Pt, Pt] =
        o.side === "south"
          ? [
              [rc.x0, rc.y0],
              [rc.x1, rc.y0],
            ]
          : o.side === "north"
            ? [
                [rc.x0, rc.y1],
                [rc.x1, rc.y1],
              ]
            : o.side === "west"
              ? [
                  [rc.x0, rc.y0],
                  [rc.x0, rc.y1],
                ]
              : [
                  [rc.x1, rc.y0],
                  [rc.x1, rc.y1],
                ];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const d = m(o.offset) + m(o.width) / 2;
      const centre: Pt = [
        r9(a[0] + ((c[0] - a[0]) * d) / len),
        r9(a[1] + ((c[1] - a[1]) * d) / len),
      ];
      for (const w of walls) {
        const at = distanceAlong(w.pts, w.closed, centre);
        if (at === null) continue;
        openings.push({
          id: o.id,
          kind: o.kind,
          host: w.id,
          distance: r9(at),
          width: m(o.width),
          height: m(o.height),
          ...(o.sill !== undefined ? { sill: m(o.sill) } : {}),
        });
        break;
      }
    }
    // Slab under the storey (stair voids cut it), roof over what the storey above leaves open.
    const slabRegions = regions(rects.map((x) => grow(x, te / 2)));
    slabRegions.forEach((reg, k) => {
      const cuts = voids.map((v) => ({
        type: "box" as const,
        min: [v.x0, v.y0, -slabT - 0.1] as [number, number, number],
        max: [v.x1, v.y1, 0.1] as [number, number, number],
      }));
      elements.push({
        id: `${st.id}_SLAB${k + 1}`,
        name: `Floor slab ${st.name}${slabRegions.length > 1 ? ` ${k + 1}` : ""}`,
        role: "slab",
        level: lv,
        material: mat("slab", "Concrete"),
        geometry: {
          type: "extrusion",
          outline: reg.outline,
          ...(reg.holes.length ? { holes: reg.holes } : {}),
          base: -slabT,
          height: slabT,
        },
        ...(cuts.length ? { cuts } : {}),
      });
    });
    const up = ordered[si + 1];
    const roofRegions = regions(
      rects.map((x) => grow(x, te / 2 + overhang)),
      up ? rectsOf(up).map((x) => grow(x, te / 2)) : [],
    );
    roofRegions.forEach((reg, k) =>
      elements.push({
        id: `${st.id}_ROOF${k + 1}`,
        name: up ? `Roof over ${st.name}${roofRegions.length > 1 ? ` ${k + 1}` : ""}` : "Roof",
        role: "roof",
        level: lv,
        material: mat("roof", "Concrete"),
        geometry: {
          type: "extrusion",
          outline: reg.outline,
          ...(reg.holes.length ? { holes: reg.holes } : {}),
          base: h,
          height: roofT,
        },
      }),
    );
    // Structure: columns and beams as before.
    for (const c of st.structure?.columns ?? []) {
      const sz = m(c.size);
      elements.push({
        id: c.id,
        name: `Column ${c.id}`,
        role: "column",
        level: lv,
        material: mat("structure", "Steel"),
        geometry: {
          type: "extrusion",
          outline: {
            shape: "path",
            start: [m(c.x) - sz / 2, m(c.y) - sz / 2],
            segments: [
              { type: "line", to: [m(c.x) + sz / 2, m(c.y) - sz / 2] },
              { type: "line", to: [m(c.x) + sz / 2, m(c.y) + sz / 2] },
              { type: "line", to: [m(c.x) - sz / 2, m(c.y) + sz / 2] },
              { type: "line", to: [m(c.x) - sz / 2, m(c.y) - sz / 2] },
            ],
          },
          base: 0,
          height: h,
        },
      });
    }
    for (const bm of st.structure?.beams ?? [])
      elements.push({
        id: bm.id,
        name: `Beam ${bm.id}`,
        role: "beam",
        level: lv,
        material: mat("structure", "Steel"),
        geometry: {
          type: "wall",
          path: {
            start: [m(bm.from[0]), m(bm.from[1])],
            segments: [{ type: "line", to: [m(bm.to[0]), m(bm.to[1])] }],
          },
          thickness: m(bm.width),
          height: m(bm.depth),
          base: r9(h - m(bm.depth)),
        },
      });
  });

  return {
    schemaVersion: "2.0",
    projectType: "architectural",
    name: spec.name,
    units: "m",
    ...(spec.site ? { site: spec.site } : {}),
    building: {
      ...(b.name ? { name: b.name } : {}),
      levels: ordered.map((s) => ({
        id: s.id,
        name: s.name,
        elevation: m(s.elevation),
        height: m(s.height),
      })),
      elements,
      spaces,
      openings,
      stairs: b.stairs.map((s) => ({
        id: s.id,
        from: s.from,
        to: s.to,
        x: m(s.x),
        y: m(s.y),
        width: m(s.width),
        length: m(s.length),
        direction: s.direction,
      })),
    },
    requirements: spec.requirements,
    assumptions: [
      ...spec.assumptions,
      "converted from a room layout to a free-form building",
    ].slice(0, 50),
    unresolvedQuestions: spec.unresolvedQuestions,
  };
}
