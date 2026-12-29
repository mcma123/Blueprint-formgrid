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
  group: v.optional(v.string()),
});

export const featureGroup = v.union(
  v.literal("body"),
  v.literal("shell"),
  v.literal("holes"),
  v.literal("vents"),
);

/** Engine timeline features of a revision, by group, so a later edit can remove a group. */
export const featureRef = v.object({ group: featureGroup, id: v.number(), name: v.string() });

export const operationRecord = v.object({ command: v.string(), params: v.any() });

/** Engine `measure` of the part's body: topology counts, area and (with a material) mass. */
export const bodyInspection = v.object({
  areaMm2: v.number(),
  faces: v.number(),
  edges: v.number(),
  vertices: v.number(),
  faceTypes: v.record(v.string(), v.number()),
  centerOfMass: v.array(v.number()),
  material: v.optional(v.string()),
  densityGPerCm3: v.optional(v.number()),
  massG: v.optional(v.number()),
});

export const artifactKind = v.union(
  v.literal("native"),
  v.literal("glb"),
  v.literal("step"),
  v.literal("stl"),
  v.literal("iges"),
  v.literal("obj"),
  v.literal("3mf"),
  v.literal("drawing_svg"),
  v.literal("drawing_svg_blueprint"),
  v.literal("drawing_pdf"),
  v.literal("drawing_dxf"),
  // Phase 3 (IfcOpenShell): IFC is the authoritative building model; the rest derive from it.
  v.literal("ifc"),
  v.literal("plan_svg"),
  v.literal("elevations_svg"),
  v.literal("section_svg"),
  v.literal("attachment"),
);

export const designEngine = v.union(v.literal("solidcraft"), v.literal("ifcopenshell"));

/** Assembly summary (Phase 4): each part measured where placed, engine interference results. */
export const assemblySummary = v.object({
  parts: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      bodyName: v.string(),
      quantity: v.number(),
      bboxMin: v.array(v.number()),
      bboxMax: v.array(v.number()),
      volumeMm3: v.number(),
      material: v.optional(v.string()),
      massG: v.optional(v.number()),
    }),
  ),
  interferences: v.array(v.object({ a: v.string(), b: v.string(), volumeMm3: v.number() })),
  pairsChecked: v.number(),
  joints: v.optional(
    v.array(
      v.object({
        id: v.string(),
        type: v.string(),
        a: v.string(),
        b: v.string(),
        dof: v.union(v.number(), v.null()),
        expectedDof: v.number(),
      }),
    ),
  ),
});

/** Building summary measured from the IFC (Phase 3); absent on mechanical revisions. */
export const buildingSummary = v.object({
  ifcSchema: v.string(),
  storeys: v.array(v.object({ name: v.string(), elevationM: v.number() })),
  spaces: v.array(
    v.object({
      specId: v.string(),
      globalId: v.string(),
      name: v.string(),
      type: v.string(),
      storey: v.string(),
      netAreaM2: v.number(),
      expectedNetAreaM2: v.number(),
      outline: v.array(v.array(v.number())),
    }),
  ),
  netFloorAreaM2: v.number(),
  counts: v.record(v.string(), v.number()),
  elements: v.array(
    v.object({
      name: v.string(),
      ifcClass: v.string(),
      globalId: v.string(),
      storey: v.string(),
      specId: v.optional(v.string()),
      material: v.optional(v.string()),
      volumeM3: v.number(),
    }),
  ),
});

/** Parameter-level summary of a change, as the backend computed it (design-schema diff). */
export const changeSummary = v.object({
  typeChanged: v.boolean(),
  fromType: v.string(),
  toType: v.string(),
  changes: v.array(
    v.object({
      key: v.string(),
      group: v.string(),
      from: v.optional(v.number()),
      to: v.optional(v.number()),
    }),
  ),
  addedGroups: v.array(v.string()),
  removedGroups: v.array(v.string()),
  materialChanged: v.boolean(),
});

