import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSignedRendererOta, verifyOtaManifestSignature } from './desktop-ota.mjs';

test('builds and verifies an Ed25519-signed desktop renderer OTA bundle', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jojo-release-ota-'));
  try {
    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'assets'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<!doctype html><html></html>');
    await writeFile(path.join(distDir, 'assets', 'index.js'), 'console.log("ok");');

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const bundlePath = path.join(dir, 'out', 'bundle.tar.gz');
    const manifestPath = path.join(dir, 'out', 'latest.json');
    const result = await buildSignedRendererOta({
      inputDir: distDir,
      outputBundlePath: bundlePath,
      outputManifestPath: manifestPath,
      version: '0.0.14',
      revision: 7,
      minShellVersion: '0.0.14',
      bundleUrl: 'https://blacknews.jojokanbao.cn/releases/desktop/stable/renderer-ota/bundles/test.tar.gz',
      publishedAt: '2026-12-02T02:00:00Z',
      releaseNotes: '新增《文汇报》',
      rolloutPercentage: 50,
      privateKeyPem: privateKey,
      publicKeyPem: publicKey,
    });

    assert.ok(result.archiveSize > 0);
    const written = JSON.parse(await readFile(manifestPath, 'utf8'));
    const verified = verifyOtaManifestSignature(written, publicKey);
    assert.equal(verified.version, '0.0.14');
    assert.equal(verified.revision, 7);
    assert.equal(verified.minShellVersion, '0.0.14');
    assert.equal(verified.rolloutPercentage, 50);

    const tampered = { ...written, payload: written.payload.replace('0.0.14', '0.0.15') };
    assert.throws(() => verifyOtaManifestSignature(tampered, publicKey), /signature verification failed/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
