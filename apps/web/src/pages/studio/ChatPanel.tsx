import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, Bot, Paperclip, SendHorizontal, Server, User, X } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { checkAttachment, useUploadAttachment } from "../../lib/startDesign";
import { errorText } from "../../lib/errors";
import { bytes } from "../../lib/format";
import { cn } from "../../lib/cn";
import { ChangeTable } from "./labels";

/** AI conversation (§5.3 left panel): history, clarifications, assumptions, honest errors. */
const IMPORTABLE = /\.(step|stp|igs|iges|stl|obj|dxf)$/i;

/** Import a CAD attachment as a part (4.9.1); a DXF outline asks for its thickness first. */
function ImportButton({
  projectId,
  artifactId,
  fileName,
}: {
  projectId: Id<"projects">;
  artifactId: Id<"artifacts">;
  fileName: string;
}) {
  const importPart = useMutation(api.imports.fromAttachment);
  const dxf = /\.dxf$/i.test(fileName);
  const [asking, setAsking] = useState(false);
  const [thickness, setThickness] = useState("5");
  const [state, setState] = useState<string | null>(null);
  const go = async () => {
    setState("importing…");
    try {
      await importPart({ projectId, artifactId, ...(dxf ? { thickness: Number(thickness) } : {}) });
      setState("queued: see Jobs");
      setAsking(false);
    } catch (e) {
      setState(errorText(e).message);
    }
  };
  return (
    <span className="ml-1 inline-flex items-center gap-1">
      {asking ? (
        <>
          <input
            aria-label="Thickness in mm"
            value={thickness}
            onChange={(e) => setThickness(e.target.value)}
            className="w-12 border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1 text-[10.5px]"
          />
          mm
          <button className="text-[var(--ws-accent)] hover:underline" onClick={() => void go()}>
            extrude
          </button>
        </>
      ) : (
        <button
          className="text-[var(--ws-accent)] hover:underline"
          onClick={() => (dxf ? setAsking(true) : void go())}
        >
          Import as part
        </button>
      )}
      {state && <span className="text-[var(--ws-muted)]">{state}</span>}
    </span>
  );
}

