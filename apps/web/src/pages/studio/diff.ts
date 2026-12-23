import type { SpecDiff } from "@formgrid/design-schema";
import type { ChangeLike } from "./labels";

/** Same shape as the backend's change summary (convex/lib/build.ts `summarize`). */
export function summarizeDiff(d: SpecDiff): ChangeLike {
  return {
    typeChanged: d.typeChanged,
    fromType: d.fromType,
    toType: d.toType,
    changes: d.all.map((c) => ({
      key: c.key,
      group: c.group,
      ...(c.from !== undefined ? { from: c.from } : {}),
      ...(c.to !== undefined ? { to: c.to } : {}),
    })),
    addedGroups: d.addedGroups,
    removedGroups: d.removedGroups,
    materialChanged: d.materialChanged,
  };
}
