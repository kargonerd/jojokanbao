import { createHash, randomUUID, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractTarGzSafe } from './ota-bundle.js';

export const DEFAULT_OTA_CDN_BASE = 'https://blacknews.jojokanbao.cn';
const MANIFEST_PATH = '/releases/desktop/stable/renderer-ota/latest.json';
const TRUSTED_OTA_ORIGINS = new Set([DEFAULT_OTA_CDN_BASE]);
const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const LENIENT_VERSION_PATTERN = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/;
const BUNDLE_ID_PATTERN = /^(\d+\.\d+\.\d+)\+(\d+)$/;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
const MAX_PROBATION_ATTEMPTS = 2;
const MAX_REJECTED_HISTORY = 20;
const FETCH_TIMEOUT_MS = 20_000;
const EMBEDDED_PUBLIC_KEY_URL = new URL('./ota-public-key.pem', import.meta.url);

let cachedEmbeddedPublicKey;

export function getEmbeddedOtaPublicKey() {
  if (cachedEmbeddedPublicKey === undefined) {
    try {
      const pem = readFileSync(EMBEDDED_PUBLIC_KEY_URL, 'utf8').trim();
      cachedEmbeddedPublicKey = pem || null;
    } catch {
      cachedEmbeddedPublicKey = null;
    }
  }
  return cachedEmbeddedPublicKey;
}

