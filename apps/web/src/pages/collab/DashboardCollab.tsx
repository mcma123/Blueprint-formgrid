import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Building2, Check, Mail, Users, X } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { Input, Label, Select } from "../../components/ui/Field";
import { errorText } from "../../lib/errors";
import { bytes, CATEGORY_LABEL, relativeTime } from "../../lib/format";

/** Pending project invitations (5.2.1): accept opens the project, decline removes it. */
export function InvitesBanner() {
  const invites = useQuery(api.sharing.myInvites);
  const answer = useMutation(api.sharing.answerInvite);
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  if (!invites?.length) return null;
  return (
    <section aria-label="Invitations" className="mt-8 border border-active/40 bg-ice/60 p-4">
      <h2 className="label-tech flex items-center gap-2 text-[10.5px] text-active">
        <Mail size={13} /> Invitations
      </h2>
      <ul className="mt-2 divide-y divide-line">
        {invites.map((i) => (
          <li key={i._id} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
            <span>
              <b>{i.from}</b> invited you to <b>{i.projectName}</b> as{" "}
              <span className="data">{i.role}</span>
            </span>
            <span className="data text-[11px] text-steel">{relativeTime(i.createdAt)}</span>
            <span className="ml-auto flex gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    const pid = await answer({ inviteId: i._id, accept: true });
                    if (pid) navigate(`/app/p/${pid}`);
                  } catch (e) {
                    setErr(errorText(e).message);
                  }
                }}
              >
                <Check size={13} /> Accept
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void answer({ inviteId: i._id, accept: false })}
              >
                <X size={13} /> Decline
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {err && <p className="mt-2 text-[12px] text-err">{err}</p>}
    </section>
  );
}

