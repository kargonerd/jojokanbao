// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSignedRendererOta } from '../../../../tools/release/desktop-ota.mjs';
import { DesktopRendererOtaManager } from '../../electron/renderer-ota.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeKeypair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

async function createBuiltinDist(root: string, marker = 'builtin') {
  const distDir = path.join(root, 'builtin-dist');
  await mkdir(distDir, { recursive: true });
  const indexPath = path.join(distDir, 'index.html');
  await writeFile(indexPath, `<!doctype html><html><body>${marker}</body></html>`);
  return indexPath;
}

async function buildBundleArtifact(root: string, options: {
  version: string;
  revision: number;
  minShellVersion: string;
  marker: string;
  privateKey: string;
  publicKey: string;
  baseUrl?: string;
  rolloutPercentage?: number;
}) {
  const srcDir = path.join(root, `src-${options.version}-${options.revision}`);
  await mkdir(path.join(srcDir, 'assets'), { recursive: true });
  await writeFile(path.join(srcDir, 'index.html'), `<!doctype html><html><body>${options.marker}</body></html>`);
  await writeFile(path.join(srcDir, 'assets', 'app.js'), `window.__OTA_MARKER__ = "${options.marker}";`);

  const bundlePath = path.join(root, `bundle-${options.version}-${options.revision}.tar.gz`);
  const manifestPath = path.join(root, `manifest-${options.version}-${options.revision}.json`);
  const baseUrl = options.baseUrl ?? 'http://127.0.0.1:4199';

  await buildSignedRendererOta({
    inputDir: srcDir,
    outputBundlePath: bundlePath,
    outputManifestPath: manifestPath,
    version: options.version,
    revision: options.revision,
    minShellVersion: options.minShellVersion,
    bundleUrl: `${baseUrl}/releases/desktop/stable/renderer-ota/bundles/test-${options.version}-r${options.revision}.tar.gz`,
    publishedAt: '2026-12-02T02:00:00Z',
    releaseNotes: `Update ${options.marker}`,
    rolloutPercentage: options.rolloutPercentage ?? 100,
    privateKeyPem: options.privateKey,
    publicKeyPem: options.publicKey,
  });

  return {
    bundlePath,
    manifestPath,
    manifestText: await readFile(manifestPath, 'utf8'),
    bundleBytes: await readFile(bundlePath),
  };
}

