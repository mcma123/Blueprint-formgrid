import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Production monitoring (5.5.2): alert rules are evaluated every minute.
crons.interval("evaluate alerts", { minutes: 1 }, internal.ops.evaluateAlerts, {});
export default crons;
