import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChildEnv, deployWithRetry, isRetryableDeployFailure, parseArgs } from './deploy-with-retry.mjs';

test('retries transient EdgeOne 522 and pre-deployment failures until success', async () => {
  const attempts = [];
  const sleeps = [];
  const logs = [];
  const warnings = [];

  const exitCode = await deployWithRetry(
    {
      maxAttempts: 4,
      baseDelayMs: 15_000,
      logFile: '/tmp/deploy.log',
      allowDeploySuccessWarning: false,
      command: 'pnpm',
      args: ['dlx', 'edgeone', 'makers', 'deploy'],
    },
    {
      execute: async (_cmd, _args, attempt) => {
        attempts.push(attempt);
        if (attempt === 1) {
          return {
            code: 1,
            output: '[cli][✘] [callApi] CreatePagesDeployment failed: API request failed (522): \n',
          };
        }
        if (attempt === 2) {
          return {
            code: 1,
            output: '[cli][✘] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN.\n',
          };
        }
        return {
          code: 0,
          output: '[cli][✔] Created deployment with Deployment ID: dprn02qbc4o4\n',
        };
      },
      sleep: async (ms) => { sleeps.push(ms); },
      writeLog: (_file, content) => { logs.push(content); },
      warn: (msg) => { warnings.push(msg); },
    },
  );

  assert.equal(exitCode, 0);
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(sleeps, [15_000, 30_000]);
  assert.equal(warnings.length, 2);
  assert.match(logs.at(-1), /Deployment ID: dprn02qbc4o4/);
});

test('does not retry non-transient post-creation build failures even if region check returned 522', async () => {
  const output = [
    '[cli][✘] check and set region failed: AxiosError: Request failed with status code 522',
    '[cli][✔] Created deployment with Deployment ID: dpabc123',
    '[cli][✘] Deployment failed: Bundle syntax error in edge-functions/ask/index.ts',
  ].join('\n');

  assert.equal(isRetryableDeployFailure(output), false);

  let count = 0;
  const exitCode = await deployWithRetry(
    {
      maxAttempts: 4,
      baseDelayMs: 1_000,
      logFile: '',
      allowDeploySuccessWarning: false,
      command: 'pnpm',
      args: [],
    },
    {
      execute: async () => {
        count += 1;
        return { code: 1, output };
      },
      sleep: async () => {},
      warn: () => {},
    },
  );

  assert.equal(exitCode, 1);
  assert.equal(count, 1);
});

test('retries post-creation failures when status polling itself hits a 522', () => {
  const output = [
    '[cli][✔] Created deployment with Deployment ID: dpabc123',
    '[cli][✘] API request failed (522): gateway timeout while polling status',
  ].join('\n');
  assert.equal(isRetryableDeployFailure(output), true);
});

test('honors allowDeploySuccessWarning when EdgeOne reports Deploy Success', async () => {
  const warnings = [];
  let count = 0;
  const exitCode = await deployWithRetry(
    {
      maxAttempts: 4,
      baseDelayMs: 1_000,
      logFile: '',
      allowDeploySuccessWarning: true,
      command: 'pnpm',
      args: [],
    },
    {
      execute: async () => {
        count += 1;
        return { code: 1, output: '\u001b[32mDeploy Success\u001b[0m\nfollow-up status failed' };
      },
      sleep: async () => {},
      warn: (msg) => { warnings.push(msg); },
    },
  );

  assert.equal(exitCode, 0);
  assert.equal(count, 1);
  assert.match(warnings[0], /verifying the published revision instead/);
});

test('parses CLI options and command arguments', () => {
  const parsed = parseArgs([
    '--max-attempts', '3',
    '--base-delay-ms', '5000',
    '--log-file', '/tmp/eo.log',
    '--allow-deploy-success-warning',
    '--',
    'pnpm', 'dlx', 'edgeone@1.6.14', 'makers', 'deploy',
  ]);
  assert.deepEqual(parsed, {
    maxAttempts: 3,
    baseDelayMs: 5000,
    logFile: '/tmp/eo.log',
    allowDeploySuccessWarning: true,
    command: 'pnpm',
    args: ['dlx', 'edgeone@1.6.14', 'makers', 'deploy'],
  });
});

test('injects per-request fetch retry preload via NODE_OPTIONS without duplicating it', () => {
  const env = buildChildEnv({ NODE_OPTIONS: '--max-old-space-size=4096' });
  assert.equal(env.JOJO_EDGEONE_FETCH_RETRY, '1');
  assert.match(env.NODE_OPTIONS, /^--max-old-space-size=4096 --import=file:\/\/.*edgeone-fetch-retry\.mjs$/);
  const twice = buildChildEnv(env);
  assert.equal(twice.NODE_OPTIONS, env.NODE_OPTIONS);
});
