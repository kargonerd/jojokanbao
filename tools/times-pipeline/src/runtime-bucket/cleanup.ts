import {
  RUNTIME_PREFIX,
  jobObjectNames,
  parseProcessGenerationObjectName,
  parseRuntimeJobStatus,
  pendingJobObjectName,
  runtimeProcessGenerationObjects,
  safeJobId,
  type RuntimeJobState,
  type RuntimeObjectInfo,
  type RuntimeObjectStore,
} from "./types.js";
import { committedRuntimeProcessGeneration } from "./process-generation.js";

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const STATUS_OBJECT = /^times\/jobs\/([^/]+)\/status\.json$/u;
const PENDING_OBJECT = /^times\/pending\/([^/]+)\.json$/u;
const PAYLOAD_OBJECT = /^times\/jobs\/([^/]+)\/(?:raw\.tar|processed-[a-f0-9]{64}\.tar\.gz)$/u;

const RECENT_ACTIVE_WINDOW_MS = 2 * HOUR_MS;
const EXPIRY_CLOCK_SKEW_MARGIN_MS = HOUR_MS;
const STATUS_SCAN_CHUNK_SIZE = 64;

export const DEFAULT_RUNTIME_CLEANUP_MAX_JOBS = 1000;
export const DEFAULT_RUNTIME_CLEANUP_READ_CONCURRENCY = 8;

export interface RuntimeJobStatusSummary {
  objectName: string;
  state: RuntimeJobState;
  updatedAt: string;
  stagedProcessObject?: string;
  pendingMarkerObject?: string;
}

export interface RuntimeBucketCleanupOptions {
  now: Date;
  /** A plan is a dry run unless its caller opts in explicitly. */
  apply?: boolean;
  maxDeleteJobs?: number;
  /** Payloads still referenced by a committed pointer must never be deleted. */
  protectedPayloadObjects?: readonly string[];
}

export interface RuntimeOrphanPayloadSummary {
  objectName: string;
  uploadedAt: string;
}

export interface RuntimeBucketCleanupJob {
  jobId: string;
  state: RuntimeJobState;
  updatedAt: string;
  retentionDays: 14 | 30;
  requiresAlert: boolean;
  objects: string[];
}

export interface RuntimeBucketCleanupPlan {
  mode: "dry-run" | "apply";
  jobs: RuntimeBucketCleanupJob[];
  /** Exact object deletion order: payload first, status marker last. */
  objects: string[];
  orphanObjects: string[];
  eligibleJobs: number;
  remainingJobs: number;
  truncated: boolean;
}

export interface RuntimeBucketCleanupRunResult extends RuntimeBucketCleanupPlan {
  scannedStatusObjects: number;
  skippedRecentStatusObjects: number;
  unscannedStatusCandidates: number;
}

function validDate(value: Date, label: string): number {
  const timestamp = value.valueOf();
  if (!Number.isFinite(timestamp)) throw new Error(`${label} must be a valid Date`);
  return timestamp;
}

