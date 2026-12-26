import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { Input, Label, Select } from "../../components/ui/Field";
import { errorText } from "../../lib/errors";
import { relativeTime } from "../../lib/format";

type MemberRole = "editor" | "reviewer" | "viewer";

/**
 * Sharing (5.2): people with access, invitations by username, share links (viewer/reviewer,
 * expiring; the link is shown once), organisation and the audit log (owners only).
 */
export function ShareDialog({
  projectId,
  open,
  onClose,
  orgId,
}: {
  projectId: Id<"projects">;
  open: boolean;
  onClose: () => void;
  orgId?: Id<"organizations"> | undefined;
}) {
  const data = useQuery(api.sharing.members, open ? { projectId } : "skip");
  const manage = data?.myRole === "owner";
  const log = useQuery(api.audit.forProject, open && manage ? { projectId } : "skip");
  const orgs = useQuery(api.organizations.listMine, open && manage ? {} : "skip");
  const invite = useMutation(api.sharing.invite);
  const revokeInvite = useMutation(api.sharing.revokeInvite);
  const setRole = useMutation(api.sharing.setMemberRole);
  const removeMember = useMutation(api.sharing.removeMember);
  const createLink = useMutation(api.sharing.createLink);
  const revokeLink = useMutation(api.sharing.revokeLink);
  const setOrg = useMutation(api.organizations.setProjectOrg);
  const [username, setUsername] = useState("");
  const [role, setNewRole] = useState<MemberRole>("viewer");
  const [linkRole, setLinkRole] = useState<"viewer" | "reviewer">("viewer");
  const [days, setDays] = useState(7);
  const [newLink, setNewLink] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"people" | "activity">("people");
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(errorText(e).message);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Share project" className="w-[min(640px,94vw)]">
      {!data ? (
        <p className="text-[13px] text-steel">Loading…</p>
      ) : (
        <div className="space-y-4 text-[13px]">
          {manage && (
            <div role="tablist" className="flex gap-4 border-b border-line">
              {(["people", "activity"] as const).map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`label-tech pb-1.5 text-[10px] ${tab === t ? "border-b-2 border-active text-active" : "text-steel"}`}
                >
                  {t === "people" ? "People and links" : "Activity"}
                </button>
              ))}
            </div>
          )}
          {tab === "activity" && manage ? (
            <ol className="max-h-[380px] overflow-y-auto">
              {log?.map((e) => (
                <li key={e._id} className="border-b border-line py-1.5">
                  <span className="data text-[11px] text-steel">
                    {new Date(e.at).toLocaleString()}
                  </span>{" "}
                  <b>{e.actor}</b> <span className="data">{e.action}</span> {e.detail}
                </li>
              ))}
              {log && !log.length && <li className="text-steel">Nothing recorded yet.</li>}
            </ol>
          ) : (
            <>
              <table className="w-full">
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.userId} className="border-b border-line">
                      <td className="py-1.5 font-semibold">{p.username}</td>
                      <td>
                        {manage && p.role !== "owner" ? (
                          <Select
                            aria-label={`Role of ${p.username}`}
                            value={p.role}
                            className="h-7 w-28 text-[12px]"
                            onChange={(e) =>
                              void run(() =>
                                setRole({
                                  projectId,
                                  userId: p.userId,
                                  role: e.target.value as MemberRole,
                                }),
                              )
                            }
                          >
                            <option value="editor">editor</option>
                            <option value="reviewer">reviewer</option>
                            <option value="viewer">viewer</option>
                          </Select>
                        ) : (
                          <span className="data">{p.role}</span>
                        )}
                      </td>
                      <td className="data text-[11px] text-steel">{p.via}</td>
                      <td className="text-right">
                        {manage && p.role !== "owner" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void run(() => removeMember({ projectId, userId: p.userId }))
                            }
                          >
                            Remove
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[12px] text-steel">
                Editors chat and change the design; reviewers record reviews; viewers only look.
                Only the owner shares, archives or deletes.
              </p>
              {manage && (
                <>
                  <form
                    className="flex items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        await invite({ projectId, username, role });
                        setUsername("");
                      });
                    }}
                  >
                    <div className="flex-1">
                      <Label htmlFor="inv-user">Invite by username</Label>
                      <Input
                        id="inv-user"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        required
                      />
                    </div>
                    <Select
                      aria-label="Invite role"
                      value={role}
                      onChange={(e) => setNewRole(e.target.value as MemberRole)}
                      className="w-28"
                    >
                      <option value="viewer">viewer</option>
                      <option value="reviewer">reviewer</option>
                      <option value="editor">editor</option>
                    </Select>
                    <Button type="submit" variant="dark">
                      Invite
                    </Button>
                  </form>
                  {data.invites.length > 0 && (
                    <ul>
                      {data.invites.map((i) => (
                        <li key={i._id} className="flex items-center gap-2 py-1">
                          <span>
                            {i.username} ({i.role}) — pending, {relativeTime(i.createdAt)}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void run(() => revokeInvite({ inviteId: i._id }))}
                          >
                            Withdraw
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="border-t border-line pt-3">
                    <h3 className="label-tech flex items-center gap-1.5 text-[10px] text-steel">
                      <Link2 size={12} /> Share links
                    </h3>
                    <div className="mt-2 flex items-end gap-2">
                      <Select
                        aria-label="Link role"
                        value={linkRole}
                        onChange={(e) => setLinkRole(e.target.value as "viewer" | "reviewer")}
                        className="w-28"
                      >
                        <option value="viewer">viewer</option>
                        <option value="reviewer">reviewer</option>
                      </Select>
                      <Select
                        aria-label="Link lifetime"
                        value={String(days)}
                        onChange={(e) => setDays(Number(e.target.value))}
                        className="w-28"
                      >
                        {[1, 7, 14, 30].map((d) => (
                          <option key={d} value={d}>
                            {d} day{d === 1 ? "" : "s"}
                          </option>
                        ))}
                      </Select>
                      <Button
                        variant="outline"
                        onClick={() =>
                          void run(async () => {
                            const { token } = await createLink({ projectId, role: linkRole, days });
                            setNewLink(`${window.location.origin}/app/join/${token}`);
                          })
                        }
                      >
                        Create link
                      </Button>
                    </div>
                    {newLink && (
                      <div className="mt-2 flex items-center gap-2 border border-active/40 bg-ice/60 p-2">
                        <code
                          className="data min-w-0 flex-1 truncate text-[11px]"
                          data-testid="share-link"
                        >
                          {newLink}
                        </code>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void navigator.clipboard?.writeText(newLink)}
                        >
                          <Copy size={12} /> Copy
                        </Button>
                      </div>
                    )}
                    {newLink && (
                      <p className="mt-1 text-[11px] text-steel">
                        Shown once: only a hash of it is stored.
                      </p>
                    )}
                    <ul className="mt-2">
                      {data.links.map((l) => (
                        <li
                          key={l._id}
                          className="data flex items-center gap-2 py-0.5 text-[11.5px]"
                        >
                          {l.role} ·{" "}
                          {l.active
                            ? `expires ${new Date(l.expiresAt).toLocaleDateString()}`
                            : "inactive"}{" "}
                          · used {l.uses}×
                          {l.active && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void run(() => revokeLink({ linkId: l._id }))}
                            >
                              Revoke
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="border-t border-line pt-3">
                    <Label htmlFor="proj-org">Organisation</Label>
                    <Select
                      id="proj-org"
                      value={orgId ?? ""}
                      onChange={(e) =>
                        void run(() =>
                          setOrg({
                            projectId,
                            orgId: (e.target.value || null) as Id<"organizations"> | null,
                          }),
                        )
                      }
                    >
                      <option value="">None (personal project)</option>
                      {orgs?.map((o) => (
                        <option key={o._id} value={o._id}>
                          {o.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <GalleryPublish projectId={projectId} />
                </>
              )}
            </>
          )}
          {err && <p className="text-[12px] text-err">{err}</p>}
        </div>
      )}
    </Dialog>
  );
}

const ENTRY_STATUS: Record<string, string> = {
  pending: "waiting for a moderator",
  published: "published",
  rejected: "not accepted",
  withdrawn: "withdrawn",
};

/** Community gallery (5.2.4): offer the current revision, see its status, withdraw it. */
function GalleryPublish({ projectId }: { projectId: Id<"projects"> }) {
  const entries = useQuery(api.gallery.forProject, { projectId });
  const submit = useMutation(api.gallery.submit);
  const withdraw = useMutation(api.gallery.withdraw);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [allowRemix, setAllowRemix] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const live = entries?.find((e) => e.status === "pending" || e.status === "published");
  const last = entries?.[0];
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(errorText(e).message);
    }
  };
  return (
    <div
      className="space-y-2 border-t border-[var(--ws-border)] pt-3"
      data-testid="gallery-publish"
    >
      <Label>Community gallery</Label>
      {live ? (
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span>
            "{live.title}" is {ENTRY_STATUS[live.status]}.{" "}
            {live.status === "published" && (
              <a href={`/gallery/${live.id}`} className="text-[var(--ws-accent)] hover:underline">
                View
              </a>
            )}
          </span>
          <Button
            size="sm"
            variant="wsGhost"
            onClick={() => void run(() => withdraw({ submissionId: live.id }))}
          >
            Withdraw
          </Button>
        </div>
      ) : (
        <>
          {last?.status === "rejected" && (
            <p className="text-[12px] text-[var(--ws-muted)]">
              The last entry was not accepted{last.rejectReason ? `: ${last.rejectReason}` : "."}
            </p>
          )}
          <p className="text-[12px] text-[var(--ws-muted)]">
            Offers the current revision. A moderator checks it before anyone else sees it. Designs
            built from imported files cannot be published.
          </p>
          <Input
            aria-label="Gallery title"
            placeholder="Title"
            value={title}
            maxLength={80}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Input
            aria-label="Gallery description"
            placeholder="Short description (optional)"
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
          />
          <label className="flex items-center gap-2 text-[12px]">
            <input
              type="checkbox"
              checked={allowRemix}
              onChange={(e) => setAllowRemix(e.target.checked)}
            />
            Let others remix it into their own projects
          </label>
          <Button
            size="sm"
            variant="ws"
            disabled={title.trim().length < 3}
            onClick={() =>
              void run(async () => {
                await submit({ projectId, title, description, allowRemix });
                setTitle("");
                setDescription("");
              })
            }
          >
            Offer to the gallery
          </Button>
        </>
      )}
      {err && <p className="text-[12px] text-err">{err}</p>}
    </div>
  );
}