export function compareSemver(left, right) {
  const leftMatch = LENIENT_VERSION_PATTERN.exec(left ?? '');
  const rightMatch = LENIENT_VERSION_PATTERN.exec(right ?? '');
  if (!leftMatch || !rightMatch) {
    throw new Error(`Invalid SemVer comparison: ${left} vs ${right}`);
  }
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(leftMatch[index] ?? 0) - Number(rightMatch[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function compareBundleOrder(left, right) {
  const versionDiff = compareSemver(left?.version, right?.version);
  if (versionDiff !== 0) return versionDiff;
  return (left?.revision ?? 0) - (right?.revision ?? 0);
}

export function formatBundleId(version, revision) {
  if (!SEMVER_PATTERN.test(version ?? '') || !Number.isInteger(revision) || revision < 1) {
    throw new Error(`Invalid OTA bundle coordinates: ${version}+${revision}`);
  }
  return `${version}+${revision}`;
}

export function resolveOtaBaseUrl(configuredBase, isPackaged) {
  if (!configuredBase?.trim()) return DEFAULT_OTA_CDN_BASE;
  try {
    const candidate = new URL(configuredBase.trim());
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(candidate.hostname);
    if (!isPackaged && candidate.protocol === 'http:' && loopback) {
      return candidate.origin;
    }
    if (candidate.protocol === 'https:' && TRUSTED_OTA_ORIGINS.has(candidate.origin)) {
      return candidate.origin;
    }
  } catch {
    // Untrusted or invalid overrides fall back to the official CDN origin.
  }
  return DEFAULT_OTA_CDN_BASE;
}

export function resolveOtaManifestUrl(configuredBase, isPackaged) {
  return `${resolveOtaBaseUrl(configuredBase, isPackaged)}${MANIFEST_PATH}`;
}

export function isRolloutEligible(installId, version, revision, rolloutPercentage = 100) {
  if (rolloutPercentage >= 100) return true;
  if (!Number.isInteger(rolloutPercentage) || rolloutPercentage <= 0) return false;
  const digest = createHash('sha256').update(`${installId}:${version}:${revision}`).digest();
  return (digest.readUInt32BE(0) % 100) < rolloutPercentage;
}

export function verifySignedManifest(manifest, publicKeyPem) {
  if (!publicKeyPem) throw new Error('OTA verification key is not configured');
  if (
    !manifest
    || manifest.schemaVersion !== 1
    || typeof manifest.payload !== 'string'
    || typeof manifest.signature !== 'string'
  ) {
    throw new Error('Invalid OTA manifest envelope');
  }
  const ok = verify(
    null,
    Buffer.from(manifest.payload, 'utf8'),
    publicKeyPem,
    Buffer.from(manifest.signature, 'base64'),
  );
  if (!ok) throw new Error('OTA manifest signature verification failed');

  const payload = JSON.parse(manifest.payload);
  if (!SEMVER_PATTERN.test(payload?.version ?? '') || !SEMVER_PATTERN.test(payload?.minShellVersion ?? '')) {
    throw new Error('Invalid OTA payload version metadata');
  }
  if (!Number.isInteger(payload.revision) || payload.revision < 1) {
    throw new Error('Invalid OTA payload revision');
  }
  if (!/^[a-f0-9]{64}$/.test(payload.sha256 ?? '')) {
    throw new Error('Invalid OTA payload digest');
  }
  if (!Number.isInteger(payload.size) || payload.size <= 0 || payload.size > MAX_BUNDLE_BYTES) {
    throw new Error('Invalid OTA payload size');
  }
  const rolloutPercentage = payload.rolloutPercentage ?? 100;
  if (!Number.isInteger(rolloutPercentage) || rolloutPercentage < 1 || rolloutPercentage > 100) {
    throw new Error('Invalid OTA rollout percentage');
  }
  return { ...payload, rolloutPercentage };
}

function resolveTrustedBundleUrl(bundleUrl, manifestUrl, isPackaged) {
  const target = new URL(bundleUrl);
  const manifestOrigin = new URL(manifestUrl).origin;
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(target.hostname);
  if (!isPackaged && target.protocol === 'http:' && loopback && target.origin === manifestOrigin) {
    return target;
  }
  if (target.protocol !== 'https:' || !TRUSTED_OTA_ORIGINS.has(target.origin)) {
    throw new Error(`Untrusted OTA bundle origin: ${target.origin}`);
  }
  return target;
}

function rootDirFor(userDataDir) {
  return path.join(userDataDir, 'renderer-ota');
}

function statePathFor(userDataDir) {
  return path.join(rootDirFor(userDataDir), 'state.json');
}

function bundleDirFor(userDataDir, id) {
  if (!BUNDLE_ID_PATTERN.test(id ?? '')) throw new Error(`Invalid bundle ID: ${id}`);
  return path.join(rootDirFor(userDataDir), 'bundles', id);
}

function bundleIndexFor(userDataDir, id) {
  return path.join(bundleDirFor(userDataDir, id), 'index.html');
}

function normalizeState(raw) {
  return {
    installId: typeof raw?.installId === 'string' && raw.installId ? raw.installId : randomUUID(),
    active: raw?.active ?? null,
    pending: raw?.pending ?? null,
    previous: raw?.previous ?? null,
    probation: raw?.probation ?? null,
    rejectedIds: Array.isArray(raw?.rejectedIds)
      ? raw.rejectedIds.filter((id) => BUNDLE_ID_PATTERN.test(id)).slice(-MAX_REJECTED_HISTORY)
      : [],
  };
}

async function readState(userDataDir) {
  try {
    const raw = JSON.parse(await readFile(statePathFor(userDataDir), 'utf8'));
    return normalizeState(raw);
  } catch {
    return normalizeState({});
  }
}

async function writeState(userDataDir, state) {
  const filePath = statePathFor(userDataDir);
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(normalizeState(state), null, 2)}\n`);
  await rename(tempPath, filePath);
}

function isUsableBundle(userDataDir, meta, shellVersion, builtinRevision, rejectedIds) {
  if (!meta || !BUNDLE_ID_PATTERN.test(meta.id ?? '')) return false;
  if (rejectedIds.includes(meta.id)) return false;
  try {
    if (compareSemver(shellVersion, meta.minShellVersion) < 0) return false;
    if (compareBundleOrder(meta, { version: shellVersion, revision: builtinRevision }) <= 0) return false;
    return existsSync(bundleIndexFor(userDataDir, meta.id));
  } catch {
    return false;
  }
}

function appendRejectedId(rejectedIds, id) {
  if (!id || !BUNDLE_ID_PATTERN.test(id) || rejectedIds.includes(id)) return rejectedIds;
  return [...rejectedIds, id].slice(-MAX_REJECTED_HISTORY);
}

async function pruneUnusedBundles(userDataDir, state) {
  const bundlesDir = path.join(rootDirFor(userDataDir), 'bundles');
  const keep = new Set([state.active?.id, state.pending?.id, state.previous?.id].filter(Boolean));
  const entries = await readdir(bundlesDir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter((entry) => !keep.has(entry.name))
      .map((entry) => rm(path.join(bundlesDir, entry.name), { recursive: true, force: true }).catch(() => undefined)),
  );
}

async function readJsonWithLimit(response, maxBytes) {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('OTA manifest exceeds maximum size');
  }
  return JSON.parse(text);
}

async function downloadBundleWithProgress(response, expectedSize, onProgress) {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_BUNDLE_BYTES || (contentLength > 0 && contentLength !== expectedSize)) {
    throw new Error('Unexpected OTA bundle size');
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    onProgress?.(100);
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > expectedSize || received > MAX_BUNDLE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('OTA bundle download exceeded expected size');
    }
    chunks.push(Buffer.from(value));
    if (expectedSize > 0) {
      onProgress?.(Math.min(100, Math.round((received / expectedSize) * 100)));
    }
  }
  return Buffer.concat(chunks);
}

export class DesktopRendererOtaManager {
  constructor(options) {
    this.userDataDir = options.userDataDir;
    this.builtinIndexPath = options.builtinIndexPath;
    this.shellVersion = options.shellVersion;
    this.builtinRevision = options.builtinRevision ?? 0;
    this.isPackaged = options.isPackaged;
    this.configuredBaseUrl = options.configuredBaseUrl;
    this.publicKeyPem = options.publicKeyPem ?? getEmbeddedOtaPublicKey();
    this.fetchImpl = options.fetch ?? fetch;
    this.activeBundle = null;
    this.probationActive = false;
  }

  isConfigured() {
    return Boolean(this.publicKeyPem) && (this.isPackaged || Boolean(this.configuredBaseUrl?.trim()));
  }

  getCurrentRendererVersion() {
    return this.activeBundle?.id ?? this.shellVersion;
  }

  async resolveStartupEntry() {
    const state = await readState(this.userDataDir);
    const usable = (meta) => isUsableBundle(
      this.userDataDir,
      meta,
      this.shellVersion,
      this.builtinRevision,
      state.rejectedIds,
    );

    let rolledBackFrom;

    if (state.pending) {
      if (usable(state.pending)) {
        if (usable(state.active)) state.previous = state.active;
        state.active = state.pending;
        state.pending = null;
        state.probation = { id: state.active.id, attempts: 0 };
      } else {
        state.pending = null;
      }
    }

    if (state.active && !usable(state.active)) {
      state.active = usable(state.previous) ? state.previous : null;
      state.previous = null;
      state.probation = null;
    }

    if (state.active && state.probation?.id === state.active.id) {
      const nextAttempts = (state.probation.attempts ?? 0) + 1;
      if (nextAttempts > MAX_PROBATION_ATTEMPTS) {
        rolledBackFrom = state.active.id;
        state.rejectedIds = appendRejectedId(state.rejectedIds, state.active.id);
        state.active = usable(state.previous) ? state.previous : null;
        state.previous = null;
        state.probation = null;
      } else {
        state.probation = { id: state.active.id, attempts: nextAttempts };
      }
    }

    await writeState(this.userDataDir, state);
    await pruneUnusedBundles(this.userDataDir, state);

    this.activeBundle = state.active;
    this.probationActive = Boolean(state.probation && state.active && state.probation.id === state.active.id);
    const indexPath = state.active ? bundleIndexFor(this.userDataDir, state.active.id) : this.builtinIndexPath;
    return {
      indexPath,
      usingOta: Boolean(state.active),
      activeBundle: state.active,
      probationActive: this.probationActive,
      rolledBackFrom,
    };
  }

  async markHealthy() {
    const state = await readState(this.userDataDir);
    if (!state.probation) {
      this.probationActive = false;
      return { cleared: false, activeBundle: state.active };
    }
    state.probation = null;
    await writeState(this.userDataDir, state);
    this.probationActive = false;
    this.activeBundle = state.active;
    return { cleared: true, activeBundle: state.active };
  }

  async rollbackActiveProbation() {
    const state = await readState(this.userDataDir);
    if (!state.active || state.probation?.id !== state.active.id) {
      return { rolledBack: false, indexPath: this.builtinIndexPath };
    }
    const failedId = state.active.id;
    state.rejectedIds = appendRejectedId(state.rejectedIds, failedId);
    const usablePrev = isUsableBundle(
      this.userDataDir,
      state.previous,
      this.shellVersion,
      this.builtinRevision,
      state.rejectedIds,
    );
    state.active = usablePrev ? state.previous : null;
    state.previous = null;
    state.probation = null;
    await writeState(this.userDataDir, state);
    await pruneUnusedBundles(this.userDataDir, state);

    this.activeBundle = state.active;
    this.probationActive = false;
    return {
      rolledBack: true,
      failedId,
      indexPath: state.active ? bundleIndexFor(this.userDataDir, state.active.id) : this.builtinIndexPath,
      activeBundle: state.active,
    };
  }

  async activatePending() {
    const state = await readState(this.userDataDir);
    if (
      !state.pending
      || !isUsableBundle(
        this.userDataDir,
        state.pending,
        this.shellVersion,
        this.builtinRevision,
        state.rejectedIds,
      )
    ) {
      throw new Error('renderer-ota-not-staged');
    }
    if (isUsableBundle(this.userDataDir, state.active, this.shellVersion, this.builtinRevision, state.rejectedIds)) {
      state.previous = state.active;
    }
    state.active = state.pending;
    state.pending = null;
    state.probation = { id: state.active.id, attempts: 1 };
    await writeState(this.userDataDir, state);
    await pruneUnusedBundles(this.userDataDir, state);

    this.activeBundle = state.active;
    this.probationActive = true;
    return {
      indexPath: bundleIndexFor(this.userDataDir, state.active.id),
      bundle: state.active,
    };
  }

  async checkAndStage(callbacks = {}) {
    if (!this.isConfigured()) return { status: 'disabled' };

    const manifestUrl = resolveOtaManifestUrl(this.configuredBaseUrl, this.isPackaged);
    const manifestResponse = await this.fetchImpl(manifestUrl, {
      cache: 'no-store',
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!manifestResponse.ok) {
      throw new Error(`OTA manifest returned HTTP ${manifestResponse.status}`);
    }

    const envelope = await readJsonWithLimit(manifestResponse, MAX_MANIFEST_BYTES);
    const payload = verifySignedManifest(envelope, this.publicKeyPem);
    const targetId = formatBundleId(payload.version, payload.revision);

    if (compareSemver(this.shellVersion, payload.minShellVersion) < 0) {
      return { status: 'incompatible-shell', version: targetId, minShellVersion: payload.minShellVersion };
    }

    const state = await readState(this.userDataDir);
    if (state.rejectedIds.includes(targetId)) {
      return { status: 'up-to-date' };
    }

    const candidates = [
      { version: this.shellVersion, revision: this.builtinRevision },
      state.active,
      state.pending,
    ].filter(Boolean);
    const highest = candidates.reduce((best, current) => (
      compareBundleOrder(current, best) > 0 ? current : best
    ));
    if (compareBundleOrder(payload, highest) <= 0) {
      if (state.pending && isUsableBundle(this.userDataDir, state.pending, this.shellVersion, this.builtinRevision, state.rejectedIds)) {
        return {
          status: 'staged',
          version: state.pending.id,
          releaseNotes: state.pending.releaseNotes ?? '',
        };
      }
      return { status: 'up-to-date' };
    }

    if (!isRolloutEligible(state.installId, payload.version, payload.revision, payload.rolloutPercentage)) {
      return { status: 'up-to-date' };
    }

    const bundleUrl = resolveTrustedBundleUrl(payload.bundleUrl, manifestUrl, this.isPackaged);
    callbacks.onAvailable?.(targetId);

    const bundleResponse = await this.fetchImpl(bundleUrl.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 3),
    });
    if (!bundleResponse.ok) {
      throw new Error(`OTA bundle download returned HTTP ${bundleResponse.status}`);
    }

    const archiveBuffer = await downloadBundleWithProgress(
      bundleResponse,
      payload.size,
      callbacks.onProgress,
    );
    const digest = createHash('sha256').update(archiveBuffer).digest('hex');
    if (archiveBuffer.length !== payload.size || digest !== payload.sha256) {
      throw new Error('OTA bundle integrity verification failed');
    }

    const finalDir = bundleDirFor(this.userDataDir, targetId);
    const stagingDir = path.join(rootDirFor(this.userDataDir), 'staging', `${targetId}-${process.pid}-${Date.now()}`);
    try {
      await extractTarGzSafe(archiveBuffer, stagingDir, { maxCompressedBytes: MAX_BUNDLE_BYTES });
      if (!existsSync(path.join(stagingDir, 'index.html'))) {
        throw new Error('OTA bundle is missing index.html');
      }
      await rm(finalDir, { recursive: true, force: true });
      await mkdir(path.dirname(finalDir), { recursive: true });
      await rename(stagingDir, finalDir);
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }

    state.pending = {
      id: targetId,
      version: payload.version,
      revision: payload.revision,
      minShellVersion: payload.minShellVersion,
      releaseNotes: payload.releaseNotes ?? '',
      publishedAt: payload.publishedAt ?? '',
    };
    await writeState(this.userDataDir, state);

    return {
      status: 'staged',
      version: targetId,
      releaseNotes: state.pending.releaseNotes,
    };
  }
}
