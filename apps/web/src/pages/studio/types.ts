import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../../convex/_generated/api";

export type RevisionDetail = FunctionReturnType<typeof api.revisions.get>;
export type JobDoc = FunctionReturnType<typeof api.designJobs.listForProject>[number];
export type RevisionSummary = FunctionReturnType<typeof api.revisions.listForProject>[number];

export interface StoredSpec {
  name?: string;
  units?: string;
  components?: {
    id: string;
    type: string;
    name?: string;
    parameters?: Record<string, number | { value: number }>;
  }[];
  requirements?: { id: string; text: string; kind: string }[];
  assumptions?: { id: string; text: string }[];
  unresolvedQuestions?: { id: string; question: string; blocking: boolean }[];
  constraints?: { type: string }[];
}
