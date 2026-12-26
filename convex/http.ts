import { httpRouter } from "convex/server";
import { itn } from "./billing";

/** HTTP routes. PayFast posts payment notifications here (5.4.1). */
const http = httpRouter();
http.route({ path: "/payfast/itn", method: "POST", handler: itn });
export default http;
