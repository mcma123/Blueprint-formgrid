import { httpRouter } from "convex/server";
import { itn } from "./billing";
import { preflight, serve } from "./storageHttp";

/** HTTP routes. PayFast posts payment notifications here (5.4.1). */
const http = httpRouter();
http.route({ path: "/payfast/itn", method: "POST", handler: itn });
// STORAGE_BACKEND=convex: signed object URLs (storageHttp.ts). Off with any other backend.
for (const method of ["GET", "PUT", "DELETE"] as const)
  http.route({ pathPrefix: "/storage/", method, handler: serve });
http.route({ pathPrefix: "/storage/", method: "OPTIONS", handler: preflight });
export default http;
