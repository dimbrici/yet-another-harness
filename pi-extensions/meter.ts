/**
 * Record what each pi session costs.
 *
 * pi loads every file in pi-extensions/ into every session -- the Orchestrator, dispatched
 * workers, ad-hoc and trial runs alike -- so this one extension meters them all. Each time
 * the agent settles it appends the session's running totals (calls, tokens, dollars,
 * context size, models) to a JSON-lines file, for analysis and for comparing trial runs.
 * In a harness project that is .planning/meter/<agent name>.jsonl; see meterFile for the
 * rest.
 *
 * It also works in a plain pi setup: with no herdr agent the name falls back to the
 * session id, and without .planning/ the file goes under ~/.pi/agent/meter.
 *
 * The model never sees it: no tool, no message, no prompt change. Nothing is limited by
 * it either; it only records. A problem here is written to stderr at most and never
 * disturbs the session. The counting and the file live in ./lib/meter.mjs.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { meterFile, recordMeter } from "./lib/meter.mjs";
import { whoami } from "./lib/run-identity.mjs";

export default function (pi: ExtensionAPI) {
  let name: string | undefined;
  let last: any;

  pi.on("session_start", async (_event: any, ctx: any) => {
    last = undefined;
    name = undefined;
    try {
      name = whoami()?.name || `session-${ctx.sessionManager.getSessionId()}`;
    } catch (error: any) {
      process.stderr.write(`meter: could not name the session: ${error?.message ?? error}\n`);
    }
  });

  pi.on("agent_settled", async (_event: any, ctx: any) => {
    try {
      const session = ctx.sessionManager.getSessionId();
      name ??= whoami()?.name || `session-${session}`;
      const record = recordMeter({
        file: meterFile(ctx.cwd, name),
        entries: ctx.sessionManager.getEntries(),
        session,
        agent: name,
        cwd: ctx.cwd,
        last,
      });
      if (record) last = record;
    } catch (error: any) {
      process.stderr.write(`meter: ${error?.message ?? error}\n`);
    }
  });
}