/** Projects shared with the user (5.2.2), with their role and how they got it. */
export function SharedProjects() {
  const rows = useQuery(api.projects.listShared);
  if (!rows?.length) return null;
  return (
    <section aria-labelledby="shared" className="mt-10">
      <h2 id="shared" className="label-tech flex items-center gap-2 text-[10.5px] text-steel">
        <Users size={13} /> Shared with you
      </h2>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((p) => (
          <li key={p._id}>
            <Link
              to={`/app/p/${p._id}`}
              className="block border border-line bg-white p-4 hover:border-carbon"
            >
              <span className="block text-[15px] font-semibold">{p.name}</span>
              <span className="data mt-1 block text-[11px] text-steel">
                {CATEGORY_LABEL[p.category] ?? p.category} · owner {p.owner} · {p.role} via {p.via}
              </span>
              <span className="data mt-1 block text-[11px] text-steel">
                {p.revision
                  ? `rev ${p.revision.number} · ${p.revision.validationStatus.replace(/_/g, " ")}`
                  : "no revision yet"}{" "}
                · {relativeTime(p.updatedAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OrgDialog({ orgId, onClose }: { orgId: Id<"organizations"> | null; onClose: () => void }) {
  const org = useQuery(api.organizations.get, orgId ? { orgId } : "skip");
  const addMember = useMutation(api.organizations.addMember);
  const setRole = useMutation(api.organizations.setMemberRole);
  const remove = useMutation(api.organizations.removeMember);
  const [username, setUsername] = useState("");
  const [role, setNewRole] = useState<"member" | "admin" | "owner">("member");
  const [err, setErr] = useState<string | null>(null);
  const admin = org?.myRole === "owner" || org?.myRole === "admin";
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(errorText(e).message);
    }
  };
  return (
    <Dialog open={orgId !== null} onClose={onClose} title={org ? org.name : "Organisation"}>
      {!org ? (
        <p className="text-[13px] text-steel">Loading…</p>
      ) : (
        <div className="space-y-4 text-[13px]">
          <p className="text-steel">
            Members can open and edit the organisation's projects; owners and admins also manage
            them and its members. Your role: <b>{org.myRole}</b>.
          </p>
          <table className="w-full">
            <tbody>
              {org.members.map((m) => (
                <tr key={m.userId} className="border-b border-line">
                  <td className="py-1.5 font-semibold">{m.username}</td>
                  <td>
                    {admin ? (
                      <Select
                        aria-label={`Role of ${m.username}`}
                        value={m.role}
                        onChange={(e) =>
                          void run(() =>
                            setRole({
                              orgId: org._id,
                              userId: m.userId,
                              role: e.target.value as "member" | "admin" | "owner",
                            }),
                          )
                        }
                        className="h-7 w-28 text-[12px]"
                      >
                        <option value="member">member</option>
                        <option value="admin">admin</option>
                        <option value="owner">owner</option>
                      </Select>
                    ) : (
                      <span className="data">{m.role}</span>
                    )}
                  </td>
                  <td className="text-right">
                    {admin && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void run(() => remove({ orgId: org._id, userId: m.userId }))}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {admin && (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await addMember({ orgId: org._id, username, role });
                  setUsername("");
                });
              }}
            >
              <div className="flex-1">
                <Label htmlFor="org-user">Add by username</Label>
                <Input
                  id="org-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>
              <Select
                aria-label="Role"
                value={role}
                onChange={(e) => setNewRole(e.target.value as typeof role)}
                className="w-28"
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
                {org.myRole === "owner" && <option value="owner">owner</option>}
              </Select>
              <Button type="submit" variant="dark">
                Add
              </Button>
            </form>
          )}
          <div>
            <h3 className="label-tech text-[10px] text-steel">Projects ({org.projects.length})</h3>
            <ul className="mt-1">
              {org.projects.map((p) => (
                <li key={p._id}>
                  <Link className="text-active hover:underline" to={`/app/p/${p._id}`}>
                    {p.name}
                  </Link>
                </li>
              ))}
              {!org.projects.length && (
                <li className="text-steel">None yet: move a project here from its Share dialog.</li>
              )}
            </ul>
          </div>
          {err && <p className="text-[12px] text-err">{err}</p>}
        </div>
      )}
    </Dialog>
  );
}

/** Organisations (5.1) and the user's own usage and limits (5.4.2–3). */
export function OrgsAndUsage() {
  const orgs = useQuery(api.organizations.listMine);
  const usage = useQuery(api.audit.myUsage);
  const create = useMutation(api.organizations.create);
  const [open, setOpen] = useState<Id<"organizations"> | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="mt-12 grid gap-6 lg:grid-cols-2">
      <div className="border border-line bg-white p-4">
        <h2 className="label-tech flex items-center gap-2 text-[10.5px] text-steel">
          <Building2 size={13} /> Organisations
        </h2>
        <ul className="mt-2 divide-y divide-line text-[13px]">
          {orgs?.map((o) => (
            <li key={o._id} className="flex items-center gap-3 py-2">
              <button
                className="font-semibold text-active hover:underline"
                onClick={() => setOpen(o._id)}
              >
                {o.name}
              </button>
              <span className="data text-[11px] text-steel">
                {o.role} · {o.memberCount} member{o.memberCount === 1 ? "" : "s"}
              </span>
            </li>
          ))}
          {orgs && !orgs.length && (
            <li className="py-2 text-steel">You are not in an organisation.</li>
          )}
        </ul>
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr(null);
            try {
              const id = await create({ name });
              setName("");
              setOpen(id);
            } catch (x) {
              setErr(errorText(x).message);
            }
          }}
        >
          <Input
            aria-label="New organisation name"
            placeholder="New organisation name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Button type="submit" variant="outline">
            Create
          </Button>
        </form>
        {err && <p className="mt-2 text-[12px] text-err">{err}</p>}
      </div>
      <div className="border border-line bg-white p-4">
        <h2 className="label-tech text-[10.5px] text-steel">
          Your usage, last {usage?.days ?? 30} days
        </h2>
        {usage && (
          <>
            <dl className="data mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[12px]">
              <dt className="text-steel">Messages</dt>
              <dd>{usage.totals.message}</dd>
              <dt className="text-steel">Engine jobs</dt>
              <dd>{usage.totals.job}</dd>
              <dt className="text-steel">Engine time</dt>
              <dd>{((usage.totals.compute_ms ?? 0) / 1000).toFixed(1)} s</dd>
              <dt className="text-steel">Files stored</dt>
              <dd>{bytes(usage.totals.storage_bytes ?? 0)}</dd>
            </dl>
            <h3 className="label-tech mt-3 text-[10px] text-steel">Limits right now</h3>
            <ul className="data mt-1 text-[11.5px]">
              {usage.limits.map((l) => (
                <li key={l.kind}>
                  {l.kind.replace("_", " ")}: {l.used} of {l.max} per {l.windowMinutes} min
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <OrgDialog orgId={open} onClose={() => setOpen(null)} />
    </section>
  );
}
