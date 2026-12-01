// R7 structural routing check: is `.planning/orch/agents/orchestrator-routing.yaml`
// still a `role -> mapping` document that names every framework-declared role?
//
// The accepted YAML subset is deliberately small and stated, not guessed: this
// file is configuration the framework ships and the human edits, and it holds
// flat one-level mappings. Anything outside the subset is reported as a drift
// line instead of being silently accepted, which is what R7 asks for. A document
// that fails the subset is drift, either way (YAML parse failure, or a top-level
// document that is not a role -> mapping).
//
// This module reads text only. It never writes and never touches the disk.

export type RoutingParse =
  | { ok: true; roles: string[] }
  | { ok: false; problem: 'parse' | 'shape'; detail: string };

const TOP_LEVEL_KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*):(.*)$/;
const NESTED_KEY = /^[A-Za-z0-9_"'-][^:]*:(\s.*)?$/;

function isIgnorable(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...';
}

export function parseRouting(text: string): RoutingParse {
  const lines = text.split('\n');
  const roles: string[] = [];
  // Bodies are collected per role so the `role -> mapping` check runs on the
  // lines that actually belong to that role.
  const bodies = new Map<string, number>();

  let current: string | null = null;
  let currentBody = 0;

  const closeRole = () => {
    if (current === null) return;
    bodies.set(current, currentBody);
    current = null;
    currentBody = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isIgnorable(line)) continue;
    const lineNumber = index + 1;

    if (/^[ ]*\t/.test(line) || line.startsWith('\t')) {
      closeRole();
      return { ok: false, problem: 'parse', detail: `line ${lineNumber}: tab indentation is not YAML` };
    }

    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      const match = TOP_LEVEL_KEY.exec(line);
      if (match === null) {
        closeRole();
        return {
          ok: false,
          problem: 'parse',
          detail: `line ${lineNumber}: ${JSON.stringify(line)} is not a top-level "key:" mapping entry`,
        };
      }
      const name = match[1];
      const inlineValue = match[2].trim();
      if (inlineValue !== '' && !inlineValue.startsWith('#')) {
        // `planning: gpt-6` and `planning: [a, b]` are both valid YAML but are
        // not a role -> mapping document (R7's second drift case).
        closeRole();
        return {
          ok: false,
          problem: 'shape',
          detail: `line ${lineNumber}: top-level ${JSON.stringify(name)} has the scalar value ${JSON.stringify(inlineValue)}, not a mapping`,
        };
      }
      closeRole();
      current = name;
      currentBody = 0;
      if (!roles.includes(name)) roles.push(name);
      continue;
    }

    if (current === null) {
      closeRole();
      return {
        ok: false,
        problem: 'parse',
        detail: `line ${lineNumber}: indented content appears before any top-level key`,
      };
    }
    if (!NESTED_KEY.test(line.trim())) {
      return {
        ok: false,
        problem: 'parse',
        detail: `line ${lineNumber}: ${JSON.stringify(line.trim())} is not a mapping entry inside ${JSON.stringify(current)}`,
      };
    }
    currentBody += 1;
  }
  closeRole();

  if (roles.length === 0) {
    return { ok: false, problem: 'shape', detail: 'the document declares no roles, so it is not a role -> mapping' };
  }
  const empty = roles.filter((role) => (bodies.get(role) ?? 0) === 0);
  if (empty.length > 0) {
    return {
      ok: false,
      problem: 'shape',
      detail: `role ${empty.map((role) => JSON.stringify(role)).join(', ')} has no mapping body`,
    };
  }
  return { ok: true, roles };
}

// The roles the framework declares: the top-level keys of the routing file the
// payload ships. A framework file outside the subset declares nothing, so a
// consumer copy of it is judged by its own parse result instead.
export function declaredRoles(frameworkRoutingText: string | null): string[] {
  if (frameworkRoutingText === null) return [];
  const parsed = parseRouting(frameworkRoutingText);
  return parsed.ok ? parsed.roles : [];
}

// Drift lines for one routing file. `text` is the document to judge: the file as
// it is on disk, or the text a seed write is about to place there. Empty means
// "no structural drift".
export function routingDriftLines(
  routingAbs: string,
  text: string | null,
  requiredRoles: string[],
): string[] {
  if (text === null) {
    return [`routing drift: ${routingAbs} is absent; the framework declares roles ${requiredRoles.join(', ')}`];
  }
  const parsed = parseRouting(text);
  if (!parsed.ok) {
    return [`routing drift (${parsed.problem}): ${routingAbs} ${parsed.detail}`];
  }
  const missing = requiredRoles.filter((role) => !parsed.roles.includes(role));
  if (missing.length === 0) return [];
  return [
    `routing drift (role-missing): ${routingAbs} does not declare ${missing.join(', ')} (it declares ${parsed.roles.join(', ')})`,
  ];
}