function createMockFetch(routes: Record<string, { status?: number; body: Buffer | string }>) {
  return async (input: string | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const hit = routes[url];
    if (!hit) return new Response('not found', { status: 404 });
    const bodyBuffer = typeof hit.body === 'string' ? Buffer.from(hit.body, 'utf8') : hit.body;
    return new Response(new Uint8Array(bodyBuffer), {
      status: hit.status ?? 200,
      headers: {
        'content-length': String(bodyBuffer.length),
      },
    });
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('DesktopRendererOtaManager', () => {
  it('stages a signed bundle, promotes on startup, and clears probation when marked healthy', async () => {
    const root = await makeTempDir('jojo-ota-mgr-');
    const userDataDir = path.join(root, 'userData');
    const builtinIndexPath = await createBuiltinDist(root, 'builtin-0.0.14');
    const { publicKey, privateKey } = makeKeypair();
    const baseUrl = 'http://127.0.0.1:4199';
    const artifact = await buildBundleArtifact(root, {
      version: '0.0.14',
      revision: 3,
      minShellVersion: '0.0.14',
      marker: 'ota-r3',
      privateKey,
      publicKey,
      baseUrl,
    });

    const manifestUrl = `${baseUrl}/releases/desktop/stable/renderer-ota/latest.json`;
    const bundleUrl = `${baseUrl}/releases/desktop/stable/renderer-ota/bundles/test-0.0.14-r3.tar.gz`;
    const fetchImpl = createMockFetch({
      [manifestUrl]: { body: artifact.manifestText },
      [bundleUrl]: { body: artifact.bundleBytes },
    });

    const firstBoot = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: fetchImpl,
    });

    expect(await firstBoot.resolveStartupEntry()).toMatchObject({
      indexPath: builtinIndexPath,
      usingOta: false,
    });
    expect(await firstBoot.checkAndStage()).toMatchObject({
      status: 'staged',
      version: '0.0.14+3',
    });
    expect(await firstBoot.checkAndStage()).toMatchObject({
      status: 'staged',
      version: '0.0.14+3',
    });

    const secondBoot = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: fetchImpl,
    });
    const resolved = await secondBoot.resolveStartupEntry();
    expect(resolved.usingOta).toBe(true);
    expect(resolved.probationActive).toBe(true);
    expect(await readFile(resolved.indexPath, 'utf8')).toContain('ota-r3');

    await secondBoot.markHealthy();
    const thirdBoot = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: fetchImpl,
    });
    const stable = await thirdBoot.resolveStartupEntry();
    expect(stable.usingOta).toBe(true);
    expect(stable.probationActive).toBe(false);
  });

  it('automatically rolls back after repeated unhealthy boots and blacklists the broken bundle', async () => {
    const root = await makeTempDir('jojo-ota-rollback-');
    const userDataDir = path.join(root, 'userData');
    const builtinIndexPath = await createBuiltinDist(root, 'builtin-0.0.14');
    const { publicKey, privateKey } = makeKeypair();
    const baseUrl = 'http://127.0.0.1:4201';
    const artifact = await buildBundleArtifact(root, {
      version: '0.0.14',
      revision: 9,
      minShellVersion: '0.0.14',
      marker: 'broken-r9',
      privateKey,
      publicKey,
      baseUrl,
    });
    const fetchImpl = createMockFetch({
      [`${baseUrl}/releases/desktop/stable/renderer-ota/latest.json`]: { body: artifact.manifestText },
      [`${baseUrl}/releases/desktop/stable/renderer-ota/bundles/test-0.0.14-r9.tar.gz`]: { body: artifact.bundleBytes },
    });

    const mkMgr = () => new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: fetchImpl,
    });

    const mgr1 = mkMgr();
    await mgr1.resolveStartupEntry();
    await mgr1.checkAndStage();

    // Attempt 1 & 2 fail to mark healthy
    expect((await mkMgr().resolveStartupEntry()).usingOta).toBe(true);
    expect((await mkMgr().resolveStartupEntry()).usingOta).toBe(true);

    // Attempt 3 rolls back automatically
    const rolledBack = await mkMgr().resolveStartupEntry();
    expect(rolledBack.usingOta).toBe(false);
    expect(rolledBack.indexPath).toBe(builtinIndexPath);
    expect(rolledBack.rolledBackFrom).toBe('0.0.14+9');

    // Rejected bundle is never re-downloaded
    expect((await mkMgr().checkAndStage()).status).toBe('up-to-date');
  });

  it('ignores OTA incompatible with older shell and prunes stale OTA after native upgrade', async () => {
    const root = await makeTempDir('jojo-ota-compat-');
    const userDataDir = path.join(root, 'userData');
    const builtin14 = await createBuiltinDist(root, 'builtin-0.0.14');
    const builtin15 = await createBuiltinDist(root, 'builtin-0.0.15');
    const { publicKey, privateKey } = makeKeypair();
    const baseUrl = 'http://127.0.0.1:4202';

    const incompatible = await buildBundleArtifact(root, {
      version: '0.0.15',
      revision: 1,
      minShellVersion: '0.0.15',
      marker: 'needs-0.0.15',
      privateKey,
      publicKey,
      baseUrl,
    });

    const oldShell = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath: builtin14,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: createMockFetch({
        [`${baseUrl}/releases/desktop/stable/renderer-ota/latest.json`]: { body: incompatible.manifestText },
      }),
    });
    expect(await oldShell.checkAndStage()).toEqual({
      status: 'incompatible-shell',
      version: '0.0.15+1',
      minShellVersion: '0.0.15',
    });

    const compat14 = await buildBundleArtifact(root, {
      version: '0.0.14',
      revision: 5,
      minShellVersion: '0.0.14',
      marker: 'ota-0.0.14-r5',
      privateKey,
      publicKey,
      baseUrl,
    });
    const stagingMgr = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath: builtin14,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: createMockFetch({
        [`${baseUrl}/releases/desktop/stable/renderer-ota/latest.json`]: { body: compat14.manifestText },
        [`${baseUrl}/releases/desktop/stable/renderer-ota/bundles/test-0.0.14-r5.tar.gz`]: { body: compat14.bundleBytes },
      }),
    });
    await stagingMgr.checkAndStage();
    const activated = await stagingMgr.activatePending();
    expect(existsSync(activated.indexPath)).toBe(true);

    // Native upgrade to 0.0.15 drops older 0.0.14+5 OTA and prunes its directory
    const upgradedNative = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath: builtin15,
      shellVersion: '0.0.15',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
    });
    const postUpgrade = await upgradedNative.resolveStartupEntry();
    expect(postUpgrade.usingOta).toBe(false);
    expect(postUpgrade.indexPath).toBe(builtin15);
    expect(existsSync(activated.indexPath)).toBe(false);
  });

  it('rejects tampered manifests and blocks untrusted origins in packaged mode', async () => {
    const root = await makeTempDir('jojo-ota-sec-');
    const userDataDir = path.join(root, 'userData');
    const builtinIndexPath = await createBuiltinDist(root, 'builtin');
    const { publicKey, privateKey } = makeKeypair();
    const otherKeys = makeKeypair();
    const baseUrl = 'http://127.0.0.1:4203';
    const artifact = await buildBundleArtifact(root, {
      version: '0.0.14',
      revision: 2,
      minShellVersion: '0.0.14',
      marker: 'wrong-key',
      privateKey: otherKeys.privateKey,
      publicKey: otherKeys.publicKey,
      baseUrl,
    });

    const mgr = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: false,
      configuredBaseUrl: baseUrl,
      publicKeyPem: publicKey,
      fetch: createMockFetch({
        [`${baseUrl}/releases/desktop/stable/renderer-ota/latest.json`]: { body: artifact.manifestText },
      }),
    });
    await expect(mgr.checkAndStage()).rejects.toThrow(/signature verification failed/i);

    const validForPackaged = await buildBundleArtifact(root, {
      version: '0.0.14',
      revision: 2,
      minShellVersion: '0.0.14',
      marker: 'valid',
      privateKey,
      publicKey,
      baseUrl: 'https://evil.example.com',
    });
    const packagedMgr = new DesktopRendererOtaManager({
      userDataDir,
      builtinIndexPath,
      shellVersion: '0.0.14',
      isPackaged: true,
      configuredBaseUrl: 'http://127.0.0.1:4203',
      publicKeyPem: publicKey,
      fetch: createMockFetch({
        'https://blacknews.jojokanbao.cn/releases/desktop/stable/renderer-ota/latest.json': { body: validForPackaged.manifestText },
      }),
    });
    await expect(packagedMgr.checkAndStage()).rejects.toThrow(/Untrusted OTA bundle origin/i);
  });
});
