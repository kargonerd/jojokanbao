import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRetryingFetch, isEdgeOneApiUrl, isRetryableHttpStatus } from './edgeone-fetch-retry.mjs';

test('retries HTTP 522 and transient network errors on EdgeOne Pages API calls', async () => {
  const sleeps = [];
  const logs = [];
  let calls = 0;

  const retryingFetch = createRetryingFetch(
    async () => {
      calls += 1;
      if (calls === 1) return new Response('', { status: 522 });
      if (calls === 2) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ Code: 0 }), { status: 200 });
    },
    {
      maxAttempts: 5,
      baseDelayMs: 1000,
      sleep: async (ms) => { sleeps.push(ms); },
      log: (msg) => { logs.push(msg); },
    },
  );

  const response = await retryingFetch('https://pages-api.cloud.tencent.com/v1', {
    method: 'POST',
    body: JSON.stringify({ Action: 'DescribePagesProjects' }),
  });

  assert.equal(response.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.match(logs[0], /DescribePagesProjects -> HTTP 522/);
  assert.match(logs[1], /DescribePagesProjects -> fetch failed/);
});

test('passes non-EdgeOne URLs and non-retryable 4xx responses through immediately', async () => {
  let calls = 0;
  const retryingFetch = createRetryingFetch(
    async (url) => {
      calls += 1;
      if (url === 'https://registry.npmjs.org/edgeone') return new Response('', { status: 522 });
      return new Response('Unauthorized', { status: 401 });
    },
    {
      maxAttempts: 5,
      baseDelayMs: 1000,
      sleep: async () => { throw new Error('should not sleep'); },
      log: () => {},
    },
  );

  const npmResponse = await retryingFetch('https://registry.npmjs.org/edgeone');
  assert.equal(npmResponse.status, 522);

  const authResponse = await retryingFetch('https://pages-api.edgeone.ai/v1', {
    method: 'POST',
    body: JSON.stringify({ Action: 'DescribePagesProjects' }),
  });
  assert.equal(authResponse.status, 401);
  assert.equal(calls, 2);
});

test('returns the final 522 response once retry budget is exhausted', async () => {
  let calls = 0;
  const retryingFetch = createRetryingFetch(
    async () => {
      calls += 1;
      return new Response('', { status: 522 });
    },
    {
      maxAttempts: 3,
      baseDelayMs: 100,
      sleep: async () => {},
      log: () => {},
    },
  );

  const response = await retryingFetch('https://pages-api.cloud.tencent.com/v1', {
    method: 'POST',
    body: JSON.stringify({ Action: 'CreatePagesDeployment' }),
  });
  assert.equal(response.status, 522);
  assert.equal(calls, 3);
  assert.equal(isEdgeOneApiUrl('https://pages-api.cloud.tencent.com/v1'), true);
  assert.equal(isEdgeOneApiUrl('https://example.com/v1'), false);
  assert.equal(isRetryableHttpStatus(522), true);
  assert.equal(isRetryableHttpStatus(400), false);
});
