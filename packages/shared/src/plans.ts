/**
 * Plans (5.4.1, 5.4.4). Limits live here; prices do not. A paid plan's monthly price comes from
 * the deployment settings PLAN_PRO_PRICE_ZAR / PLAN_TEAM_PRICE_ZAR, so no price is shown or
 * charged until the owner sets one. Free keeps the limits FORMGRID had before plans existed.
 */
export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, "free">;

export interface PlanLimits {
  /** Chat messages to the design AI per minute. */
  messagesPerMinute: number;
  /** Design jobs (builds, imports, rebuilds) per 10 minutes. */
  jobsPer10Minutes: number;
  /** Share links created per hour. */
  shareLinksPerHour: number;
  /** Invitations sent per hour. */
  invitesPerHour: number;
}

export interface PlanDef {
  id: PlanId;
  name: string;
  summary: string;
  limits: PlanLimits;
  features: string[];
}

export const PLANS: Record<PlanId, PlanDef> = {
  free: {
    id: "free",
    name: "Free",
    summary: "Design parts and buildings with the full engine pipeline.",
    limits: {
      messagesPerMinute: 30,
      jobsPer10Minutes: 20,
      shareLinksPerHour: 10,
      invitesPerHour: 30,
    },
    features: [
      "Mechanical parts, assemblies and single- or multi-storey buildings",
      "Engine-measured validation, drawings and exports",
      "Sharing, reviews and organisations",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    summary: "For individuals who design every day.",
    limits: {
      messagesPerMinute: 60,
      jobsPer10Minutes: 60,
      shareLinksPerHour: 30,
      invitesPerHour: 60,
    },
    features: ["Everything in Free", "Twice the chat rate, three times the build rate"],
  },
  team: {
    id: "team",
    name: "Team",
    summary: "For teams sharing projects across an organisation.",
    limits: {
      messagesPerMinute: 120,
      jobsPer10Minutes: 120,
      shareLinksPerHour: 100,
      invitesPerHour: 200,
    },
    features: ["Everything in Pro", "Four times the chat rate, six times the build rate"],
  },
};

export function isPaidPlan(id: string): id is PaidPlanId {
  return id === "pro" || id === "team";
}

/** A configured price string ("199" or "199.00") as rand, or null when unset or invalid. */
export function parsePrice(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n > 0 ? n : null;
}
