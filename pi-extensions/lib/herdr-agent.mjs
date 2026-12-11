// What one `herdr agent get <name>` answer means. Kept apart from orch-dispatch.ts so
// it can be tested without the pi runtime.

/**
 * Read the result of `herdr agent get` as one of:
 *   { state: "found", agent }    -- herdr answered with the agent
 *   { state: "absent" }          -- herdr answered agent_not_found
 *   { state: "unknown", detail } -- anything else: a timeout, a socket error, output
 *                                   that is not an agent
 * Only herdr's own agent_not_found counts as absent. A herdr that did not answer has
 * not said the agent is gone.
 */
export function readAgentGet({ code, stdout, stderr }) {
  const out = String(stdout ?? "");
  const err = String(stderr ?? "");
  if (Number(code) === 0) {
    const agent = parse(out)?.result?.agent;
    if (agent && typeof agent === "object") return { state: "found", agent };
    return { state: "unknown", detail: `herdr agent get printed no agent: ${(out || err).trim() || "(no output)"}` };
  }
  if (parse(err)?.error?.code === "agent_not_found" || parse(out)?.error?.code === "agent_not_found") {
    return { state: "absent" };
  }
  return { state: "unknown", detail: `herdr agent get exited ${code}: ${(err || out).trim() || "(no output)"}` };
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