const orgRole = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
const memberRole = v.union(v.literal("editor"), v.literal("reviewer"), v.literal("viewer"));
const trainKind = v.union(
  v.literal("dxf"),
  v.literal("svg"),
  v.literal("ifc"),
  v.literal("png"),
  v.literal("jpg"),
  v.literal("pdf"),
);
const usageKind = v.union(
  v.literal("message"),
  v.literal("job"),
  v.literal("compute_ms"),
  v.literal("storage_bytes"),
  v.literal("share_link"),
  v.literal("invite"),
);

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
    /** Phase 5: a project may belong to an organisation; its members get access by org role. */
    orgId: v.optional(v.id("organizations")),
    name: v.string(),
    description: v.optional(v.string()),
    category: projectCategory,
    status: projectStatus,
    archived: v.boolean(),
    currentRevisionId: v.optional(v.id("designRevisions")),
    currentJobId: v.optional(v.id("designJobs")),
    meshQuality: v.optional(meshQuality),
    /** Last revision number handed out (builds reserve theirs when they start, §5.8). */
    revisionCounter: v.optional(v.number()),
    /** Phase 5: the community gallery entry this project was remixed from. */
    remixedFrom: v.optional(v.id("gallerySubmissions")),
    updatedAt: v.number(),
  })
    .index("by_owner_archived_updated", ["ownerId", "archived", "updatedAt"])
    .index("by_org_archived_updated", ["orgId", "archived", "updatedAt"])
    .searchIndex("search_name", { searchField: "name", filterFields: ["ownerId", "archived"] }),

  designDocuments: defineTable({
    projectId: v.id("projects"),
    documentType: v.union(v.literal("mechanical_part"), v.literal("building")),
    engine: designEngine,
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
    operation: v.union(
      v.literal("create"),
      v.literal("modify"),
      v.literal("rebuild"),
      v.literal("restore"),
    ),
    specificationId: v.id("designSpecifications"),
    jobId: v.id("designJobs"),
    parameters: v.array(revisionParameter),
    /** From-scratch engine recipe: replays this revision in an empty design (§5.8). */
    commands: v.array(operationRecord),
    /** What actually ran for this revision (the diff for a modification). */
    operations: v.optional(v.array(operationRecord)),
    features: v.optional(v.array(featureRef)),
    inspection: v.optional(bodyInspection),
    building: v.optional(buildingSummary),
    assembly: v.optional(assemblySummary),
    change: v.optional(changeSummary),
    /** A restore points at the revision whose files and state it reinstates. */
    restoredFromRevisionId: v.optional(v.id("designRevisions")),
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

  /** Components of each revision (4.3.2): parts, or building elements, with measured properties. */
  components: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    componentId: v.string(),
    name: v.string(),
    type: v.string(),
    quantity: v.number(),
    material: v.optional(v.string()),
    properties: v.any(),
  }).index("by_revision", ["revisionId"]),

  /** Relationships between a revision's components (4.3.2): from the spec, or IFC containment. */
  relationships: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    source: v.string(),
    target: v.string(),
    type: v.string(),
  }).index("by_revision", ["revisionId"]),

  /** Supplier listings a user checked (4.5): always with a source URL, who and when. */
  partListings: defineTable({
    projectId: v.id("projects"),
    componentKey: v.string(),
    supplier: v.string(),
    sourceUrl: v.string(),
    manufacturer: v.optional(v.string()),
    mpn: v.optional(v.string()),
    price: v.optional(v.number()),
    currency: v.optional(v.string()),
    availability: v.optional(v.string()),
    verifiedAt: v.number(),
    verifiedBy: v.id("users"),
  }).index("by_project", ["projectId"]),

  conversations: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
  }).index("by_project", ["projectId"]),

  messages: defineTable({
    conversationId: v.id("conversations"),
    projectId: v.id("projects"),
    /** Phase 5: who wrote a user turn (projects can have several collaborators). */
    authorId: v.optional(v.id("users")),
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
    /** A change the agent proposed against the current revision (§12, 2.1.2). */
    proposalId: v.optional(v.id("proposedChanges")),
    /** 0 for a user turn; n for the agent's nth bounded repair attempt (§12 step 14). */
    repairAttempt: v.optional(v.number()),
    /** Phase 9: the agent's follow-up after a successful build (reads the engine report). */
    buildReview: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_conversation", ["conversationId", "createdAt"]),

  designJobs: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    /** Phase 5: the user who asked for the job (metering); the project owner otherwise. */
    requestedBy: v.optional(v.id("users")),
    type: v.union(v.literal("cad_generate"), v.literal("cad_modify"), v.literal("bim_generate")),
    /** Revision number reserved for this job's result (title block, history). */
    revisionNumber: v.optional(v.number()),
    status: jobStatus,
    stage: v.string(),
    progress: v.number(),
    engine: designEngine,
    attempt: v.number(),
    maxAttempts: v.number(),
    idempotencyKey: v.string(),
    specificationId: v.id("designSpecifications"),
    parentRevisionId: v.optional(v.id("designRevisions")),
    revisionId: v.optional(v.id("designRevisions")),
    messageId: v.optional(v.id("messages")),
    change: v.optional(changeSummary),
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
    kind: artifactKind,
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

  /**
   * STORAGE_BACKEND=convex: maps a project-scoped object key to its Convex file. Written
   * only by the signed-URL HTTP routes in storageHttp.ts.
   */
  storedObjects: defineTable({
    key: v.string(),
    storageId: v.id("_storage"),
    contentType: v.string(),
    bytes: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  validationReports: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    validationType: v.union(v.literal("measurement"), v.literal("design")),
    result: validationStatus,
    errorCount: v.number(),
    findings: v.array(finding),
    executedAt: v.number(),
    /**
     * The validation agent's explanation (§11.5). Advisory only: the result above comes from
     * the deterministic checks and is never changed by it.
     */
    explanation: v.optional(
      v.object({
        summary: v.string(),
        items: v.array(
          v.object({ check: v.string(), explanation: v.string(), proposedFix: v.string() }),
        ),
        model: v.string(),
        createdAt: v.number(),
      }),
    ),
  }).index("by_revision", ["revisionId"]),

  /** A change proposed against a revision, waiting for the user (§5.3 pending changes). */
  proposedChanges: defineTable({
    projectId: v.id("projects"),
    baseRevisionId: v.id("designRevisions"),
    spec: v.any(),
    change: changeSummary,
    summary: v.string(),
    source: v.union(v.literal("agent"), v.literal("manual")),
    messageId: v.optional(v.id("messages")),
    status: v.union(
      v.literal("pending"),
      v.literal("applied"),
      v.literal("discarded"),
      v.literal("superseded"),
    ),
    jobId: v.optional(v.id("designJobs")),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
  }).index("by_project_status", ["projectId", "status"]),

  // ---------------------------------------------------------------- Phase 5: collaboration
  organizations: defineTable({
    name: v.string(),
    createdBy: v.id("users"),
    settings: v.object({ allowShareLinks: v.boolean() }),
    createdAt: v.number(),
  }),

  orgMembers: defineTable({
    orgId: v.id("organizations"),
    userId: v.id("users"),
    role: orgRole,
    addedBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_org", ["orgId"])
    .index("by_user", ["userId"])
    .index("by_org_user", ["orgId", "userId"]),

  projectMembers: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    role: memberRole,
    addedBy: v.id("users"),
    via: v.union(v.literal("invite"), v.literal("link")),
    createdAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_user", ["userId"])
    .index("by_project_user", ["projectId", "userId"]),

  projectInvites: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    role: memberRole,
    invitedBy: v.id("users"),
    status: v.union(
      v.literal("pending"),
      v.literal("accepted"),
      v.literal("declined"),
      v.literal("revoked"),
    ),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
  })
    .index("by_project_status", ["projectId", "status"])
    .index("by_user_status", ["userId", "status"]),

  shareLinks: defineTable({
    projectId: v.id("projects"),
    /** SHA-256 of the token; the token itself is shown once and never stored. */
    tokenHash: v.string(),
    role: v.union(v.literal("viewer"), v.literal("reviewer")),
    createdBy: v.id("users"),
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    uses: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_project", ["projectId"]),

  reviews: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    revisionNumber: v.number(),
    reviewerId: v.id("users"),
    reviewerName: v.string(),
    /** The reviewer's project role when they reviewed. */
    reviewerRole: v.string(),
    decision: v.union(v.literal("approved"), v.literal("changes_requested"), v.literal("comment")),
    comment: v.string(),
    /** The revision's validation status at review time (a review never changes it). */
    validationStatusAtReview: v.string(),
    /** Self-declared professional credentials; FORMGRID does not verify them. */
    professional: v.optional(
      v.object({
        discipline: v.string(),
        registrationBody: v.string(),
        registrationNumber: v.string(),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_revision", ["revisionId", "createdAt"])
    .index("by_project", ["projectId", "createdAt"]),

  auditLog: defineTable({
    projectId: v.optional(v.id("projects")),
    orgId: v.optional(v.id("organizations")),
    actorId: v.optional(v.id("users")),
    action: v.string(),
    detail: v.string(),
    at: v.number(),
  })
    .index("by_project_at", ["projectId", "at"])
    .index("by_org_at", ["orgId", "at"]),

  usageEvents: defineTable({
    userId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    kind: usageKind,
    amount: v.number(),
    at: v.number(),
  }).index("by_user_kind_at", ["userId", "kind", "at"]),

  errorEvents: defineTable({
    service: v.string(),
    code: v.string(),
    /** Same code + normalised message → one group. */
    fingerprint: v.string(),
    message: v.string(),
    count: v.number(),
    firstSeen: v.number(),
    lastSeen: v.number(),
    sampleJobId: v.optional(v.id("designJobs")),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_last_seen", ["lastSeen"]),

  workerHeartbeats: defineTable({
    workerId: v.string(),
    service: v.string(),
    version: v.string(),
    lastSeen: v.number(),
  }).index("by_worker", ["workerId"]),

  alerts: defineTable({
    rule: v.string(),
    status: v.union(v.literal("firing"), v.literal("resolved")),
    message: v.string(),
    firedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  }).index("by_rule_status", ["rule", "status"]),

  // ---------------------------------------------------------------- Phase 5: billing (PayFast)
  /** One PayFast subscription checkout; its id is the m_payment_id PayFast echoes back. */
  subscriptions: defineTable({
    userId: v.id("users"),
    plan: v.union(v.literal("pro"), v.literal("team")),
    status: v.union(
      v.literal("pending"),
      v.literal("active"),
      v.literal("cancelled"),
      v.literal("failed"),
      v.literal("abandoned"),
    ),
    /** Monthly amount in rand at checkout; every notification must match it. */
    amount: v.number(),
    mode: v.union(v.literal("sandbox"), v.literal("live")),
    /** PayFast's subscription token, from the first successful payment. */
    pfToken: v.optional(v.string()),
    lastPaymentAt: v.optional(v.number()),
    /** The plan applies until this time (last payment + one month + grace). */
    paidUntil: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_user", ["userId", "createdAt"]),

  /** Every payment notification received, kept for idempotency and audit. */
  billingEvents: defineTable({
    subscriptionId: v.optional(v.id("subscriptions")),
    pfPaymentId: v.string(),
    paymentStatus: v.string(),
    amountGross: v.number(),
    outcome: v.union(v.literal("applied"), v.literal("duplicate"), v.literal("rejected")),
    reason: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_pf_payment", ["pfPaymentId", "paymentStatus"])
    .index("by_subscription", ["subscriptionId", "at"]),

  // ---------------------------------------------------------------- Phase 5: community gallery
  /** A revision its owner offered to the public gallery; published only after moderation. */
  gallerySubmissions: defineTable({
    projectId: v.id("projects"),
    revisionId: v.id("designRevisions"),
    specificationId: v.id("designSpecifications"),
    ownerId: v.id("users"),
    ownerName: v.string(),
    title: v.string(),
    description: v.string(),
    category: projectCategory,
    allowRemix: v.boolean(),
    status: v.union(
      v.literal("pending"),
      v.literal("published"),
      v.literal("rejected"),
      v.literal("withdrawn"),
    ),
    /** Snapshot at submission: the engine's validation status and measured size. */
    validationStatus: v.string(),
    sizeMm: v.array(v.number()),
    remixCount: v.number(),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    decidedBy: v.optional(v.id("users")),
    rejectReason: v.optional(v.string()),
  })
    .index("by_status_created", ["status", "createdAt"])
    .index("by_project", ["projectId", "createdAt"]),

  // ---------------------------------------------------------------- Phase 7: Train mode
  /** One drawing being recreated; its project holds the upload and the recreated IFC. */
  trainSources: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    artifactId: v.optional(v.id("artifacts")),
    fileName: v.string(),
    kind: trainKind,
    /** A floor plan (building) or an orthographic drawing of one part (7.2.5). */
    discipline: v.optional(v.union(v.literal("building"), v.literal("part"))),
    /** A scanned PDF's page image, extracted by the worker for the vision path. */
    rasterKey: v.optional(v.string()),
    rasterKind: v.optional(v.union(v.literal("png"), v.literal("jpg"))),
    /** A part drawing rendered to PNG (outlined text included) for reading and display. */
    previewKey: v.optional(v.string()),
    /** The uploader confirmed they may use this drawing (7.1.6). */
    rightsConfirmedAt: v.number(),
    status: v.union(
      v.literal("awaiting_upload"),
      v.literal("reading"),
      v.literal("queued"),
      v.literal("extracting"),
      v.literal("extracted"),
      v.literal("building"),
      v.literal("confirmed"),
      v.literal("failed"),
    ),
    error: v.optional(errorInfo),
    /** Vision-model reading of a raster plan (untrusted hints). */
    reading: v.optional(v.any()),
    /** Extracted plan (validated against @formgrid/recreate's schema on write). */
    plan: v.optional(v.any()),
    scale: v.optional(
      v.object({
        metresPerUnit: v.number(),
        method: v.string(),
        evidence: v.string(),
        confirmed: v.boolean(),
      }),
    ),
    recreation: v.optional(
      v.object({
        assumptions: v.array(v.string()),
        issues: v.array(v.string()),
        roomIds: v.array(v.array(v.string())),
        shiftM: v.array(v.number()),
        walls: v.optional(
          v.object({
            exteriorM: v.number(),
            interiorM: v.number(),
            exteriorMeasured: v.boolean(),
            interiorMeasured: v.boolean(),
          }),
        ),
        /** Parts: the bounding box the drawing implies [x, y, z] mm. */
        expectedBox: v.optional(v.array(v.number())),
        jobId: v.optional(v.id("designJobs")),
      }),
    ),
    confirmedAt: v.optional(v.number()),
    confirmedBy: v.optional(v.id("users")),
    exampleId: v.optional(v.id("trainExamples")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId", "createdAt"]),

  trainJobs: defineTable({
    sourceId: v.optional(v.id("trainSources")),
    exampleId: v.optional(v.id("trainExamples")),
    evalRunId: v.optional(v.id("trainEvalRuns")),
    projectId: v.optional(v.id("projects")),
    kind: trainKind,
    storageKey: v.string(),
    mode: v.optional(v.union(v.literal("plan"), v.literal("part"))),
    stage: v.optional(v.union(v.literal("ingest"), v.literal("render"))),
    hints: v.optional(v.any()),
    status: v.union(
      v.literal("queued"),
      v.literal("running"),
      v.literal("completed"),
      v.literal("failed"),
    ),
    claimedBy: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    attempt: v.number(),
    error: v.optional(errorInfo),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_status_created", ["status", "createdAt"])
    .index("by_source", ["sourceId"])
    .index("by_eval", ["evalRunId"]),

  /** A user-confirmed pair (drawing, verified specification), with consent and provenance. */
  trainExamples: defineTable({
    ownerId: v.id("users"),
    orgId: v.optional(v.id("organizations")),
    projectId: v.id("projects"),
    fileName: v.string(),
    kind: trainKind,
    storageKey: v.string(),
    plan: v.any(),
    metresPerUnit: v.number(),
    spec: v.any(),
    summary: v.object({
      rooms: v.number(),
      storeys: v.number(),
      netAreaM2: v.number(),
      roomTypes: v.array(v.string()),
    }),
    consent: v.boolean(),
    heldOut: v.boolean(),
    provenance: v.object({
      uploadedBy: v.id("users"),
      rightsConfirmedAt: v.number(),
      confirmedBy: v.id("users"),
      confirmedAt: v.number(),
    }),
    createdAt: v.number(),
  })
    .index("by_owner", ["ownerId", "createdAt"])
    .index("by_org", ["orgId", "createdAt"]),

  trainEvalRuns: defineTable({
    ownerId: v.id("users"),
    status: v.union(v.literal("running"), v.literal("completed")),
    total: v.number(),
    results: v.array(
      v.object({
        exampleId: v.id("trainExamples"),
        fileName: v.string(),
        kind: v.string(),
        score: v.optional(v.number()),
        roomsMatched: v.optional(v.number()),
        roomsExpected: v.optional(v.number()),
        maxAreaErrorPct: v.optional(v.number()),
        openingsMatched: v.optional(v.number()),
        openingsExpected: v.optional(v.number()),
        error: v.optional(v.string()),
      }),
    ),
    meanScore: v.optional(v.number()),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index("by_owner", ["ownerId", "createdAt"]),
});
