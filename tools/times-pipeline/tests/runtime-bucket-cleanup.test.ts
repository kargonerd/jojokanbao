import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RUNTIME_CLEANUP_MAX_JOBS,
  planRuntimeBucketCleanup,
  runRuntimeBucketCleanup,
  type RuntimeJobStatusSummary,
} from "../src/runtime-bucket/cleanup.js";
import {
  PROCESS_MEMORY_OBJECT,
  type RuntimeJobStatus,
  type RuntimeObjectInfo,
  type RuntimeObjectStore,
} from "../src/runtime-bucket/types.js";

const NOW = new Date("2026-09-01T00:00:00.000Z");
const GENERATION_A = `times/jobs/staged-old/processed-${"a".repeat(64)}.tar.gz`;
const GENERATION_B = `times/jobs/orphan-old/processed-${"b".repeat(64)}.tar.gz`;

function summary(
  jobId: string,
  state: RuntimeJobStatusSummary["state"],
  updatedAt: string,
): RuntimeJobStatusSummary {
  return {
    objectName: `times/jobs/${jobId}/status.json`,
    state,
    updatedAt,
  };
}

const PROCESS_FILES = [
  { path: "runtime/memory.json", size: 16, sha256: "d".repeat(64) },
  { path: "runtime/process-result.json", size: 16, sha256: "e".repeat(64) },
];

function jobStatus(
  jobId: string,
  state: RuntimeJobStatus["state"],
  updatedAt: string,
  stagedProcess?: RuntimeJobStatus["stagedProcess"],
): RuntimeJobStatus {
  const runManifest = `raw/runs/2026/08/01/${jobId}.json`;
  return {
    formatVersion: "jojo-times-job/1",
    jobId,
    runId: `run-${jobId}`,
    runManifest,
    createdAt: updatedAt,
    updatedAt,
    state,
    attempts: state === "ready" ? 0 : 1,
    raw: {
      objectName: `times/jobs/${jobId}/raw.tar`,
      size: 16,
      sha256: "c".repeat(64),
      files: [{ path: runManifest, size: 16, sha256: "f".repeat(64) }],
    },
    ...(stagedProcess ? { stagedProcess } : {}),
    articles: { total: 0, pending: [], completed: 0, excluded: 0 },
    failures: [],
  };
}

class CleanupMemoryStore implements RuntimeObjectStore {
  readonly objects = new Map<string, { body: Uint8Array; uploadedAt?: string }>();
  readonly readCalls: string[] = [];
  readonly deleteBatches: string[][] = [];

  putText(objectName: string, text: string, uploadedAt?: string): void {
    this.objects.set(objectName, {
      body: Buffer.from(text, "utf8"),
      ...(uploadedAt ? { uploadedAt } : {}),
    });
  }

  async upload(): Promise<void> {
    throw new Error("not used in cleanup test");
  }

  async download(): Promise<boolean> {
    throw new Error("not used in cleanup test");
  }

  async readText(objectName: string): Promise<string | null> {
    this.readCalls.push(objectName);
    const entry = this.objects.get(objectName);
    return entry ? Buffer.from(entry.body).toString("utf8") : null;
  }

  async info(objectName: string): Promise<RuntimeObjectInfo | null> {
    const entry = this.objects.get(objectName);
    if (!entry) return null;
    return {
      objectName,
      size: entry.body.byteLength,
      ...(entry.uploadedAt ? { uploadedAt: entry.uploadedAt } : {}),
    };
  }

  async list(prefix: string): Promise<RuntimeObjectInfo[]> {
    return [...this.objects.entries()]
      .filter(([objectName]) => objectName.startsWith(prefix))
      .map(([objectName, entry]) => ({
        objectName,
        size: entry.body.byteLength,
        ...(entry.uploadedAt ? { uploadedAt: entry.uploadedAt } : {}),
      }))
      .sort((left, right) => left.objectName.localeCompare(right.objectName));
  }

