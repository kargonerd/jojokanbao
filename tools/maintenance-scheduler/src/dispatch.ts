import type { ScheduledSlot, ScheduledTask, SchedulerEnv } from "./types";

interface ResultBase {
  taskId: string;
  owner: string;
  repo: string;
  workflow: string;
  ref: string;
  slotId: string;
  slotStartedAt: string;
  slotEndsAt: string;
}

export interface DispatchedResult extends ResultBase {
  outcome: "dispatched";
  httpStatus: number;
  attempt: number;
}

export interface SkippedResult extends ResultBase {
  outcome: "skipped";
  reason:
    | "active-workflows"
    | "attempts-exhausted"
    | "retry-delay"
    | "slot-already-dispatched";
  activeWorkflows?: string[];
  attempts?: number;
}

export type DispatchResult = DispatchedResult | SkippedResult;

type Fetcher = typeof fetch;

export class DispatchError extends Error {
  constructor(message: string, readonly permanent: boolean) { super(message); }
}

async function responseError(response: Response, message: string): Promise<DispatchError> {
  const body = (await response.text()).slice(0, 1000);
  const rateLimited = response.status === 429 || (response.status === 403 && (
    response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after") || /rate limit|secondary limit|abuse/iu.test(body)
  ));
  const permanent = response.status >= 400 && response.status < 500 && ![408, 409, 425].includes(response.status) && !rateLimited;
  return new DispatchError(`${message} with HTTP ${response.status}: ${body || response.statusText}`, permanent);
}

interface WorkflowRun {
  status?: string;
  conclusion?: string | null;
  created_at?: string;
  display_title?: string;
}

// A GitHub Actions incident can leave workflow_dispatch runs queued without ever
// creating a job. Such orphaned records cannot start or be cancelled, so treating
// them as active would suppress every later slot indefinitely. Queued runs older
// than this window are ignored; workflows keep their concurrency group, so even a
// wrongly ignored backlog run can never execute concurrently with a new one.
const STALE_QUEUED_RUN_MS = 2 * 60 * 60_000;

function isActiveRun(run: WorkflowRun, observedAtMs: number): boolean {
  if (run.status === "completed") return false;
  if (run.status !== "queued") return true;
  const createdAtMs = run.created_at ? Date.parse(run.created_at) : NaN;
  return !Number.isFinite(createdAtMs) || observedAtMs - createdAtMs < STALE_QUEUED_RUN_MS;
}

interface WorkflowRunsResponse {
  workflow_runs?: WorkflowRun[];
}

export interface DispatchOptions {
  fetcher?: Fetcher | undefined;
  observedAtMs: number;
  slot: ScheduledSlot;
  beforePost?: (() => Promise<void>) | undefined;
  afterPost?: ((status: number) => Promise<void>) | undefined;
  reconcileOnly?: boolean | undefined;
}

function requireValue(name: string, value: string | undefined): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new DispatchError(`${name} is not configured`, true);
  }
  return normalized;
}

function workflowEndpoint(owner: string, repo: string, workflow: string): string {
  return [
    "https://api.github.com/repos",
    encodeURIComponent(owner),
    encodeURIComponent(repo),
    "actions/workflows",
    encodeURIComponent(workflow),
  ].join("/");
}

async function getWorkflowRuns(
  endpoint: string,
  workflow: string,
  headers: HeadersInit,
  fetcher: Fetcher,
): Promise<WorkflowRun[]> {
  const response = await fetcher(`${endpoint}/runs?per_page=50`, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw await responseError(response, `GitHub workflow activity check failed for ${workflow}`);
  }

  const payload = (await response.json()) as WorkflowRunsResponse;
  if (!Array.isArray(payload.workflow_runs)) {
    throw new Error(`GitHub workflow activity check returned invalid runs for ${workflow}`);
  }
  return payload.workflow_runs;
}

