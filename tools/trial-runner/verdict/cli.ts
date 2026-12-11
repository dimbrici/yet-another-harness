// usage: node verdict/cli.ts <harbor-job-dir>
// Prints one JSON line per trial, then a count per verdict. Read-only: rerunning gives the same output.
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { judgeTrial, type Verdict } from "./verdict.ts";

const jobDir = process.argv[2];
if (!jobDir) {
  console.error("usage: node verdict/cli.ts <harbor-job-dir>");
  process.exit(64);
}

const counts: Record<Verdict, number> = { pass: 0, fail: 0, "not-run": 0, "not-graded": 0 };
for (const entry of readdirSync(jobDir, { withFileTypes: true })) {
  const trialDir = join(jobDir, entry.name);
  if (!entry.isDirectory() || !existsSync(join(trialDir, "result.json"))) continue;
  const record = judgeTrial(trialDir);
  counts[record.verdict]++;
  console.log(JSON.stringify({ trial: entry.name, ...record }));
}
console.log(JSON.stringify({ counts }));
