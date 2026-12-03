#!/usr/bin/env node
/**
 * P1 agent container entrypoint.
 *
 * The mounted per-trial configuration is the only configuration input. This process
 * turns it into the harness's own command line and hands over to the harness. It never
 * reads, copies or prints a credential value: it only reports which credential inputs
 * are present (names, never values).
 *
 * Environment:
 *   P1_CONFIG      configuration file path     (default /trial/config.json, mounted :ro)
 *   P1_AGENT_DIR   harness state directory     (default /p1/agent, image-local, writable)
 *
 * Configuration fields (all optional, unknown fields are ignored):
 *   model      harness model id
 *   provider   harness provider id
 *   thinking   harness thinking level
 *   models     models file content, written to <agent-dir>/models.json verbatim
 *   agentArgs  extra harness arguments, appended before the caller's arguments
 *
 * Usage:
 *   entrypoint.mjs [--probe-credential] [-- <harness arguments>]
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const DEFAULT_CONFIG_PATH = "/trial/config.json";
const DEFAULT_AGENT_DIR = "/p1/agent";
const PROBE_FLAG = "--probe-credential";
/** Credential variable names worth reporting the presence of (spec Rule 1.4). */
const CREDENTIAL_ENV_PATTERN = /^[A-Z0-9]+(?:_[A-Z0-9]+)*_API_KEY$/;
/** Fields of `pi auth check --json` that are safe to print (no credential material). */
const SAFE_AUTH_FIELDS = ["provider", "status", "method", "source"];

function fail(message) {
  process.stderr.write(`p1-entrypoint: ${message}\n`);
  process.exit(2);
}

function readConfig(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    fail(`cannot read configuration at ${path}: ${error.code ?? error.message}`);
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    fail(`configuration at ${path} is not valid JSON: ${error.message}`);
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    fail(`configuration at ${path} must be a JSON object`);
  }
  return config;
}

function requireString(config, key) {
  const value = config[key];
  if (value !== undefined && typeof value !== "string") {
    fail(`configuration field ${key} must be a string`);
  }
  return value;
}

