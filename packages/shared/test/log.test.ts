import { describe, expect, it } from "vitest";
import { createLogger } from "../src/log.js";

describe("structured logging (5.5.1)", () => {
  it("writes one JSON object per line with the common fields", () => {
    const lines: string[] = [];
    const log = createLogger(
      "cad-worker",
      { workerId: "w1" },
      { write: (l) => lines.push(l) },
    ).child({ jobId: "j1" });
    log.info("job claimed", { attempt: 1 });
    const rec = JSON.parse(lines[0]!);
    expect(rec).toMatchObject({
      level: "info",
      service: "cad-worker",
      msg: "job claimed",
      workerId: "w1",
      jobId: "j1",
      attempt: 1,
    });
    expect(new Date(rec.ts).toString()).not.toBe("Invalid Date");
  });

  it("never logs secrets", () => {
    const lines: string[] = [];
    const log = createLogger("agent", {}, { write: (l) => lines.push(l) });
    log.error("call failed", {
      workerSecret: "abc",
      headers: { Authorization: "Bearer xyz" },
      detail: "key sk-or-v1-0123456789abcdef in the message",
      err: new Error("upstream said sk-ant-api03-aaaaaaaaaaaa"),
    });
    expect(lines[0]).not.toMatch(/abc"|xyz|sk-or-v1-0123|sk-ant-api03/);
    expect(lines[0]).toContain("[redacted]");
  });

  it("drops lines below the level", () => {
    const lines: string[] = [];
    createLogger("api", {}, { level: "warn", write: (l) => lines.push(l) }).info("quiet");
    expect(lines).toEqual([]);
  });
});
