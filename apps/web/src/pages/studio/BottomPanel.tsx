import { useState } from "react";
import { useMutation } from "convex/react";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { api } from "../../../../../convex/_generated/api";
import { Tabs } from "../../components/ui/Tabs";
import { relativeTime } from "../../lib/format";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import type { JobDoc, RevisionDetail, RevisionSummary } from "./types";
import { GROUP_LABEL, OPERATION_LABEL, validationLabel, validationTone } from "./labels";

export type BottomTab = "timeline" | "jobs" | "revisions" | "operations" | "errors";

const ACTIVE = new Set(["queued", "running", "validating", "exporting"]);

export function JobRow({ job, highlighted }: { job: JobDoc; highlighted: boolean }) {
  const cancel = useMutation(api.designJobs.cancel);
  const [error, setError] = useState<string | null>(null);
  const active = ACTIVE.has(job.status);
  return (
    <li
      className={cn(
        "border-b border-[var(--ws-border)] px-4 py-2.5",
        highlighted && "bg-[var(--ws-raised)]",
      )}
    >
      <div className="flex items-center gap-3 text-[12px]">
        <span
          className={cn(
            "label-tech w-20 text-[9.5px]",
            job.status === "completed"
              ? "text-ok"
              : job.status === "failed"
                ? "text-err"
                : job.status === "cancelled"
                  ? "text-[var(--ws-muted)]"
                  : "text-[var(--ws-accent)]",
          )}
        >
          {job.status}
        </span>
        <span
          className="h-1 w-32 overflow-hidden bg-[var(--ws-border)]"
          role="progressbar"
          aria-valuenow={Math.round(job.progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Job progress"
        >
          <span
            className={cn(
              "block h-full",
              job.status === "failed" ? "bg-err" : "bg-[var(--ws-accent)]",
            )}
            style={{ width: `${Math.round(job.progress * 100)}%` }}
          />
        </span>
        <span className="data text-[11px] text-[var(--ws-muted)]">{job.stage}</span>
        <span className="data text-[11px] text-[var(--ws-muted)]">
          attempt {job.attempt}/{job.maxAttempts}
        </span>
        <span className="data ml-auto text-[11px] text-[var(--ws-muted)]">
          {relativeTime(job.createdAt)}
        </span>
        {active && !job.cancelRequested && (
          <button
            onClick={() =>
              cancel({ jobId: job._id }).catch((e: unknown) => setError(errorText(e).message))
            }
            className="label-tech text-[9.5px] text-err hover:underline"
          >
            Cancel
          </button>
        )}
        {job.cancelRequested && active && (
          <span className="label-tech text-[9.5px] text-warn">cancelling…</span>
        )}
      </div>
      {job.error && (
        <p className="mt-1 text-[11.5px] text-err">
          <span className="data">[{job.error.code}]</span> {job.error.message}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-[11px] text-err">
          {error}
        </p>
      )}
      <details className="mt-1">
        <summary className="label-tech cursor-pointer text-[9px] text-[var(--ws-muted)]">
          Log ({job.log.length})
        </summary>
        <ol className="data mt-1 space-y-0.5 text-[10.5px] text-[var(--ws-muted)]">
          {job.log.map((l, i) => (
            <li key={i}>
              {new Date(l.at).toLocaleTimeString()} · {l.stage} · {l.message}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}

export function BottomPanel({
  tab,
  onTab,
  jobs,
  revisions,
  viewed,
  currentRevisionId,
  onViewRevision,
  focusJob,
}: {
  tab: BottomTab;
  onTab: (t: BottomTab) => void;
  jobs: JobDoc[] | undefined;
  revisions: RevisionSummary[] | undefined;
  viewed: RevisionDetail | null | undefined;
  currentRevisionId: Id<"designRevisions"> | undefined;
  onViewRevision: (id: Id<"designRevisions">) => void;
  focusJob: Id<"designJobs"> | null;
}) {
  const failed = (jobs ?? []).filter((j) => j.status === "failed");
  return (
    <div className="flex h-full flex-col">
      <Tabs
        label="Workspace output"
        value={tab}
        onChange={onTab}
        className="border-b border-[var(--ws-border)] px-2"
        items={[
          { id: "timeline", label: "Feature timeline" },
          { id: "jobs", label: `Jobs${jobs?.some((j) => ACTIVE.has(j.status)) ? " ●" : ""}` },
          { id: "revisions", label: `Revisions (${revisions?.length ?? 0})` },
          { id: "operations", label: "Operation log" },
          { id: "errors", label: `Errors (${failed.length})` },
        ]}
      />
      <div className="flex-1 overflow-y-auto">
        {tab === "jobs" &&
          (jobs?.length ? (
            <ul>
              {jobs.map((j) => (
                <JobRow key={j._id} job={j} highlighted={j._id === focusJob} />
              ))}
            </ul>
          ) : (
            <p className="p-4 text-[12px] text-[var(--ws-muted)]">No jobs yet.</p>
          ))}
        {tab === "revisions" &&
          (revisions?.length ? (
            <ul>
              {revisions.map((r) => (
                <li key={r._id}>
                  <button
                    onClick={() => onViewRevision(r._id)}
                    className={cn(
                      "flex w-full items-center gap-4 border-b border-[var(--ws-border)] px-4 py-2 text-left text-[12px] hover:bg-[var(--ws-raised)]",
                      viewed?._id === r._id && "bg-[var(--ws-raised)]",
                    )}
                  >
                    <span className="data w-10">#{r.number}</span>
                    <span className="w-28 text-[var(--ws-muted)]">
                      {OPERATION_LABEL[r.operation] ?? r.operation}
                    </span>
                    <span
                      className={cn(
                        "label-tech w-44 text-[9.5px]",
                        validationTone(r.validationStatus),
                      )}
                    >
                      {validationLabel(r.validationStatus)}
                    </span>
                    <span className="data text-[11px] text-[var(--ws-muted)]">
                      {r.measured.bboxMax
                        .map((v, i) => +(v - (r.measured.bboxMin[i] ?? 0)).toFixed(2))
                        .join(" × ")}{" "}
                      mm
                    </span>
                    {r._id === currentRevisionId && (
                      <span className="label-tech text-[9px] text-[var(--ws-accent)]">current</span>
                    )}
                    <span className="data ml-auto text-[11px] text-[var(--ws-muted)]">
                      {relativeTime(r.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-[12px] text-[var(--ws-muted)]">
              No revisions yet. Restore and compare live in the History mode.
            </p>
          ))}
        {tab === "timeline" &&
          (viewed ? (
            viewed.features?.length ? (
              <ol
                className="flex flex-wrap items-stretch gap-1.5 p-4"
                aria-label="Feature timeline"
              >
                {viewed.features.map((f, i) => (
                  <li
                    key={`${f.id}-${i}`}
                    className="min-w-24 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-2.5 py-1.5"
                  >
                    <p className="label-tech text-[8.5px] text-[var(--ws-muted)]">
                      {GROUP_LABEL[f.group] ?? f.group}
                    </p>
                    <p className="data text-[11.5px]">{f.name}</p>
                    <p className="data text-[9.5px] text-[var(--ws-muted)]">engine #{f.id}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="p-4 text-[12px] text-[var(--ws-muted)]">
                Revision {viewed.number} predates the stored feature map; its features are listed in
                the operation log.
              </p>
            )
          ) : (
            <p className="p-4 text-[12px] text-[var(--ws-muted)]">
              The engine's feature timeline of the viewed revision appears here.
            </p>
          ))}
        {tab === "operations" &&
          (viewed ? (
            <ol className="data space-y-0.5 p-4 text-[10.5px]">
              {(viewed.operations ?? viewed.commands).map((c, i) => (
                <li key={i} className="truncate" title={JSON.stringify(c.params)}>
                  <span className="text-[var(--ws-muted)]">{String(i + 1).padStart(2, "0")}</span>{" "}
                  <span className="text-[var(--ws-accent)]">{c.command}</span>{" "}
                  {JSON.stringify(c.params)}
                </li>
              ))}
            </ol>
          ) : (
            <p className="p-4 text-[12px] text-[var(--ws-muted)]">
              The engine commands of the viewed revision appear here.
            </p>
          ))}
        {tab === "errors" &&
          (failed.length ? (
            <ul>
              {failed.map((j) => (
                <JobRow key={j._id} job={j} highlighted={false} />
              ))}
            </ul>
          ) : (
            <p className="p-4 text-[12px] text-[var(--ws-muted)]">No failed jobs.</p>
          ))}
      </div>
    </div>
  );
}
