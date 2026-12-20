import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;
const IGNORED_REGION_CHECK_LINE = /^.*check and set region failed:.*$/gim;
const DEPLOYMENT_ID_PATTERN = /Deployment ID:\s*[a-z0-9]+/i;
const TRANSIENT_ERROR_PATTERN = /(?:status code\s*5\d{2}|API request failed\s*\(\s*5\d{2}\s*\)|HTTP\s*5\d{2}|status code\s*429|API request failed\s*\(\s*429\s*\)|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|AxiosError|timed out)/i;

export function stripAnsi(text) {
  return text.replace(ANSI_PATTERN, '');
}

export function isRetryableDeployFailure(output) {
  const clean = stripAnsi(output);
  const significant = clean.replace(IGNORED_REGION_CHECK_LINE, '');
  if (!DEPLOYMENT_ID_PATTERN.test(significant)) {
    return true;
  }
  return TRANSIENT_ERROR_PATTERN.test(significant);
}

export function parseArgs(argv) {
  const separator = argv.indexOf('--');
  if (separator === -1 || separator === argv.length - 1) {
    throw new Error('Usage: deploy-with-retry.mjs [--max-attempts N] [--base-delay-ms MS] [--log-file PATH] [--allow-deploy-success-warning] -- <command> [args...]');
  }
  let maxAttempts = 4;
  let baseDelayMs = 15_000;
  let logFile = '';
  let allowDeploySuccessWarning = false;

  for (let i = 0; i < separator; i += 1) {
    const flag = argv[i];
    if (flag === '--max-attempts') {
      maxAttempts = Number(argv[++i]);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
        throw new Error(`Invalid --max-attempts value: ${argv[i]}`);
      }
    } else if (flag === '--base-delay-ms') {
      baseDelayMs = Number(argv[++i]);
      if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
        throw new Error(`Invalid --base-delay-ms value: ${argv[i]}`);
      }
    } else if (flag === '--log-file') {
      logFile = argv[++i] ?? '';
      if (!logFile) throw new Error('Missing value for --log-file');
    } else if (flag === '--allow-deploy-success-warning') {
      allowDeploySuccessWarning = true;
    } else {
      throw new Error(`Unknown flag: ${flag}`);
    }
  }

  return {
    maxAttempts,
    baseDelayMs,
    logFile,
    allowDeploySuccessWarning,
    command: argv[separator + 1],
    args: argv.slice(separator + 2),
  };
}

export function buildChildEnv(baseEnv = process.env) {
  const preloadPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'edgeone-fetch-retry.mjs');
  const preloadFlag = `--import=${pathToFileURL(preloadPath).href}`;
  const existingNodeOptions = baseEnv.NODE_OPTIONS ?? '';
  const nextNodeOptions = existingNodeOptions.includes('edgeone-fetch-retry.mjs')
    ? existingNodeOptions
    : [existingNodeOptions, preloadFlag].filter(Boolean).join(' ');
  return {
    ...baseEnv,
    JOJO_EDGEONE_FETCH_RETRY: '1',
    NODE_OPTIONS: nextNodeOptions,
  };
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildChildEnv(process.env),
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      output += text;
      process.stderr.write(text);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code: code ?? (signal ? 1 : 0), output });
    });
  });
}

export async function deployWithRetry(options, deps = {}) {
  const execute = deps.execute ?? runCommand;
  const sleep = deps.sleep ?? delay;
  const writeLog = deps.writeLog ?? ((filePath, text) => writeFileSync(filePath, text, 'utf8'));
  const warn = deps.warn ?? ((message) => console.log(message));

  let lastResult = { code: 1, output: '' };
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    lastResult = await execute(options.command, options.args, attempt);
    if (options.logFile) {
      writeLog(options.logFile, lastResult.output);
    }
    if (lastResult.code === 0) {
      return 0;
    }
    if (options.allowDeploySuccessWarning && stripAnsi(lastResult.output).includes('Deploy Success')) {
      warn('::warning::EdgeOne completed the deployment but its follow-up status query failed; verifying the published revision instead.');
      return 0;
    }
    if (attempt >= options.maxAttempts || !isRetryableDeployFailure(lastResult.output)) {
      return lastResult.code;
    }
    const waitMs = options.baseDelayMs * attempt;
    warn(`::warning::EdgeOne Makers deployment failed on attempt ${attempt}/${options.maxAttempts}; retrying in ${Math.round(waitMs / 1000)}s...`);
    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }
  return lastResult.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseArgs(process.argv.slice(2));
  const exitCode = await deployWithRetry(options);
  process.exit(exitCode);
}
