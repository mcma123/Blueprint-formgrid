import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";

const optional = v.optional(v.string());

/** Deployment settings. All optional: a missing one makes the feature report NOT_CONFIGURED. */
const app = defineApp({
  env: {
    WORKER_SECRET: optional,
    AGENT_URL: optional,
    AGENT_SECRET: optional,
    STORAGE_BACKEND: optional,
    LOCAL_STORAGE_URL: optional,
    STORAGE_SIGNING_SECRET: optional,
    S3_ENDPOINT: optional,
    S3_REGION: optional,
    S3_BUCKET: optional,
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,
    SIGNED_URL_TTL_SECONDS: optional,
    /** Phase 5: comma-separated usernames who may open the operations dashboard. */
    OPS_USERNAMES: optional,
  },
});
app.use(auth);
app.use(authPassword);
app.use(authUsername);

export default app;
