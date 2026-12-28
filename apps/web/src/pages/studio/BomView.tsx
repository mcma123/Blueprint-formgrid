import { useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Download } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { cn } from "../../lib/cn";
import { errorText } from "../../lib/errors";

const SOURCE_LABEL: Record<string, { label: string; tone: string }> = {
  measured: { label: "measured", tone: "text-ok" },
  specified: { label: "specified", tone: "text-[var(--ws-text)]" },
  computed: { label: "computed", tone: "text-[var(--ws-accent)]" },
  estimate: { label: "estimate", tone: "text-warn" },
  not_sourced: { label: "not sourced", tone: "text-[var(--ws-muted)]" },
  verified: { label: "verified", tone: "text-ok" },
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
  projectId,
  quantities,
  onQuantity,
}: {
  revisionId: Id<"designRevisions"> | undefined;
  projectName: string;
  projectId: Id<"projects">;
  /** Pending part quantities (Phase 8); present only when the user may edit this revision. */
  quantities?: Record<string, number>;
  onQuantity?: (componentId: string, quantity: number) => void;
}) {
  const data = useQuery(api.bom.forRevision, revisionId ? { revisionId } : "skip");
  const convex = useConvex();
  const addListing = useMutation(api.procurement.addListing);
  const [form, setForm] = useState({
    componentKey: "",
    supplier: "",
    sourceUrl: "",
    price: "",
    currency: "",
    availability: "",
    mpn: "",
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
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
          onClick={() =>
            void convex
              .query(api.bom.document, { revisionId })
              .then((md) => save(`${base}_notes.md`, "text/markdown", md))
          }
          className="label-tech ml-auto flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
        >
          <Download size={11} aria-hidden /> Project notes
        </button>
        <button
          onClick={() =>
            void convex
              .query(api.bom.graph, { revisionId })
              .then((g) => save(`${base}_graph.cypher`, "text/plain", g.cypher))
          }
          className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
          title="Optional knowledge graph (Neo4j Cypher)"
        >
          <Download size={11} aria-hidden /> Graph
        </button>
        <button
          onClick={() => save(`${base}.csv`, "text/csv", csv)}
          className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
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
              {bom.kind === "parts" && onQuantity && quantities?.[r.componentId] !== undefined ? (
                <td className="py-1 pr-3 align-top">
                  <QuantityStepper
                    id={r.componentId}
                    value={quantities[r.componentId]!}
                    built={r.quantity.value ?? quantities[r.componentId]!}
                    onChange={(q) => onQuantity(r.componentId, q)}
                  />
                </td>
              ) : (
                <Cell v={r.quantity} suffix={` ${r.quantityUnit}`} />
              )}
              <Cell v={r.material} />
              <Cell v={bom.kind === "building" ? r.extra : r.dimensions} />
              {bom.kind === "parts" && <Cell v={r.massG} suffix=" g" />}
              <Cell v={r.supplier} />
            </tr>
          ))}
        </tbody>
      </table>
      {bom.kind === "building" && (
        <p className="mt-2 text-[11px] text-[var(--ws-muted)]">
          Building quantities are measured from the IFC model; edit the floor plan (Architecture →
          Edit plan) and they update when the building is rebuilt.
        </p>
      )}
      <ul className="mt-3 list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--ws-muted)]">
        {bom.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <form
        className="mt-4 flex flex-wrap items-end gap-1.5 border-t border-[var(--ws-border)] pt-3"
        aria-label="Add a verified supplier listing"
        onSubmit={(e) => {
          e.preventDefault();
          setMsg(null);
          const price = form.price.trim() ? Number(form.price) : undefined;
          addListing({
            projectId,
            componentKey: form.componentKey,
            supplier: form.supplier,
            sourceUrl: form.sourceUrl,
            ...(price !== undefined ? { price } : {}),
            ...(form.currency.trim() ? { currency: form.currency.trim().toUpperCase() } : {}),
            ...(form.availability.trim() ? { availability: form.availability } : {}),
            ...(form.mpn.trim() ? { mpn: form.mpn } : {}),
          }).then(
            () =>
              setMsg({
                ok: true,
                text: "Listing saved with today's date; it shows in the BOM as verified.",
              }),
            (err: unknown) => setMsg({ ok: false, text: errorText(err).message }),
          );
        }}
      >
        <p className="label-tech w-full text-[9.5px] text-[var(--ws-muted)]">
          Add a supplier listing you checked (source URL required; nothing is filled in
          automatically)
        </p>
        <select
          aria-label="Component"
          required
          value={form.componentKey}
          onChange={(e) => setForm({ ...form, componentKey: e.target.value })}
          className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 py-1 text-[11px]"
        >
          <option value="">Component…</option>
          {bom.rows.map((r) => (
            <option key={r.componentId} value={r.componentId}>
              {r.name}
            </option>
          ))}
        </select>
        {(["supplier", "sourceUrl", "mpn", "price", "currency", "availability"] as const).map(
          (k) => (
            <input
              key={k}
              aria-label={k}
              placeholder={
                {
                  supplier: "Supplier",
                  sourceUrl: "https://… (source)",
                  mpn: "MPN",
                  price: "Price",
                  currency: "EUR",
                  availability: "Availability",
                }[k]
              }
              required={k === "supplier" || k === "sourceUrl"}
              value={form[k]}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              className={cn(
                "border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1.5 py-1 text-[11px]",
                k === "sourceUrl" ? "w-56" : k === "currency" ? "w-14" : "w-28",
              )}
            />
          ),
        )}
        <button
          type="submit"
          className="label-tech border border-[var(--ws-accent)] px-2 py-1 text-[9.5px]"
        >
          Save listing
        </button>
        {msg && (
          <p className={cn("w-full text-[11.5px]", msg.ok ? "text-ok" : "text-err")} role="status">
            {msg.text}
          </p>
        )}
      </form>
    </div>
  );
}

/** Part quantity (Phase 8): a pending edit until applied; the built quantity is shown beside it. */
function QuantityStepper({
  id,
  value,
  built,
  onChange,
}: {
  id: string;
  value: number;
  built: number;
  onChange: (q: number) => void;
}) {
  const set = (q: number) => {
    if (Number.isInteger(q) && q >= 1 && q <= 10000 && q !== value) onChange(q);
  };
  return (
    <span className="data flex items-center gap-1 text-[11.5px]">
      <button
        aria-label={`Fewer ${id}`}
        disabled={value <= 1}
        onClick={() => set(value - 1)}
        className="border border-[var(--ws-border)] px-1.5 disabled:opacity-30"
      >
        −
      </button>
      <input
        aria-label={`Quantity of ${id}`}
        data-testid={`bom-qty-${id}`}
        inputMode="numeric"
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        className="w-12 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 text-right"
      />
      <button
        aria-label={`More ${id}`}
        onClick={() => set(value + 1)}
        className="border border-[var(--ws-border)] px-1.5"
      >
        +
      </button>
      <span className="text-[10px] text-[var(--ws-muted)]">
        pcs{value !== built ? ` (built: ${built})` : ""}
      </span>
    </span>
  );
}