  async delete(objectNames: readonly string[]): Promise<void> {
    if (!objectNames.length) return;
    this.deleteBatches.push([...objectNames]);
    for (const objectName of objectNames) {
      this.objects.delete(objectName);
    }
  }
}

describe("Runtime Bucket retention cleanup", () => {
  it("deletes done jobs only after 14 days and lists payload before status", () => {
    const plan = planRuntimeBucketCleanup([
      summary("done-old", "done", "2026-08-17T23:59:59.999Z"),
      summary("done-boundary", "done", "2026-08-18T00:00:00.000Z"),
      summary("done-recent", "done", "2026-08-31T00:00:00.000Z"),
    ], { now: NOW });

    expect(plan).toEqual({
      mode: "dry-run",
      jobs: [{
        jobId: "done-old",
        state: "done",
        updatedAt: "2026-08-17T23:59:59.999Z",
        retentionDays: 14,
        requiresAlert: false,
        objects: [
          "times/jobs/done-old/raw.tar",
          "times/jobs/done-old/status.json",
        ],
      }],
      objects: [
        "times/jobs/done-old/raw.tar",
        "times/jobs/done-old/status.json",
      ],
      orphanObjects: [],
      eligibleJobs: 1,
      remainingJobs: 0,
      truncated: false,
    });
  });

  it("deletes stale ready and partial jobs after 30 days and marks both for alerting", () => {
    const plan = planRuntimeBucketCleanup([
      summary("partial-old", "partial", "2026-07-31T23:59:59.999Z"),
      summary("ready-old", "ready", "2026-07-01T00:00:00.000Z"),
      summary("partial-boundary", "partial", "2026-08-02T00:00:00.000Z"),
    ], { now: NOW, apply: true });

    expect(plan.mode).toBe("apply");
    expect(plan.jobs).toEqual([
      expect.objectContaining({ jobId: "partial-old", state: "partial", retentionDays: 30, requiresAlert: true }),
      expect.objectContaining({ jobId: "ready-old", state: "ready", retentionDays: 30, requiresAlert: true }),
    ]);
    expect(plan.objects).toEqual([
      "times/jobs/partial-old/raw.tar",
      "times/jobs/partial-old/status.json",
      "times/jobs/ready-old/raw.tar",
      "times/jobs/ready-old/status.json",
    ]);
  });

  it("deletes a per-job pending marker before its stale status", () => {
    const plan = planRuntimeBucketCleanup([{
      ...summary("ready-pending", "ready", "2026-07-01T00:00:00.000Z"),
      pendingMarkerObject: "times/pending/ready-pending.json",
    }], { now: NOW, apply: true });

    expect(plan.objects).toEqual([
      "times/jobs/ready-pending/raw.tar",
      "times/pending/ready-pending.json",
      "times/jobs/ready-pending/status.json",
    ]);
  });

  it("deletes an uncommitted Process payload before its job marker", () => {
    const plan = planRuntimeBucketCleanup([{
      ...summary("staged-old", "ready", "2026-07-01T00:00:00.000Z"),
      stagedProcessObject: GENERATION_A,
    }], { now: NOW, apply: true });
    expect(plan.objects).toEqual([
      "times/jobs/staged-old/raw.tar",
      GENERATION_A,
      "times/jobs/staged-old/status.json",
    ]);
    expect(() => planRuntimeBucketCleanup([{
      ...summary("staged-old", "ready", "2026-07-01T00:00:00.000Z"),
      stagedProcessObject: `times/jobs/other/processed-${"a".repeat(64)}.tar.gz`,
    }], { now: NOW })).toThrow("Unsafe Runtime staged Process object");
  });

  it("cleans only orphan payloads older than 30 days", () => {
    const plan = planRuntimeBucketCleanup([], { now: NOW, apply: true }, [
      { objectName: "times/jobs/orphan-old/raw.tar", uploadedAt: "2026-07-01T00:00:00.000Z" },
      { objectName: GENERATION_B, uploadedAt: "2026-07-02T00:00:00.000Z" },
      { objectName: "times/jobs/orphan-new/raw.tar", uploadedAt: "2026-08-31T00:00:00.000Z" },
    ]);
    expect(plan.jobs).toEqual([]);
    expect(plan.orphanObjects).toEqual([
      GENERATION_B,
      "times/jobs/orphan-old/raw.tar",
    ]);
    expect(plan.objects).toEqual(plan.orphanObjects);
    expect(() => planRuntimeBucketCleanup([], { now: NOW }, [{
      objectName: "times/jobs/orphan/status.json",
      uploadedAt: "2026-07-01T00:00:00.000Z",
    }])).toThrow("Unsafe Runtime orphan payload object");
  });

  it("never deletes the committed generation, including from a stale staged job or orphan scan", () => {
    const plan = planRuntimeBucketCleanup([{
      ...summary("staged-old", "ready", "2026-07-01T00:00:00.000Z"),
      stagedProcessObject: GENERATION_A,
    }], {
      now: NOW,
      apply: true,
      protectedPayloadObjects: [GENERATION_A],
    }, [
      { objectName: GENERATION_A, uploadedAt: "2026-07-01T00:00:00.000Z" },
      { objectName: GENERATION_B, uploadedAt: "2026-07-01T00:00:00.000Z" },
    ]);

    expect(plan.objects).not.toContain(GENERATION_A);
    expect(plan.objects).toContain(GENERATION_B);
    expect(plan.jobs[0]?.objects).toEqual([
      "times/jobs/staged-old/raw.tar",
      "times/jobs/staged-old/status.json",
    ]);
  });

  it("defaults to dry-run and requires an explicit apply opt-in without changing the plan", () => {
    const rows = [summary("old", "done", "2026-08-01T00:00:00.000Z")];
    const dryRun = planRuntimeBucketCleanup(rows, { now: NOW });
    const apply = planRuntimeBucketCleanup(rows, { now: NOW, apply: true });

    expect(dryRun.mode).toBe("dry-run");
    expect(apply.mode).toBe("apply");
    expect(apply.jobs).toEqual(dryRun.jobs);
    expect(apply.objects).toEqual(dryRun.objects);
  });

  it("sorts jobs deterministically regardless of Bucket listing order", () => {
    const plan = planRuntimeBucketCleanup([
      summary("z-job", "done", "2026-08-01T00:00:00.000Z"),
      summary("a_job", "done", "2026-08-01T00:00:00.000Z"),
    ], { now: NOW });

    expect(plan.jobs.map((job) => job.jobId)).toEqual(["a_job", "z-job"]);
  });

  it.each([
    "jobs/id/status.json",
    "times/jobs/../status.json",
    "times/jobs/id/../../status.json",
    "times/jobs/id/nested/status.json",
    "times/jobs/id/raw.tar",
    "times/jobs/id/other.json",
    "times\\jobs\\id\\status.json",
    "times/jobs/id.with-dot/status.json",
    "times/jobs/id%2Fescape/status.json",
  ])("rejects an unsafe or non-status object path: %s", (objectName) => {
    expect(() => planRuntimeBucketCleanup([{
      objectName,
      state: "done",
      updatedAt: "2026-08-01T00:00:00.000Z",
    }], { now: NOW })).toThrow("Unsafe Runtime job status object");
  });

  it("rejects duplicate jobs, invalid status data and invalid options", () => {
    const old = summary("duplicate", "done", "2026-08-01T00:00:00.000Z");
    expect(() => planRuntimeBucketCleanup([old, old], { now: NOW })).toThrow("Duplicate Runtime job status");
    expect(() => planRuntimeBucketCleanup([{
      ...old,
      state: "running",
    } as unknown as RuntimeJobStatusSummary], { now: NOW })).toThrow("invalid state");
    expect(() => planRuntimeBucketCleanup([{
      ...old,
      updatedAt: "not-a-date",
    }], { now: NOW })).toThrow("invalid updatedAt");
    expect(() => planRuntimeBucketCleanup([], { now: new Date(Number.NaN) })).toThrow("now must be a valid Date");
    expect(() => planRuntimeBucketCleanup([], {
      now: NOW,
      apply: "yes" as unknown as boolean,
    })).toThrow("apply must be a boolean");
    expect(() => planRuntimeBucketCleanup([], { now: NOW, maxDeleteJobs: 0 })).toThrow("positive integer");
  });

  it("caps each run to the oldest maxDeleteJobs unique jobs and reports remaining backlog", () => {
    expect(DEFAULT_RUNTIME_CLEANUP_MAX_JOBS).toBe(1000);
    const bounded = planRuntimeBucketCleanup([
      summary("newer", "done", "2026-08-10T00:00:00.000Z"),
      summary("oldest", "done", "2026-08-01T00:00:00.000Z"),
      summary("middle", "done", "2026-08-05T00:00:00.000Z"),
    ], { now: NOW, maxDeleteJobs: 2 });

    expect(bounded.jobs.map((job) => job.jobId)).toEqual(["middle", "oldest"]);
    expect(bounded.eligibleJobs).toBe(3);
    expect(bounded.remainingJobs).toBe(1);
    expect(bounded.truncated).toBe(true);

    const withOrphans = planRuntimeBucketCleanup([
      summary("job-2", "done", "2026-08-05T00:00:00.000Z"),
    ], { now: NOW, maxDeleteJobs: 1 }, [
      { objectName: "times/jobs/job-1/raw.tar", uploadedAt: "2026-07-01T00:00:00.000Z" },
    ]);
    expect(withOrphans.jobs).toEqual([]);
    expect(withOrphans.orphanObjects).toEqual(["times/jobs/job-1/raw.tar"]);
    expect(withOrphans.eligibleJobs).toBe(2);
    expect(withOrphans.remainingJobs).toBe(1);
    expect(withOrphans.truncated).toBe(true);
  });
});