function updatedTimestamp(value: unknown, objectName: string): number {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Runtime job status has an invalid updatedAt: ${objectName}`);
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`Runtime job status has an invalid updatedAt: ${objectName}`);
  }
  return timestamp;
}

function jobState(value: unknown, objectName: string): RuntimeJobState {
  if (value === "ready" || value === "partial" || value === "done") return value;
  throw new Error(`Runtime job status has an invalid state: ${objectName}`);
}

function statusJobId(objectName: unknown): string {
  if (typeof objectName !== "string") throw new Error("Runtime job object name must be a string");
  const match = STATUS_OBJECT.exec(objectName);
  const jobId = match?.[1];
  if (!jobId) {
    throw new Error(`Unsafe Runtime job status object: ${objectName}`);
  }
  try {
    return safeJobId(jobId);
  } catch {
    throw new Error(`Unsafe Runtime job status object: ${objectName}`);
  }
}

function maximumJobs(value: number | undefined): number {
  const resolved = value ?? DEFAULT_RUNTIME_CLEANUP_MAX_JOBS;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new Error("maxDeleteJobs must be a positive integer");
  }
  return resolved;
}

function positiveConcurrency(value: number | undefined): number {
  const resolved = value ?? DEFAULT_RUNTIME_CLEANUP_READ_CONCURRENCY;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new Error("readConcurrency must be a positive integer");
  }
  return resolved;
}

function payloadJobId(objectName: unknown, label: string): string {
  if (typeof objectName !== "string") throw new Error(`${label} must be a string`);
  const match = PAYLOAD_OBJECT.exec(objectName);
  if (!match?.[1]) throw new Error(`Unsafe ${label}: ${objectName}`);
  const jobId = safeJobId(match[1]);
  if (objectName.includes("/processed-")) {
    const parsed = parseProcessGenerationObjectName(objectName);
    if (parsed.jobId !== jobId) throw new Error(`Unsafe ${label}: ${objectName}`);
  }
  return jobId;
}

async function mapLimit<T, R>(
  values: readonly T[],
  concurrency: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= values.length) return;
      results[index] = await work(values[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
  return results;
}

/**
 * Build a deterministic, side-effect-free Runtime Bucket retention plan.
 * When more than `maxDeleteJobs` unique jobs are eligible, selects the oldest
 * `maxDeleteJobs` jobs deterministically so backlogs drain safely across runs.
 * Consumers must inspect `mode` and perform deletion themselves.
 */
export function planRuntimeBucketCleanup(
  summaries: readonly RuntimeJobStatusSummary[],
  options: RuntimeBucketCleanupOptions,
  orphanPayloads: readonly RuntimeOrphanPayloadSummary[] = [],
): RuntimeBucketCleanupPlan {
  const now = validDate(options.now, "now");
  if (options.apply !== undefined && typeof options.apply !== "boolean") {
    throw new Error("apply must be a boolean");
  }
  const limit = maximumJobs(options.maxDeleteJobs);
  const protectedPayloads = new Set((options.protectedPayloadObjects ?? []).map((objectName) => {
    payloadJobId(objectName, "Runtime protected payload object");
    return objectName;
  }));
  const seen = new Set<string>();
  const eligibleJobsList: Array<{ job: RuntimeBucketCleanupJob; timestamp: number }> = [];

  for (const summary of summaries) {
    if (!summary || typeof summary !== "object") {
      throw new Error("Runtime job status summary must be an object");
    }
    const jobId = statusJobId(summary.objectName);
    if (seen.has(jobId)) throw new Error(`Duplicate Runtime job status: ${jobId}`);
    seen.add(jobId);
    const state = jobState(summary.state, summary.objectName);
    const updatedAt = updatedTimestamp(summary.updatedAt, summary.objectName);
    const objects = jobObjectNames(jobId);
    if (summary.stagedProcessObject !== undefined) {
      let stagedJobId: string;
      try {
        stagedJobId = parseProcessGenerationObjectName(summary.stagedProcessObject).jobId;
      } catch {
        throw new Error(`Unsafe Runtime staged Process object: ${String(summary.stagedProcessObject)}`);
      }
      if (stagedJobId !== jobId) {
        throw new Error(`Unsafe Runtime staged Process object: ${String(summary.stagedProcessObject)}`);
      }
    }
    if (summary.pendingMarkerObject !== undefined && summary.pendingMarkerObject !== pendingJobObjectName(jobId)) {
      throw new Error(`Unsafe Runtime pending marker object: ${String(summary.pendingMarkerObject)}`);
    }
    const retentionDays = state === "done" ? 14 : 30;
    if (now - updatedAt <= retentionDays * DAY_MS) continue;
    eligibleJobsList.push({
      timestamp: updatedAt,
      job: {
        jobId,
        state,
        updatedAt: summary.updatedAt,
        retentionDays,
        requiresAlert: state !== "done",
        objects: [
          ...[objects.raw, summary.stagedProcessObject]
            .filter((objectName): objectName is string => (
              typeof objectName === "string" && !protectedPayloads.has(objectName)
            )),
          ...(summary.pendingMarkerObject ? [summary.pendingMarkerObject] : []),
          objects.status,
        ],
      },
    });
  }

  const eligibleOrphans: Array<{ jobId: string; objectName: string; timestamp: number }> = [];
  const seenOrphans = new Set<string>();
  for (const orphan of orphanPayloads) {
    if (!orphan || typeof orphan !== "object") throw new Error("Runtime orphan payload summary must be an object");
    const jobId = payloadJobId(orphan.objectName, "Runtime orphan payload object");
    const uploadedAt = updatedTimestamp(orphan.uploadedAt, orphan.objectName);
    if (seenOrphans.has(orphan.objectName)) throw new Error("Duplicate Runtime orphan payload object");
    seenOrphans.add(orphan.objectName);
    if (now - uploadedAt <= 30 * DAY_MS) continue;
    if (protectedPayloads.has(orphan.objectName)) continue;
    eligibleOrphans.push({ jobId, objectName: orphan.objectName, timestamp: uploadedAt });
  }

  const earliestByJobId = new Map<string, number>();
  const recordJobTimestamp = (jobId: string, timestamp: number): void => {
    const previous = earliestByJobId.get(jobId);
    if (previous === undefined || timestamp < previous) {
      earliestByJobId.set(jobId, timestamp);
    }
  };
  for (const entry of eligibleJobsList) recordJobTimestamp(entry.job.jobId, entry.timestamp);
  for (const orphan of eligibleOrphans) recordJobTimestamp(orphan.jobId, orphan.timestamp);

  const orderedJobIds = [...earliestByJobId.entries()]
    .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))
    .map(([jobId]) => jobId);
  const selectedJobIds = new Set(orderedJobIds.slice(0, limit));

  const jobs = eligibleJobsList
    .filter((entry) => selectedJobIds.has(entry.job.jobId))
    .map((entry) => entry.job)
    .sort((left, right) => left.jobId.localeCompare(right.jobId));
  const orphanObjects = eligibleOrphans
    .filter((orphan) => selectedJobIds.has(orphan.jobId))
    .map((orphan) => orphan.objectName)
    .sort((left, right) => left.localeCompare(right));

  const eligibleJobs = orderedJobIds.length;
  const remainingJobs = Math.max(0, eligibleJobs - selectedJobIds.size);
  return {
    mode: options.apply === true ? "apply" : "dry-run",
    jobs,
    objects: [...jobs.flatMap((job) => job.objects), ...orphanObjects],
    orphanObjects,
    eligibleJobs,
    remainingJobs,
    truncated: remainingJobs > 0,
  };
}

function parsedUploadedAt(object: RuntimeObjectInfo): number | undefined {
  if (!object.uploadedAt) return undefined;
  const value = Date.parse(object.uploadedAt);
  return Number.isFinite(value) ? value : undefined;
}

export async function runRuntimeBucketCleanup(options: {
  store: RuntimeObjectStore;
  now?: Date;
  apply?: boolean;
  maxDeleteJobs?: number;
  readConcurrency?: number;
}): Promise<RuntimeBucketCleanupRunResult> {
  const now = options.now ?? new Date();
  const nowMs = validDate(now, "now");
  const apply = options.apply ?? false;
  const limit = maximumJobs(options.maxDeleteJobs);
  const concurrency = positiveConcurrency(options.readConcurrency);

  const runtimeObjects = await options.store.list(RUNTIME_PREFIX);
  const jobObjects = runtimeObjects.filter((object) => object.objectName.startsWith("times/jobs/"));
  const pendingObjectNames = new Set(
    runtimeObjects
      .filter((object) => PENDING_OBJECT.test(object.objectName))
      .map((object) => object.objectName),
  );
  const pendingJobIds = new Set<string>();
  for (const objectName of pendingObjectNames) {
    const match = PENDING_OBJECT.exec(objectName);
    if (match?.[1]) pendingJobIds.add(safeJobId(match[1]));
  }

  const statusObjects = jobObjects.filter((object) => STATUS_OBJECT.test(object.objectName));
  const allStatusJobIds = new Set(statusObjects.map((object) => statusJobId(object.objectName)));

  const committedProcess = await committedRuntimeProcessGeneration(options.store);
  const committedProcessObjects = committedProcess
    ? runtimeProcessGenerationObjects(committedProcess.generation)
    : [];
  const protectedPayloads = new Set<string>(committedProcessObjects);
  const referencedPayloads = new Set<string>(committedProcessObjects);

  const mustReadStatus: RuntimeObjectInfo[] = [];
  const candidateStatus: Array<{ object: RuntimeObjectInfo; uploadedAtMs: number }> = [];
  let skippedRecentStatusObjects = 0;

  for (const object of statusObjects) {
    const jobId = statusJobId(object.objectName);
    const uploadedAtMs = parsedUploadedAt(object);
    if (pendingJobIds.has(jobId) || uploadedAtMs === undefined || nowMs - uploadedAtMs < RECENT_ACTIVE_WINDOW_MS) {
      mustReadStatus.push(object);
      continue;
    }
    if (nowMs - uploadedAtMs > 14 * DAY_MS - EXPIRY_CLOCK_SKEW_MARGIN_MS) {
      candidateStatus.push({ object, uploadedAtMs });
      continue;
    }
    skippedRecentStatusObjects += 1;
  }

  candidateStatus.sort((left, right) => (
    left.uploadedAtMs - right.uploadedAtMs || left.object.objectName.localeCompare(right.object.objectName)
  ));

  const readStatusJobIds = new Set<string>();
  const summaries: RuntimeJobStatusSummary[] = [];
  let eligibleStatusCount = 0;

  const inspectStatusObject = async (object: RuntimeObjectInfo) => {
    const body = await options.store.readText(object.objectName);
    if (body === null) throw new Error(`Runtime status disappeared during cleanup: ${object.objectName}`);
    const status = parseRuntimeJobStatus(JSON.parse(body) as unknown);
    if (status.raw.objectName.replace(/\/raw\.tar$/u, "/status.json") !== object.objectName) {
      throw new Error(`Runtime status path does not match its job id: ${object.objectName}`);
    }
    return { object, status };
  };

  const recordStatus = (
    object: RuntimeObjectInfo,
    status: ReturnType<typeof parseRuntimeJobStatus>,
  ): void => {
    readStatusJobIds.add(status.jobId);
    referencedPayloads.add(status.raw.objectName);
    const updatedMs = Date.parse(status.updatedAt);
    const retentionDays = status.state === "done" ? 14 : 30;
    const isExpired = Number.isFinite(updatedMs) && nowMs - updatedMs > retentionDays * DAY_MS;
    if (isExpired) eligibleStatusCount += 1;
    if (status.stagedProcess) {
      for (const objectName of runtimeProcessGenerationObjects(status.stagedProcess)) {
        referencedPayloads.add(objectName);
        if (!isExpired) protectedPayloads.add(objectName);
      }
    }
    summaries.push({
      objectName: object.objectName,
      state: status.state,
      updatedAt: status.updatedAt,
      ...(status.stagedProcess ? { stagedProcessObject: status.stagedProcess.objectName } : {}),
      ...(pendingObjectNames.has(pendingJobObjectName(status.jobId))
        ? { pendingMarkerObject: pendingJobObjectName(status.jobId) }
        : {}),
    });
  };

  for (const row of await mapLimit(mustReadStatus, concurrency, inspectStatusObject)) {
    recordStatus(row.object, row.status);
  }

  let scannedCandidates = 0;
  for (let offset = 0; offset < candidateStatus.length && eligibleStatusCount < limit; offset += STATUS_SCAN_CHUNK_SIZE) {
    const chunk = candidateStatus.slice(offset, offset + STATUS_SCAN_CHUNK_SIZE).map((entry) => entry.object);
    const rows = await mapLimit(chunk, concurrency, inspectStatusObject);
    scannedCandidates += rows.length;
    for (const row of rows) {
      recordStatus(row.object, row.status);
    }
  }
  const unscannedStatusCandidates = candidateStatus.length - scannedCandidates;

  const orphanPayloads = jobObjects
    .filter((object) => PAYLOAD_OBJECT.test(object.objectName))
    .filter((object) => {
      if (referencedPayloads.has(object.objectName)) return false;
      const jobId = payloadJobId(object.objectName, "Runtime orphan payload object");
      // Raw archives with an existing status.json belong to that job, not orphan cleanup.
      if (object.objectName.endsWith("/raw.tar") && allStatusJobIds.has(jobId)) return false;
      // Never classify payloads under a job whose status.json was not inspected in this batch.
      if (allStatusJobIds.has(jobId) && !readStatusJobIds.has(jobId)) return false;
      return true;
    })
    .map((object) => {
      if (!object.uploadedAt) throw new Error(`Runtime orphan payload has no uploadedAt: ${object.objectName}`);
      return { objectName: object.objectName, uploadedAt: object.uploadedAt };
    });

  const plan = planRuntimeBucketCleanup(summaries, {
    now,
    apply,
    maxDeleteJobs: limit,
    ...(protectedPayloads.size ? { protectedPayloadObjects: [...protectedPayloads] } : {}),
  }, orphanPayloads);

  if (plan.mode === "apply") {
    const payloads = [...plan.jobs.flatMap((job) => job.objects.slice(0, -1)), ...plan.orphanObjects];
    const markers = plan.jobs.map((job) => job.objects.at(-1)!);
    // HF Bucket batch deletion is not transactional. Remove payloads first and
    // only hide their status markers after the payload phase has succeeded.
    await options.store.delete(payloads);
    await options.store.delete(markers);
  }

  return {
    ...plan,
    scannedStatusObjects: mustReadStatus.length + scannedCandidates,
    skippedRecentStatusObjects,
    unscannedStatusCandidates,
  };
}
