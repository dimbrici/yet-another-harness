// Where the global suites find the one input they cannot own: the shared bash
// relay library.
//
// The suites test the tracked library, framework/helpers/relay-lib.sh, which this
// file resolves from its own location. ORCH_RELAY_LIB overrides that, for example to
// point at a live <repo>/.planning/orch/relay-lib.sh. A test that cannot find the
// library fails loudly: a skipped pin is a pin nobody is holding.

import { existsSync } from "node:fs";
import { resolve } from "node:path";

const TRACKED_RELAY_LIB = resolve(import.meta.dirname, "..", "..", "framework", "helpers", "relay-lib.sh");

/**
 * Absolute path to a relay-lib.sh, or null when it is missing.
 * Callers assert instead of skipping.
 */
export function findRelayLib(env = process.env) {
  const explicit = env.ORCH_RELAY_LIB;
  const path = explicit ? resolve(explicit) : TRACKED_RELAY_LIB;
  return existsSync(path) ? path : null;
}

/** Text for an assertion message, so a failure says what to set. */
export const RELAY_LIB_HINT =
  "the tracked framework/helpers/relay-lib.sh is missing; or set ORCH_RELAY_LIB to a live .planning/orch/relay-lib.sh";
