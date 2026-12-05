import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Report } from "./guard.ts";

/** One line per decision, with a hash of the full report so the entry can be checked later. */
export function logDecision(report: Report, path = (process.env.SWAPGUARD_LOG && process.env.SWAPGUARD_LOG.trim()) || "decisions.jsonl") {
  const body = JSON.stringify(report);
  const entry = {
    at: report.checkedAt,
    verdict: report.verdict,
    request: report.request,
    shortfallBps: report.numbers.shortfallBps,
    reasons: report.reasons.map((r) => r.code),
    sha256: createHash("sha256").update(body).digest("hex"),
  };
  appendFileSync(path, JSON.stringify(entry) + "\n");
  return entry;
}
