# ADR-011: Collaboration, review and operations (Phase 5)

Status: accepted (2026-12-25)

## Context
Phase 5 adds multi-user work (§23): organisations, sharing, review/approval, audit, metering,
rate limits and production monitoring, without weakening project isolation (AC14) and without
ever implying a design is certified.

## Decisions
1. **One authorisation path.** Every project read/write calls `requireProject` /
   `requireProjectChild` with the access it needs: `view`, `review`, `edit` or `manage`.
   Roles: owner (all), editor (view, edit), reviewer (view, review), viewer (view). A role comes
   from owning the project, from its organisation (org owner/admin → owner, member → editor) or
   from an accepted invitation or share link; the highest applies. No role → NOT_FOUND (ids reveal
   nothing); a role without the access → FORBIDDEN.
2. **Organisations** have owners, admins and members; at least one owner always remains. A
   project belongs to at most one organisation; moving it needs manage on the project.
3. **Invitations** are by username and must be accepted. **Share links** carry a 256-bit random
   token shown once; only its SHA-256 is stored; viewer or reviewer only; 1–30 days; revocable;
   redeeming needs a signed-in account; an org can forbid links.
4. **Reviews** record the real signed-in reviewer, their role, the time, the revision and its
   validation status at review time. A review never changes validation status. Approval of a
   failed revision is refused. Professional credentials are self-declared and labelled "not
   verified by FORMGRID". Nothing is ever called certified.
5. **Audit log**: sharing, membership, org moves, archive, delete, restore and reviews. It
   outlives a deleted project (accountability). Managers read it per project, org owners/admins
   per organisation.
6. **Metering and rate limits** (`usageEvents`): messages, jobs, engine time, stored bytes,
   share links, invitations — attributed to the user who asked. Per-user windows: 30 messages
   a minute, 20 jobs per 10 minutes, 10 links and 30 invitations an hour (RATE_LIMITED).
7. **Monitoring**: one JSON log line per event in every service (`@formgrid/shared` logger,
   secrets redacted); worker heartbeats; metrics computed from the job table (queue depth,
   oldest queued, per-engine completions, failures, p50/p95); alert rules (failure rate > 20%
   over ≥ 5 jobs, queue older than 10 min, worker silent > 2 min) evaluated every minute by a
   Convex cron, state changes stored and logged; failures grouped by normalised fingerprint.
   `/app/ops` shows it to the usernames in `OPS_USERNAMES` only.

## Not done
- Billing and a pricing page: no plans or payment provider decided; nothing is faked.
- Community gallery submissions and remix.
- Alerts are recorded and logged; delivery to e-mail or chat needs a provider and is not set up.
