/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent from "../agent.js";
import type * as artifacts from "../artifacts.js";
import type * as auth from "../auth.js";
import type * as bom from "../bom.js";
import type * as designJobs from "../designJobs.js";
import type * as lib_build from "../lib/build.js";
import type * as lib_chat from "../lib/chat.js";
import type * as lib_repair from "../lib/repair.js";
import type * as lib_storage from "../lib/storage.js";
import type * as messages from "../messages.js";
import type * as permissions from "../permissions.js";
import type * as procurement from "../procurement.js";
import type * as projects from "../projects.js";
import type * as proposals from "../proposals.js";
import type * as revisions from "../revisions.js";
import type * as specifications from "../specifications.js";
import type * as users from "../users.js";
import type * as validation from "../validation.js";
import type * as worker from "../worker.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agent: typeof agent;
  artifacts: typeof artifacts;
  auth: typeof auth;
  bom: typeof bom;
  designJobs: typeof designJobs;
  "lib/build": typeof lib_build;
  "lib/chat": typeof lib_chat;
  "lib/repair": typeof lib_repair;
  "lib/storage": typeof lib_storage;
  messages: typeof messages;
  permissions: typeof permissions;
  procurement: typeof procurement;
  projects: typeof projects;
  proposals: typeof proposals;
  revisions: typeof revisions;
  specifications: typeof specifications;
  users: typeof users;
  validation: typeof validation;
  worker: typeof worker;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
};
