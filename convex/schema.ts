import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * FORMGRID application data model (§15). Phase 1 tables.
 *
 * Authoritative geometry lives in engine files in object storage (`artifacts`); these
 * tables hold project state, specifications, revisions, jobs and the links between them.
 * Every read or write goes through `permissions.ts`.
 */

export const projectCategory = v.union(
  v.literal("mechanical"),
  v.literal("electronics_enclosure"),
  v.literal("product"),
  v.literal("robotics"),
  v.literal("industrial_machinery"),
  v.literal("architectural"),
  v.literal("structural_concept"),
);

export const projectStatus = v.union(
  v.literal("draft"),
  v.literal("generating"),
  v.literal("ready"),
  v.literal("failed"),
);

export const jobStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("validating"),
  v.literal("exporting"),
  v.literal("completed"),
  v.literal("failed"),
  v.literal("cancelled"),
);

export const validationStatus = v.union(
  v.literal("draft"),
  v.literal("geometry_validated"),
  v.literal("validation_failed"),
  v.literal("requires_engineering_review"),
);

/** Mesh fidelity of viewer/mesh exports (engine export `quality`). B-rep files are exact regardless. */
export const meshQuality = v.union(v.literal("standard"), v.literal("fine"), v.literal("finest"));

export const errorInfo = v.object({ code: v.string(), message: v.string() });

export const finding = v.object({
  check: v.string(),
  severity: v.union(v.literal("error"), v.literal("warning"), v.literal("info")),
  message: v.string(),
  expected: v.optional(v.union(v.number(), v.array(v.number()))),
  actual: v.optional(v.union(v.number(), v.array(v.number()))),
});

export const revisionParameter = v.object({
  name: v.string(),
  key: v.string(),
  valueMm: v.number(),
});

export default defineSchema({
  users: defineTable({
    username: v.optional(v.string()),
    accountStatus: v.union(v.literal("active"), v.literal("disabled")),
    preferences: v.object({
      workspaceTheme: v.union(v.literal("dark"), v.literal("light"), v.literal("blueprint")),
    }),
  }),

  projects: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    description: v.optional(v.string()),
    category: projectCategory,
    status: projectStatus,
    archived: v.boolean(),
    currentRevisionId: v.optional(v.id("designRevisions")),
    currentJobId: v.optional(v.id("designJobs")),
    meshQuality: v.optional(meshQuality),
    updatedAt: v.number(),
  })
    .index("by_owner_archived_updated", ["ownerId", "archived", "updatedAt"])
    .searchIndex("search_name", { searchField: "name", filterFields: ["ownerId", "archived"] }),

  designDocuments: defineTable({
    projectId: v.id("projects"),
    documentType: v.literal("mechanical_part"),
    engine: v.literal("solidcraft"),
    currentRevisionId: v.optional(v.id("designRevisions")),
  }).index("by_project", ["projectId"]),

  designSpecifications: defineTable({
    projectId: v.id("projects"),
    schemaVersion: v.string(),
    /** Validated by @formgrid/design-schema before insert; stored as plain JSON. */
    spec: v.any(),
    source: v.union(v.literal("agent"), v.literal("manual")),
    /** The message that produced it, for traceability. */
    messageId: v.optional(v.id("messages")),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]),

  designRevisions: defineTable({
    projectId: v.id("projects"),
    documentId: v.id("designDocuments"),
    parentRevisionId: v.optional(v.id("designRevisions")),
    number: v.number(),
    operation: v.union(v.literal("create"), v.literal("modify"), v.literal("restore")),
    specificationId: v.id("designSpecifications"),
    jobId: v.id("designJobs"),
    parameters: v.array(revisionParameter),
    /** Engine commands as run, so the revision is reproducible (§5.8). */
    commands: v.array(v.object({ command: v.string(), params: v.any() })),
    engineVersion: v.string(),
    validationStatus,
    measured: v.object({
      volumeMm3: v.number(),
      bboxMin: v.array(v.number()),
      bboxMax: v.array(v.number()),
      bodyCount: v.number(),
    }),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_project_number", ["projectId", "number"]),

  conversations: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
  }).index("by_project", ["projectId"]),

  messages: defineTable({
    conversationId: v.id("conversations"),
    projectId: v.id("projects"),
    role: v.union(v.literal("user"), v.literal("assistant"), v.literal("system")),
    content: v.string(),
    status: v.union(v.literal("pending"), v.literal("complete"), v.literal("error")),
    error: v.optional(errorInfo),
    attachmentIds: v.array(v.id("artifacts")),
    specificationId: v.optional(v.id("designSpecifications")),
    jobId: v.optional(v.id("designJobs")),
    /** Clarifying questions the agent asked (§12 step 6). */
    questions: v.optional(v.array(v.string())),
    /** Assumptions the agent made, shown separately from requirements (§10). */
    assumptions: v.optional(v.array(v.string())),
    createdAt: v.number(),
  }).index("by_conversation", ["conversationId", "createdAt"]),

  designJobs: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    type: v.literal("cad_generate"),
    status: jobStatus,
    stage: v.string(),
    progress: v.number(),
    engine: v.literal("solidcraft"),
    attempt: v.number(),
    maxAttempts: v.number(),
    idempotencyKey: v.string(),
    specificationId: v.id("designSpecifications"),
    parentRevisionId: v.optional(v.id("designRevisions")),
    revisionId: v.optional(v.id("designRevisions")),
    messageId: v.optional(v.id("messages")),
    claimedBy: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    cancelRequested: v.boolean(),
    meshQuality: v.optional(meshQuality),
    error: v.optional(errorInfo),
    log: v.array(v.object({ at: v.number(), stage: v.string(), message: v.string() })),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_status_created", ["status", "createdAt"])
    .index("by_status_lease", ["status", "leaseExpiresAt"])
    .index("by_project_created", ["projectId", "createdAt"])
    .index("by_project_idempotency", ["projectId", "idempotencyKey"]),

  artifacts: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    revisionId: v.optional(v.id("designRevisions")),
    kind: v.union(
      v.literal("native"),
      v.literal("glb"),
      v.literal("step"),
      v.literal("stl"),
      v.literal("attachment"),
    ),
    storageKey: v.string(),
    status: v.union(v.literal("pending_upload"), v.literal("ready"), v.literal("rejected")),
    bytes: v.optional(v.number()),
    sha256: v.optional(v.string()),
    mimeType: v.string(),
    fileName: v.string(),
    engineVersion: v.optional(v.string()),
    validationStatus: v.optional(validationStatus),
    rejectReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_revision", ["revisionId"]),

  validationReports: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    validationType: v.literal("measurement"),
    result: validationStatus,
    errorCount: v.number(),
    findings: v.array(finding),
    executedAt: v.number(),
  }).index("by_revision", ["revisionId"]),
});