describe("runRuntimeBucketCleanup", () => {
  it("skips reading recent status objects, stops early on large backlogs, and deletes payloads before markers", async () => {
    const store = new CleanupMemoryStore();

    // 5 recent jobs (< 14 days old, > 2 hours old) must not be downloaded at all.
    for (let i = 0; i < 5; i += 1) {
      const id = `recent-${i}`;
      const ts = "2026-08-25T12:00:00.000Z";
      store.putText(`times/jobs/${id}/raw.tar`, "raw", ts);
      store.putText(`times/jobs/${id}/status.json`, JSON.stringify(jobStatus(id, "done", ts)), ts);
    }

    // 150 expired done jobs (more than STATUS_SCAN_CHUNK_SIZE=64) with maxDeleteJobs=2.
    for (let i = 0; i < 150; i += 1) {
      const id = `old-${String(i).padStart(3, "0")}`;
      const ts = new Date(Date.parse("2026-07-01T00:00:00.000Z") + i * 3_600_000).toISOString();
      store.putText(`times/jobs/${id}/raw.tar`, "raw", ts);
      store.putText(`times/jobs/${id}/status.json`, JSON.stringify(jobStatus(id, "done", ts)), ts);
      // Old processed archive for an expired job: only inspected jobs may clean it as an orphan.
      store.putText(`times/jobs/${id}/processed-${String(i).padStart(64, "0")}.tar.gz`, "proc", ts);
    }

    // Committed process memory pointing to old-000's processed archive must remain protected.
    const protectedArchive = `times/jobs/old-000/processed-${"0".repeat(64)}.tar.gz`;
    store.putText(PROCESS_MEMORY_OBJECT, JSON.stringify({
      formatVersion: "jojo-times-process-memory/1",
      updatedAt: "2026-08-31T23:55:00.000Z",
      jobId: "old-000",
      generation: {
        objectName: protectedArchive,
        size: 4,
        sha256: "0".repeat(64),
        createdAt: "2026-08-31T23:55:00.000Z",
        files: PROCESS_FILES,
      },
    }), "2026-08-31T23:55:00.000Z");

    const result = await runRuntimeBucketCleanup({
      store,
      now: NOW,
      apply: true,
      maxDeleteJobs: 2,
      readConcurrency: 4,
    });

    expect(result.skippedRecentStatusObjects).toBe(5);
    expect(result.scannedStatusObjects).toBe(64);
    expect(result.unscannedStatusCandidates).toBe(150 - 64);
    expect(store.readCalls.some((name) => name.includes("recent-"))).toBe(false);
    expect(result.jobs.map((job) => job.jobId)).toEqual(["old-000", "old-001"]);
    // old-000's processed archive is committed & protected; old-001's >30d processed archive is cleaned as orphan.
    expect(result.objects).not.toContain(protectedArchive);
    expect(result.orphanObjects).toEqual([`times/jobs/old-001/processed-${"1".padStart(64, "0")}.tar.gz`]);
    // Unscanned jobs' processed archives must NOT be treated as orphans.
    expect(store.objects.has(`times/jobs/old-149/processed-${"149".padStart(64, "0")}.tar.gz`)).toBe(true);
    // Payloads deleted in first call, status markers in second call.
    expect(store.deleteBatches).toEqual([
      [
        "times/jobs/old-000/raw.tar",
        "times/jobs/old-001/raw.tar",
        `times/jobs/old-001/processed-${"1".padStart(64, "0")}.tar.gz`,
      ],
      [
        "times/jobs/old-000/status.json",
        "times/jobs/old-001/status.json",
      ],
    ]);
    expect(store.objects.has(protectedArchive)).toBe(true);
    expect(store.objects.has("times/jobs/recent-0/raw.tar")).toBe(true);
  });

  it("always reads pending statuses to protect their stagedProcess baseline from orphan deletion", async () => {
    const store = new CleanupMemoryStore();
    const baseArchive = `times/jobs/ancient-base/processed-${"a".repeat(64)}.tar.gz`;
    const stagedArchive = `times/jobs/active-pending/processed-${"b".repeat(64)}.tar.gz`;
    store.putText(baseArchive, "base", "2026-07-01T00:00:00.000Z");
    store.putText(stagedArchive, "staged", "2026-08-25T00:00:00.000Z");
    store.putText("times/jobs/active-pending/raw.tar", "raw", "2026-08-25T00:00:00.000Z");
    store.putText("times/pending/active-pending.json", "{}", "2026-08-25T00:00:00.000Z");
    store.putText("times/jobs/active-pending/status.json", JSON.stringify(jobStatus(
      "active-pending",
      "ready",
      "2026-08-25T00:00:00.000Z",
      {
        objectName: stagedArchive,
        size: 6,
        sha256: "b".repeat(64),
        createdAt: "2026-08-25T00:00:00.000Z",
        files: PROCESS_FILES,
        base: {
          objectName: baseArchive,
          size: 4,
          sha256: "a".repeat(64),
          files: PROCESS_FILES,
        },
        stateFiles: [PROCESS_FILES[1]!],
        deltaDepth: 1,
      },
    )), "2026-08-25T00:00:00.000Z");

    const spy = vi.spyOn(store, "delete");
    const result = await runRuntimeBucketCleanup({ store, now: NOW, apply: true, maxDeleteJobs: 10 });
    expect(result.objects).toEqual([]);
    expect(store.objects.has(baseArchive)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, []);
    expect(spy).toHaveBeenNthCalledWith(2, []);
  });
});