/** Write the models file, if the configuration carries one. Returns its path or null. */
function writeModels(config, agentDir) {
  if (config.models === undefined) {
    return null;
  }
  if (typeof config.models !== "object" || config.models === null) {
    fail("configuration field models must be an object");
  }
  const path = join(agentDir, "models.json");
  writeFileSync(path, `${JSON.stringify(config.models, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/** Harness arguments derived from the configuration. */
function harnessArgs(config, agentDir) {
  const args = ["--agent-dir", agentDir];
  const model = requireString(config, "model");
  if (model) {
    args.push("--model", model);
  }
  const provider = requireString(config, "provider");
  if (provider) {
    args.push("--provider", provider);
  }
  const thinking = requireString(config, "thinking");
  if (thinking) {
    args.push("--thinking", thinking);
  }
  if (config.agentArgs !== undefined) {
    if (!Array.isArray(config.agentArgs) || config.agentArgs.some((a) => typeof a !== "string")) {
      fail("configuration field agentArgs must be an array of strings");
    }
    args.push(...config.agentArgs);
  }
  return args;
}

function runHarness(config, agentDir, passthrough) {
  const result = spawnSync("pi", [...harnessArgs(config, agentDir), ...passthrough], {
    stdio: "inherit",
  });
  if (result.error) {
    fail(`cannot start the harness: ${result.error.message}`);
  }
  return result.status ?? 1;
}

/**
 * Report credential availability without printing any credential material:
 * which credential variables are set, whether an auth file is mounted, and what the
 * harness itself says about provider authentication.
 */
function probeCredential(config, configPath, trialDir, agentDir, modelsPath) {
  const names = Object.keys(process.env)
    .filter((name) => CREDENTIAL_ENV_PATTERN.test(name))
    .sort();
  process.stdout.write(`credential_env_names=${names.join(",") || "none"}\n`);
  const configWrite = probeWrite(configPath);
  process.stdout.write(`recorded_config_readonly=${!configWrite.writable}\n`);
  process.stdout.write(`recorded_config_write=${configWrite.detail}\n`);
  process.stdout.write(`models_file=${modelsPath ? "written" : "absent"}\n`);
  const authPath = join(agentDir, "auth.json");
  const authPresent = existsSync(authPath);
  process.stdout.write(`auth_file=${authPresent ? "present" : "absent"}\n`);
  if (authPresent) {
    const authWrite = probeWrite(authPath);
    process.stdout.write(`auth_file_readonly=${!authWrite.writable}\n`);
    process.stdout.write(`auth_file_write=${authWrite.detail}\n`);
    process.stdout.write(`auth_file_bind=${isBindMount(authPath)}\n`);
  }
  process.stdout.write(`recorded_config_bind=${isBindMount(configPath)}\n`);
  const copies = findCopies(agentDir, trialDir, { configPath, authPath, authPresent });
  process.stdout.write(`config_copy_in_bundle=${copies.config}\n`);
  process.stdout.write(`credential_copy_in_bundle=${copies.credential}\n`);
  process.stdout.write(`bundle_traversal=${copies.traversal}\n`);

  const provider = requireString(config, "provider");
  if (!provider) {
    process.stdout.write("auth_check=skipped(no provider configured)\n");
    return 0;
  }
  const result = spawnSync(
    "pi",
    ["auth", "check", "--provider", provider, "--json", "--agent-dir", agentDir],
    { encoding: "utf8" },
  );
  if (result.error) {
    fail(`cannot run the harness auth check: ${result.error.message}`);
  }
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    process.stdout.write(`auth_check=unparseable(exit=${result.status})\n`);
    return 1;
  }
  for (const field of SAFE_AUTH_FIELDS) {
    if (typeof report[field] === "string") {
      process.stdout.write(`auth_check_${field}=${report[field]}\n`);
    }
  }
  return result.status ?? 1;
}

/**
 * Look for copies of the recorded configuration and of the credential inside the harness
 * state directory. The mount itself is expected; a second file with the same bytes is a
 * copy and fails the no-copy rule.
 * @param {string} agentDir harness state directory inside the container
 * @param {{configPath: string, authPath: string, authPresent: boolean}} paths
 * @returns {{config: string, credential: string, traversal: string}} flags as strings
 */
function findCopies(agentDir, trialDir, paths) {
  const configBytes = readFileSync(paths.configPath);
  const credentialBytes = paths.authPresent ? readFileSync(paths.authPath) : null;
  let config = "false";
  let credential = "false";
  let scanned = 0;
  const walk = (dir) => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      scanned += 1;
      if (path === paths.authPath || path === paths.configPath) {
        continue;
      }
      const bytes = readFileSync(path);
      if (configBytes.length > 0 && bytes.includes(configBytes)) {
        config = "true";
      }
      if (credentialBytes && credentialBytes.length > 0 && bytes.includes(credentialBytes)) {
        credential = "true";
      }
    }
  };
  walk(agentDir);
  walk(trialDir);
  return { config, credential, traversal: `${scanned > 0}` };
}

/**
 * Report whether a path arrives as a bind mount rather than as a copied file.
 *
 * @param {string} path absolute path inside the container
 * @returns {string} "true", "false", or "unknown" when mountinfo is unreadable
 */
function isBindMount(path) {
  try {
    const mountinfo = readFileSync("/proc/self/mountinfo", "utf8");
    return mountinfo.split("\n").some((line) => line.split(" ")[4] === path)
      ? "true"
      : "false";
  } catch {
    return "unknown";
  }
}

function probeWrite(path) {
  if (!existsSync(path)) {
    fail(`expected a file at ${path}, and none is there`);
  }
  try {
    appendFileSync(path, "");
  } catch (error) {
    return { writable: false, detail: `denied(${error.code ?? "error"})` };
  }
  return { writable: true, detail: "allowed" };
}

function main(argv) {
  const probe = argv.includes(PROBE_FLAG);
  const passthrough = argv.filter((argument) => argument !== PROBE_FLAG);
  const configPath = process.env.P1_CONFIG ?? DEFAULT_CONFIG_PATH;
  const config = readConfig(configPath);
  const trialDir = process.env.P1_TRIAL_DIR ?? dirname(configPath);
  const agentDir = process.env.P1_AGENT_DIR ?? DEFAULT_AGENT_DIR;
  mkdirSync(agentDir, { recursive: true });
  const modelsPath = writeModels(config, agentDir);
  process.exitCode = probe
    ? probeCredential(config, configPath, trialDir, agentDir, modelsPath)
    : runHarness(config, agentDir, passthrough);
}

main(process.argv.slice(2));