export function ChatPanel({
  projectId,
  onOpenJob,
  readOnly = false,
  allowImport = false,
}: {
  projectId: Id<"projects">;
  onOpenJob: (id: Id<"designJobs">) => void;
  /** Viewers and reviewers read the conversation but cannot send (Phase 5 roles). */
  readOnly?: boolean;
  /** CAD attachments can be imported as parts (mechanical projects, editors). */
  allowImport?: boolean;
}) {
  const messages = useQuery(api.messages.list, { projectId });
  const send = useMutation(api.messages.send);
  const upload = useUploadAttachment();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages?.length]);

  const pending = messages?.some((m) => m.status === "pending");

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const ids: Id<"artifacts">[] = [];
      for (const f of files) ids.push(await upload(projectId, f));
      await send({ projectId, content: text, attachmentIds: ids });
      setText("");
      setFiles([]);
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
        {messages === undefined && (
          <p className="label-tech text-[10px] text-[var(--ws-muted)]">Loading conversation…</p>
        )}
        {messages?.length === 0 && (
          <div className="border border-dashed border-[var(--ws-border)] p-4 text-[13px] text-[var(--ws-muted)]">
            Describe the part you need, e.g. “An enclosure for a Raspberry Pi 4 with vents and M2.5
            mounting holes.” Or use the Parameters tab to enter dimensions directly.
          </div>
        )}
        {messages?.map((m) => {
          const Icon = m.role === "user" ? User : m.role === "assistant" ? Bot : Server;
          return (
            <article key={m._id} className="text-[13px] leading-relaxed">
              <header className="mb-1 flex items-center gap-1.5">
                <Icon size={12} className="text-[var(--ws-muted)]" />
                <span className="label-tech text-[9.5px] text-[var(--ws-muted)]">
                  {m.role === "user"
                    ? "You"
                    : m.role === "assistant"
                      ? "Design agent"
                      : "Engine pipeline"}
                </span>
              </header>
              {m.status === "pending" ? (
                <p className="pulse text-[var(--ws-muted)]">Working on it…</p>
              ) : (
                <div
                  className={cn(
                    "whitespace-pre-wrap",
                    m.role === "user" && "border-l-2 border-[var(--ws-accent)] pl-3",
                  )}
                >
                  {m.content}
                </div>
              )}
              {m.attachments.filter((a) => a !== null).length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {m.attachments.map((a) =>
                    a ? (
                      <li
                        key={a._id}
                        className="data border border-[var(--ws-border)] px-1.5 py-0.5 text-[10.5px] text-[var(--ws-muted)]"
                      >
                        {a.fileName} · {bytes(a.bytes)}
                        {allowImport && IMPORTABLE.test(a.fileName) && (
                          <ImportButton
                            projectId={projectId}
                            artifactId={a._id}
                            fileName={a.fileName}
                          />
                        )}
                      </li>
                    ) : null,
                  )}
                </ul>
              )}
              {m.questions && m.questions.length > 0 && (
                <div className="mt-2 border border-[var(--ws-accent)]/40 bg-[var(--ws-raised)] p-3">
                  <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">
                    Clarification needed
                  </p>
                  <ol className="mt-1 list-decimal space-y-1 pl-4">
                    {m.questions.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ol>
                </div>
              )}
              {m.assumptions && m.assumptions.length > 0 && (
                <details className="mt-2 border border-[var(--ws-border)] bg-[var(--ws-raised)] p-2.5">
                  <summary className="label-tech cursor-pointer text-[9.5px] text-warn">
                    Agent assumptions ({m.assumptions.length}) · please check
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] text-[var(--ws-muted)]">
                    {m.assumptions.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </details>
              )}
              {m.proposalId && <ProposalCard proposalId={m.proposalId} onOpenJob={onOpenJob} />}
              {m.repairAttempt ? (
                <p className="label-tech mt-1 text-[9px] text-warn">
                  Automatic repair attempt {m.repairAttempt} of 1
                </p>
              ) : null}
              {m.error && (
                <p className="mt-2 flex gap-2 border border-err/40 bg-err/10 p-2.5 text-[12px] text-err">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="data mr-1">[{m.error.code}]</span>
                    {m.error.message}
                  </span>
                </p>
              )}
              {m.jobId && !m.proposalId && (
                <button
                  onClick={() => onOpenJob(m.jobId!)}
                  className="label-tech mt-2 text-[9.5px] text-[var(--ws-accent)] hover:underline"
                >
                  View job →
                </button>
              )}
            </article>
          );
        })}
        <div ref={endRef} />
      </div>
      {readOnly ? (
        <p className="border-t border-[var(--ws-border)] p-3 text-[12px] text-[var(--ws-muted)]">
          You can read this conversation; your role does not allow sending messages or changing the
          design.
        </p>
      ) : (
        <form
          className="border-t border-[var(--ws-border)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {files.length > 0 && (
            <ul className="mb-2 flex flex-wrap gap-1.5">
              {files.map((f, i) => (
                <li
                  key={i}
                  className="data flex items-center gap-1 border border-[var(--ws-border)] px-1.5 py-0.5 text-[10.5px]"
                >
                  {f.name}
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                  >
                    <X size={11} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label htmlFor="chat-input" className="sr-only">
            Message the design agent
          </label>
          <textarea
            id="chat-input"
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder={pending ? "The agent is answering…" : "Describe a change or a new part…"}
            className="block w-full resize-none border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2.5 text-[13px] outline-none focus:border-[var(--ws-accent)]"
          />
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            accept=".png,.jpg,.jpeg,.webp,.pdf,.svg,.step,.stp,.stl,.glb"
            onChange={(e) => {
              const add = Array.from(e.target.files ?? []);
              const bad = add.map(checkAttachment).find(Boolean);
              if (bad) setError(bad);
              setFiles([...files, ...add.filter((f) => !checkAttachment(f))].slice(0, 5));
              e.target.value = "";
            }}
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="label-tech flex items-center gap-1 text-[9.5px] text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
            >
              <Paperclip size={13} /> Attach
            </button>
            {error && (
              <span role="alert" className="flex-1 truncate text-[11px] text-err" title={error}>
                {error}
              </span>
            )}
            <button
              type="submit"
              disabled={busy || !text.trim()}
              className="label-tech ml-auto flex h-8 items-center gap-1.5 bg-[var(--ws-accent)] px-3 text-[10px] text-[var(--ws-bg)] disabled:opacity-40"
            >
              {busy ? "Sending…" : "Send"} <SendHorizontal size={13} />
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** A change the agent proposed: the backend's diff, applied only when the user says so. */
function ProposalCard({
  proposalId,
  onOpenJob,
}: {
  proposalId: Id<"proposedChanges">;
  onOpenJob: (id: Id<"designJobs">) => void;
}) {
  const p = useQuery(api.proposals.get, { proposalId });
  const apply = useMutation(api.proposals.apply);
  const discard = useMutation(api.proposals.discard);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!p) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };
  const pending = p.status === "pending" && !p.stale;
  return (
    <div
      className={cn(
        "mt-2 border p-3",
        pending
          ? "border-[var(--ws-accent)]/60 bg-[var(--ws-raised)]"
          : "border-[var(--ws-border)]",
      )}
    >
      <p className="label-tech mb-2 text-[9.5px] text-[var(--ws-accent)]">
        {p.change.typeChanged ? "Proposed rebuild" : "Proposed change"} to revision {p.baseNumber}
        {p.status !== "pending" ? ` · ${p.status}` : p.stale ? " · out of date" : ""}
      </p>
      <ChangeTable change={p.change} />
      {pending && (
        <div className="mt-3 flex gap-2">
          <button
            disabled={busy}
            onClick={() => void run(() => apply({ proposalId }))}
            className="label-tech h-7 bg-[var(--ws-accent)] px-3 text-[9.5px] text-[var(--ws-bg)] disabled:opacity-40"
          >
            Apply change
          </button>
          <button
            disabled={busy}
            onClick={() => void run(() => discard({ proposalId }))}
            className="label-tech h-7 border border-[var(--ws-border)] px-3 text-[9.5px] disabled:opacity-40"
          >
            Discard
          </button>
        </div>
      )}
      {p.stale && p.status === "pending" && (
        <p className="mt-2 text-[11.5px] text-warn">
          The design changed since this was proposed. Ask again so the change starts from the
          current revision.
        </p>
      )}
      {p.jobId && (
        <button
          onClick={() => onOpenJob(p.jobId!)}
          className="label-tech mt-2 text-[9.5px] text-[var(--ws-accent)] hover:underline"
        >
          View job →
        </button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-err">
          {error}
        </p>
      )}
    </div>
  );
}
