import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { errorText } from "../../lib/errors";

const DECISION: Record<string, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  comment: "Comment",
};

/**
 * Reviews of one revision (5.3): every record names the person, their role and the time. An
 * approval records that person's decision only; it does not certify the design, and declared
 * credentials are not verified by FORMGRID.
 */
export function ReviewsPanel({ revisionId }: { revisionId: Id<"designRevisions"> }) {
  const data = useQuery(api.reviews.forRevision, { revisionId });
  const submit = useMutation(api.reviews.submit);
  const [decision, setDecision] = useState<"approved" | "changes_requested" | "comment">("comment");
  const [comment, setComment] = useState("");
  const [pro, setPro] = useState(false);
  const [discipline, setDiscipline] = useState("");
  const [body, setBody] = useState("");
  const [number, setNumber] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const field =
    "w-full border border-[var(--ws-border)] bg-[var(--ws-raised)] px-2 py-1 text-[12px] text-[var(--ws-text)]";
  return (
    <section aria-label="Reviews" className="border-t border-[var(--ws-border)] p-3 text-[12px]">
      <h2 className="label-tech text-[9.5px] text-[var(--ws-muted)]">Reviews</h2>
      <p className="mt-1 text-[var(--ws-muted)]">
        {data.summary.approvals.length
          ? `Approved by ${data.summary.approvals.map((a) => a.reviewer).join(", ")}`
          : "No approvals"}
        {data.summary.changesRequested
          ? ` · ${data.summary.changesRequested} asking for changes`
          : ""}
        . Not a certification.
      </p>
      <ol className="mt-2 space-y-2">
        {data.reviews.map((r) => (
          <li key={r._id} className="border-l-2 border-[var(--ws-border)] pl-2">
            <span className="font-semibold">{r.reviewerName}</span>{" "}
            <span className="data text-[10.5px] text-[var(--ws-muted)]">
              {r.reviewerRole} · {new Date(r.createdAt).toLocaleString()}
            </span>
            <div>
              <span
                className={
                  r.decision === "approved"
                    ? "text-ok"
                    : r.decision === "changes_requested"
                      ? "text-warn"
                      : ""
                }
              >
                {DECISION[r.decision]}
              </span>
              {r.comment ? `: ${r.comment}` : ""}
            </div>
            {r.professional && (
              <div className="data text-[10.5px] text-[var(--ws-muted)]">
                Declared: {r.professional.discipline}, {r.professional.registrationBody}{" "}
                {r.professional.registrationNumber} (not verified by FORMGRID)
              </div>
            )}
          </li>
        ))}
      </ol>
      {data.canReview && (
        <form
          className="mt-3 space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr(null);
            setBusy(true);
            try {
              await submit({
                revisionId,
                decision,
                comment,
                ...(pro
                  ? {
                      professional: {
                        discipline,
                        registrationBody: body,
                        registrationNumber: number,
                      },
                    }
                  : {}),
              });
              setComment("");
            } catch (x) {
              setErr(errorText(x).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <select
            aria-label="Review decision"
            value={decision}
            onChange={(e) => setDecision(e.target.value as typeof decision)}
            className={field}
          >
            <option value="comment">Comment</option>
            <option value="changes_requested">Request changes</option>
            <option value="approved">Approve this revision</option>
          </select>
          <textarea
            aria-label="Review comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            className={field}
          />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={pro} onChange={(e) => setPro(e.target.checked)} /> Add
            my professional registration
          </label>
          {pro && (
            <div className="grid grid-cols-3 gap-1">
              <input
                aria-label="Discipline"
                placeholder="Discipline"
                value={discipline}
                onChange={(e) => setDiscipline(e.target.value)}
                className={field}
              />
              <input
                aria-label="Registration body"
                placeholder="Body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className={field}
              />
              <input
                aria-label="Registration number"
                placeholder="Number"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                className={field}
              />
            </div>
          )}
          <Button type="submit" variant="ws" className="w-full" disabled={busy}>
            Record review
          </Button>
          {err && <p className="text-err">{err}</p>}
        </form>
      )}
    </section>
  );
}
