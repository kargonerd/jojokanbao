import { setTimeout as delay } from 'node:timers/promises';

const EDGEONE_API_PREFIXES = [
  'https://pages-api.cloud.tencent.com/',
  'https://pages-api.edgeone.ai/',
];

const RETRYABLE_HTTP_STATUSES = new Set([
  429,
  500,
  502,
  503,
  504,
  520,
  521,
  522,
  523,
  524,
]);

const TRANSIENT_NETWORK_PATTERN = /(?:fetch failed|econnreset|etimedout|econnrefused|eai_again|enotfound|socket hang up|epipe|aborted|timed out|und_err_)/i;

export function isEdgeOneApiUrl(url) {
  return typeof url === 'string' && EDGEONE_API_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function isRetryableHttpStatus(status) {
  return RETRYABLE_HTTP_STATUSES.has(status);
}

export function isRetryableFetchError(error) {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message} ${error.cause instanceof Error ? `${error.cause.name} ${error.cause.message} ${error.cause.code ?? ''}` : ''}`;
  return TRANSIENT_NETWORK_PATTERN.test(text);
}

function extractRequestUrl(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && typeof input.url === 'string') return input.url;
  return '';
}

function extractEdgeOneAction(init) {
  if (!init || typeof init.body !== 'string') return '';
  try {
    const parsed = JSON.parse(init.body);
    return typeof parsed?.Action === 'string' ? parsed.Action : '';
  } catch {
    return '';
  }
}

export function createRetryingFetch(baseFetch, options = {}) {
  const maxAttempts = Math.max(1, Number(options.maxAttempts ?? process.env.EDGEONE_FETCH_RETRY_MAX_ATTEMPTS ?? 6));
  const baseDelayMs = Math.max(0, Number(options.baseDelayMs ?? process.env.EDGEONE_FETCH_RETRY_BASE_DELAY_MS ?? 1500));
  const sleep = options.sleep ?? delay;
  const log = options.log ?? ((message) => process.stderr.write(`${message}\n`));

  return async function edgeOneRetryingFetch(input, init) {
    const url = extractRequestUrl(input);
    if (!isEdgeOneApiUrl(url)) {
      return baseFetch(input, init);
    }

    const action = extractEdgeOneAction(init) || url;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptInput = input instanceof Request ? input.clone() : input;
      try {
        const response = await baseFetch(attemptInput, init);
        if (!isRetryableHttpStatus(response.status) || attempt >= maxAttempts) {
          return response;
        }
        await response.body?.cancel?.().catch(() => {});
        const waitMs = baseDelayMs * attempt;
        log(`[edgeone-fetch-retry] ${action} -> HTTP ${response.status} (attempt ${attempt}/${maxAttempts}), retrying in ${waitMs}ms...`);
        if (waitMs > 0) await sleep(waitMs);
      } catch (error) {
        if (!isRetryableFetchError(error) || attempt >= maxAttempts) {
          throw error;
        }
        const waitMs = baseDelayMs * attempt;
        log(`[edgeone-fetch-retry] ${action} -> ${error instanceof Error ? error.message : String(error)} (attempt ${attempt}/${maxAttempts}), retrying in ${waitMs}ms...`);
        if (waitMs > 0) await sleep(waitMs);
      }
    }
    return baseFetch(input, init);
  };
}

export function installEdgeOneFetchRetry(target = globalThis, options = {}) {
  if (typeof target.fetch !== 'function' || target.__jojoEdgeOneFetchRetryInstalled) {
    return false;
  }
  target.fetch = createRetryingFetch(target.fetch.bind(target), options);
  target.__jojoEdgeOneFetchRetryInstalled = true;
  return true;
}

if (process.env.JOJO_EDGEONE_FETCH_RETRY === '1') {
  installEdgeOneFetchRetry(globalThis);
}
