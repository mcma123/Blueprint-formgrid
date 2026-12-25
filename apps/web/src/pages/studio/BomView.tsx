import { useQuery } from "convex/react";
import { Download } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { cn } from "../../lib/cn";

const SOURCE_LABEL: Record<string, { label: string; tone: string }> = {
  measured: { label: "measured", tone: "text-ok" },
  specified: { label: "specified", tone: "text-[var(--ws-text)]" },
  computed: { label: "computed", tone: "text-[var(--ws-accent)]" },
  estimate: { label: "estimate", tone: "text-warn" },
  not_sourced: { label: "not sourced", tone: "text-[var(--ws-muted)]" },
};

function save(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Parts / Quantities mode (§5.7): the bill of materials the backend generates for THIS revision.
 * Every value shows where it came from; supplier columns stay empty and "not sourced" until a
 * sourcing step provides them with a citation and a verification date.
 */
export function BomView({
  revisionId,
  projectName,
}: {
  revisionId: Id<"designRevisions"> | undefined;
  projectName: string;
}) {
  const data = useQuery(api.bom.forRevision, revisionId ? { revisionId } : "skip");
  if (!revisionId)
    return <p className="p-6 text-[13px] text-[var(--ws-muted)]">Nothing built yet.</p>;
  if (data === undefined)
    return <p className="label-tech p-6 text-[10px] text-[var(--ws-muted)]">Loading…</p>;
  const { bom, csv } = data;
  const base = `${projectName.replace(/[^A-Za-z0-9_-]+/g, "_")}_rev${bom.revisionNumber}_${bom.kind === "building" ? "quantities" : "bom"}`;
  const Cell = ({
    v,
    suffix = "",
  }: {
    v: { value: unknown; source: string; note?: string | undefined };
    suffix?: string;
  }) => (
    <td className="py-1.5 pr-3 align-top" title={v.note}>
      <span className="data">{v.value === null ? "—" : `${String(v.value)}${suffix}`}</span>
      <span className={cn("label-tech ml-1.5 text-[8.5px]", SOURCE_LABEL[v.source]?.tone)}>
        {SOURCE_LABEL[v.source]?.label}
      </span>
    </td>
  );
  return (
    <div className="h-full overflow-auto p-4 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="label-tech text-[11px]">
          {bom.kind === "building" ? "Quantities" : "Bill of materials"} · revision{" "}
          {bom.revisionNumber}
        </h2>
        <button
          onClick={() => save(`${base}.csv`, "text/csv", csv)}
          className="label-tech ml-auto flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
        >
          <Download size={11} aria-hidden /> CSV
        </button>
        <button
          onClick={() => save(`${base}.json`, "application/json", JSON.stringify(bom, null, 2))}
          className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
        >
          <Download size={11} aria-hidden /> JSON
        </button>
      </div>
      <table className="mt-3 w-full">
        <thead>
          <tr className="label-tech border-b border-[var(--ws-border)] text-left text-[9.5px] text-[var(--ws-muted)]">
            <th className="py-1.5 pr-3 font-normal">ID</th>
            <th className="pr-3 font-normal">Name</th>
            <th className="pr-3 font-normal">Category</th>
            <th className="pr-3 font-normal">Quantity</th>
            <th className="pr-3 font-normal">Material</th>
            <th className="pr-3 font-normal">
              {bom.kind === "building" ? "Volume" : "Dimensions"}
            </th>
            {bom.kind === "parts" && <th className="pr-3 font-normal">Mass</th>}
            <th className="pr-3 font-normal">Supplier · price</th>
          </tr>
        </thead>
        <tbody>
          {bom.rows.map((r) => (
            <tr key={r.componentId} className="border-b border-[var(--ws-border)]">
              <td className="data py-1.5 pr-3 align-top">{r.componentId}</td>
              <td className="py-1.5 pr-3 align-top font-semibold">{r.name}</td>
              <td className="data py-1.5 pr-3 align-top text-[var(--ws-muted)]">{r.category}</td>
              <Cell v={r.quantity} suffix={` ${r.quantityUnit}`} />
              <Cell v={r.material} />
              <Cell v={bom.kind === "building" ? r.extra : r.dimensions} />
              {bom.kind === "parts" && <Cell v={r.massG} suffix=" g" />}
              <Cell v={r.supplier} />
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="mt-3 list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--ws-muted)]">
        {bom.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}