function automaticRunsInSlot(
  runs: WorkflowRun[],
  task: ScheduledTask,
  slot: ScheduledSlot,
): Array<WorkflowRun & { createdAtMs: number }> {
  return runs.flatMap((run) => {
    if (run.display_title !== task.automaticRunTitle || !run.created_at) {
      return [];
    }
    const createdAtMs = Date.parse(run.created_at);
    if (
      !Number.isFinite(createdAtMs) ||
      createdAtMs < slot.scheduledAtMs ||
      createdAtMs >= slot.endsAtMs
    ) {
      return [];
    }
    return [{ ...run, createdAtMs }];
  }).sort((left, right) => right.createdAtMs - left.createdAtMs);
}

function baseResult(
  task: ScheduledTask,
  slot: ScheduledSlot,
  owner: string,
  repo: string,
  ref: string,
): ResultBase {
  return {
    taskId: task.id,
    owner,
    repo,
    workflow: task.workflow,
    ref,
    slotId: slot.id,
    slotStartedAt: slot.scheduledAt,
    slotEndsAt: slot.endsAt,
  };
}

export async function dispatchScheduledTask(
  task: ScheduledTask,
  env: SchedulerEnv,
  options: DispatchOptions,
): Promise<DispatchResult> {
  const fetcher = options.fetcher ?? fetch;
  const token = requireValue("GITHUB_TOKEN", env.GITHUB_TOKEN);
  const owner = requireValue("GITHUB_OWNER", env.GITHUB_OWNER);
  const repo = requireValue("GITHUB_REPO", env.GITHUB_REPO);
  const ref = requireValue("GITHUB_REF", env.GITHUB_REF);
  const endpoint = workflowEndpoint(owner, repo, task.workflow);
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "jojokanbao-maintenance-scheduler",
    "X-GitHub-Api-Version": "2026-03-10",
  };
  const base = baseResult(task, options.slot, owner, repo, ref);
  const runs = await getWorkflowRuns(endpoint, task.workflow, headers, fetcher);

  if (task.skipWhileWorkflowActive && runs.some((run) => isActiveRun(run, options.observedAtMs))) {
    return {
      ...base,
      outcome: "skipped",
      reason: "active-workflows",
      activeWorkflows: [task.workflow],
    };
  }

  const automaticRuns = automaticRunsInSlot(runs, task, options.slot);
  if (
    automaticRuns.some((run) => run.conclusion === "success") ||
    (task.maxAttempts === 1 && automaticRuns.length > 0)
  ) {
    return {
      ...base,
      outcome: "skipped",
      reason: "slot-already-dispatched",
      attempts: automaticRuns.length,
    };
  }

  if (automaticRuns.length >= task.maxAttempts) {
    return {
      ...base,
      outcome: "skipped",
      reason: "attempts-exhausted",
      attempts: automaticRuns.length,
    };
  }

  const latestRun = automaticRuns[0];
  if (latestRun && options.observedAtMs - latestRun.createdAtMs < task.retryDelayMinutes * 60_000) {
    return {
      ...base,
      outcome: "skipped",
      reason: "retry-delay",
      attempts: automaticRuns.length,
    };
  }

  const observedAt = new Date(options.observedAtMs).toISOString();
  // An ambiguous earlier delivery is reconciled by the run-list checks above.
  // Never blindly repeat an uncertain POST: GitHub has no idempotency-key API.
  if (options.reconcileOnly) throw new DispatchError("Dispatch outcome is still unconfirmed; refusing duplicate delivery", false);
  await options.beforePost?.();
  const response = await fetcher(`${endpoint}/dispatches`, {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ref,
      inputs: task.inputs({ observedAt, slot: options.slot, taskId: task.id }),
    }),
    // A timed-out POST may have been accepted. Reconcile runs on the next
    // minute tick instead of blindly retrying and creating duplicate jobs.
    signal: AbortSignal.timeout(10_000),
  });

  await options.afterPost?.(response.status);

  if (!response.ok) {
    throw await responseError(response, `GitHub workflow dispatch failed for ${task.id}`);
  }

  return {
    ...base,
    outcome: "dispatched",
    httpStatus: response.status,
    attempt: automaticRuns.length + 1,
  };
}
