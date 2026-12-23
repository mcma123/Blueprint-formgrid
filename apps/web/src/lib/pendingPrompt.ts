import type { BuildableCategory } from "./format";

/** A hero prompt typed before signing in survives the sign-in round trip (session only). */
export interface PendingPrompt {
  prompt: string;
  category: BuildableCategory;
  meshQuality: "standard" | "fine" | "finest";
  remixId?: string;
}

const KEY = "formgrid.pendingPrompt";

export function savePending(p: PendingPrompt): void {
  sessionStorage.setItem(KEY, JSON.stringify(p));
}

export function takePending(): PendingPrompt | null {
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return null;
  sessionStorage.removeItem(KEY);
  try {
    return JSON.parse(raw) as PendingPrompt;
  } catch {
    return null;
  }
}

export function projectNameFromPrompt(prompt: string): string {
  const words = prompt.replace(/\s+/g, " ").trim().split(" ").slice(0, 7).join(" ");
  const name = words.replace(/^(design|create|make|build|generate)\s+(an?|the)?\s*/i, "");
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 80) || "Untitled design";
}
