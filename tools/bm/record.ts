// The consumer-repository ownership deed (R1) and its readers.
//
// The record lives inside the consumer repository, at
// `<project>/.planning/orch/init-record.json`, and is disjoint from the
// machine-home `install-record.json` (R1/R10): different file, different owner,
// different schema. This module owns reading, validating, migrating (R2) and
// writing this record and nothing else.
//
// Readers are permanent (R2): every shape this module has ever written stays
// readable. Version 0 is the unversioned shape a pre-versioning record can have
// (`paths` and `installedAt` spellings); version 1 is the current one, which
// writes `installedPaths` and `initiatedAt`.

import * as path from 'node:path';
import { TABLE_VERSION } from './map.ts';
import { writeFileAtomic, exists, readJsonIfExists, readTextIfExists } from './util.ts';

export const INIT_RECORD_SCHEMA_VERSION = 1;
export const INIT_RECORD_REL = '.planning/orch/init-record.json';

// The recorded framework version: the commit `init` installed from (source.ts).
const RECORD_SHA = /^[0-9a-f]{40}$/;

export type InitRecord = {
  schemaVersion: number;
  tableVersion: string;
  sha: string;
  shortSha: string;
  initiatedAt: string;
  installedPaths: string[];
};

export type InitRecordState = {
  path: string;
  exists: boolean;
  // Present but unusable: R3 routes this to claim-and-continue, never a crash.
  corrupt: boolean;
  detail: string | null;
  record: InitRecord | null;
  // The bytes on disk are not the canonical current form, so the next `init`
  // rewrites the file in place (R2). Deterministic: same input, same output.
  needsMigration: boolean;
  // Schema version actually read from disk, for the printed migration line.
  onDiskSchemaVersion: number | null;
};

export function initRecordPath(project: string): string {
  return path.join(path.resolve(project), INIT_RECORD_REL);
}

// Fixed key order and two-space indent: the record is a reviewed artifact, and a
// stable serialisation is what makes "rewritten in place" idempotent.
export function serializeInitRecord(record: InitRecord): string {
  const ordered: InitRecord = {
    schemaVersion: record.schemaVersion,
    tableVersion: record.tableVersion,
    sha: record.sha,
    shortSha: record.shortSha,
    initiatedAt: record.initiatedAt,
    installedPaths: [...record.installedPaths].sort(),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

// Repo-relative, posix, inside the project, no escape. A record that names
// anything else is corrupt rather than authoritative (R3), because the guard
// could otherwise be talked into writing outside the repository.
export function isSafeRepoPath(value: string): boolean {
  if (value === '' || value.startsWith('/') || value.includes('\\')) return false;
  if (path.posix.isAbsolute(value)) return false;
  const normalized = path.posix.normalize(value);
  if (normalized !== value) return false;
  return !normalized.startsWith('..');
}

function asObject(raw: unknown): Record<string, unknown> | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function readString(raw: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

function readVersion(raw: Record<string, unknown>): number | null {
  const value = raw.schemaVersion;
  if (value === undefined) return 0; // unversioned legacy shape
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

export type NormalizedRecord = { record: InitRecord; fromVersion: number };

// Normalise any readable shape into the current schema. Returns null when the
// content cannot be a record at all, which is corruption, not absence.
export function normalizeInitRecord(raw: unknown): NormalizedRecord | null {
  const asRecord = asObject(raw);
  if (asRecord === null) return null;
  const fromVersion = readVersion(asRecord);
  if (fromVersion === null) return null;
  if (fromVersion > INIT_RECORD_SCHEMA_VERSION) return null;

  const sha = readString(asRecord, ['sha']);
  if (sha === null || !RECORD_SHA.test(sha)) return null;

  // `installedAt` and the snake_case spellings are the legacy aliases accepted by
  // the permanent reader; the current schema writes `initiatedAt` only.
  const initiatedAt = readString(asRecord, ['initiatedAt', 'installedAt', 'initiated_at', 'installed_at']);
  if (initiatedAt === null) return null;

  // `paths` is the version 0 spelling, kept readable forever.
  const rawPaths = Array.isArray(asRecord.installedPaths) ? asRecord.installedPaths : asRecord.paths;
  if (!Array.isArray(rawPaths)) return null;
  const installedPaths: string[] = [];
  for (const entry of rawPaths) {
    if (typeof entry !== 'string' || !isSafeRepoPath(entry)) return null;
    installedPaths.push(entry);
  }

  const tableVersion = readString(asRecord, ['tableVersion']) ?? TABLE_VERSION;
  const shortSha = readString(asRecord, ['shortSha']) ?? sha.slice(0, 12);

  return {
    record: {
      schemaVersion: INIT_RECORD_SCHEMA_VERSION,
      tableVersion,
      sha,
      shortSha,
      initiatedAt,
      installedPaths: [...new Set(installedPaths)].sort(),
    },
    fromVersion,
  };
}

export function readInitRecord(project: string): InitRecordState {
  const recordAbs = initRecordPath(project);
  if (!exists(recordAbs)) {
    return {
      path: recordAbs,
      exists: false,
      corrupt: false,
      detail: null,
      record: null,
      needsMigration: false,
      onDiskSchemaVersion: null,
    };
  }

  const raw = readJsonIfExists(recordAbs);
  const normalized = normalizeInitRecord(raw);
  const onDiskSchemaVersion = (() => {
    const asRecord = asObject(raw);
    if (asRecord === null) return null;
    const value = asRecord.schemaVersion;
    return typeof value === 'number' ? value : 0;
  })();

  if (normalized === null) {
    const newer =
      onDiskSchemaVersion !== null && onDiskSchemaVersion > INIT_RECORD_SCHEMA_VERSION
        ? `it was written by schema v${onDiskSchemaVersion} and this tool writes v${INIT_RECORD_SCHEMA_VERSION}`
        : 'it is not readable as an init record';
    return {
      path: recordAbs,
      exists: true,
      corrupt: true,
      detail: `${recordAbs}: ${newer}`,
      record: null,
      needsMigration: false,
      onDiskSchemaVersion,
    };
  }

  const canonical = serializeInitRecord(normalized.record);
  const onDisk = readTextIfExists(recordAbs);
  return {
    path: recordAbs,
    exists: true,
    corrupt: false,
    detail: null,
    record: normalized.record,
    needsMigration: onDisk !== canonical,
    onDiskSchemaVersion: normalized.fromVersion,
  };
}

export type InitRecordInput = {
  sha: string;
  installedPaths: string[];
  initiatedAt: string;
  tableVersion?: string;
};

// A repeat `init` keeps the original `initiatedAt`, so an unchanged record stays
// byte-identical and the timestamp keeps meaning "when this repository was first
// initiated".
export function buildInitRecord(input: InitRecordInput, previous: InitRecord | null): InitRecord {
  return {
    schemaVersion: INIT_RECORD_SCHEMA_VERSION,
    tableVersion: input.tableVersion ?? TABLE_VERSION,
    sha: input.sha,
    shortSha: input.sha.slice(0, 12),
    initiatedAt: previous === null ? input.initiatedAt : previous.initiatedAt,
    installedPaths: [...new Set(input.installedPaths)].sort(),
  };
}

// Writes the record only when its bytes change, so a repeat run touches nothing.
// Returns true when it wrote.
export function writeInitRecord(project: string, record: InitRecord): boolean {
  const recordAbs = initRecordPath(project);
  const next = serializeInitRecord(record);
  if (readTextIfExists(recordAbs) === next) return false;
  writeFileAtomic(recordAbs, next, 0o644);
  return true;
}
