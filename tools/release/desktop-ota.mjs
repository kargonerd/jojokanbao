import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packDirectoryToTarGz } from '../../frontend/desktop/electron/ota-bundle.js';

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

function parseFlags(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      index += 1;
    }
  }
  return flags;
}

/**
 * Serializes a canonical OTA payload string so signature verification never
 * depends on JSON formatting or property order.
 */
export function serializeOtaPayload(metadata) {
  if (!SEMVER_PATTERN.test(metadata.version ?? '')) {
    throw new Error(`Invalid SemVer version: ${metadata.version}`);
  }
  if (!SEMVER_PATTERN.test(metadata.minShellVersion ?? '')) {
    throw new Error(`Invalid SemVer minShellVersion: ${metadata.minShellVersion}`);
  }
  if (!Number.isInteger(metadata.revision) || metadata.revision < 1) {
    throw new Error(`Invalid revision: ${metadata.revision}`);
  }
  const rolloutPercentage = metadata.rolloutPercentage ?? 100;
  if (!Number.isInteger(rolloutPercentage) || rolloutPercentage < 1 || rolloutPercentage > 100) {
    throw new Error(`Invalid rolloutPercentage: ${rolloutPercentage}`);
  }
  const bundleUrl = new URL(metadata.bundleUrl);
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(bundleUrl.hostname);
  if (bundleUrl.protocol !== 'https:' && !(bundleUrl.protocol === 'http:' && loopback)) {
    throw new Error('OTA bundleUrl must use HTTPS');
  }
  if (!/^[a-f0-9]{64}$/.test(metadata.sha256 ?? '')) {
    throw new Error('Invalid sha256 digest');
  }
  if (!Number.isInteger(metadata.size) || metadata.size <= 0) {
    throw new Error(`Invalid bundle size: ${metadata.size}`);
  }

  return JSON.stringify({
    bundleUrl: bundleUrl.toString(),
    minShellVersion: metadata.minShellVersion,
    publishedAt: metadata.publishedAt,
    releaseNotes: String(metadata.releaseNotes ?? '').slice(0, 500),
    revision: metadata.revision,
    rolloutPercentage,
    sha256: metadata.sha256,
    size: metadata.size,
    version: metadata.version,
  });
}

/**
 * Signs an OTA payload string with an Ed25519 PKCS#8 private key PEM.
 */
export function signOtaManifest(metadata, privateKeyPem) {
  const payload = serializeOtaPayload(metadata);
  const signature = sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
  return {
    schemaVersion: 1,
    payload,
    signature,
  };
}

/**
 * Verifies a signed OTA manifest against an Ed25519 SPKI public key PEM.
 */
export function verifyOtaManifestSignature(manifest, publicKeyPem) {
  if (manifest?.schemaVersion !== 1 || typeof manifest.payload !== 'string' || typeof manifest.signature !== 'string') {
    throw new Error('Invalid OTA manifest envelope');
  }
  const ok = verify(
    null,
    Buffer.from(manifest.payload, 'utf8'),
    publicKeyPem,
    Buffer.from(manifest.signature, 'base64'),
  );
  if (!ok) throw new Error('OTA manifest signature verification failed');
  return JSON.parse(manifest.payload);
}

/**
 * Packs distDir into outputBundlePath and writes a signed manifest JSON file.
 */
export async function buildSignedRendererOta({
  inputDir,
  outputBundlePath,
  outputManifestPath,
  version,
  revision,
  minShellVersion,
  bundleUrl,
  publishedAt,
  releaseNotes = '',
  rolloutPercentage = 100,
  privateKeyPem,
  publicKeyPem,
}) {
  const indexStat = await stat(path.join(inputDir, 'index.html')).catch(() => null);
  if (!indexStat?.isFile()) {
    throw new Error(`Renderer build is missing index.html: ${inputDir}`);
  }

  const archive = await packDirectoryToTarGz(inputDir);
  await mkdir(path.dirname(outputBundlePath), { recursive: true });
  await writeFile(outputBundlePath, archive);

  const sha256 = createHash('sha256').update(archive).digest('hex');
  const manifest = signOtaManifest(
    {
      version,
      revision,
      minShellVersion,
      bundleUrl,
      sha256,
      size: archive.length,
      publishedAt,
      releaseNotes,
      rolloutPercentage,
    },
    privateKeyPem,
  );

  if (publicKeyPem) {
    verifyOtaManifestSignature(manifest, publicKeyPem);
  }

  await mkdir(path.dirname(outputManifestPath), { recursive: true });
  await writeFile(outputManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    archiveSize: archive.length,
    sha256,
    manifest,
  };
}

function generateEd25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

async function runCli(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  if (command === 'keygen') {
    const { publicKey, privateKey } = generateEd25519Keypair();
    if (flags['public-out']) {
      await mkdir(path.dirname(flags['public-out']), { recursive: true });
      await writeFile(flags['public-out'], publicKey);
    }
    if (flags['private-out']) {
      await mkdir(path.dirname(flags['private-out']), { recursive: true });
      await writeFile(flags['private-out'], privateKey, { mode: 0o600 });
    }
    if (!flags['public-out'] && !flags['private-out']) {
      process.stdout.write(JSON.stringify({ publicKey, privateKey }, null, 2));
    }
    return;
  }

  if (command === 'pack') {
    const keyEnv = flags['signing-key-env'] || 'DESKTOP_OTA_SIGNING_KEY';
    const privateKeyPem = process.env[keyEnv];
    if (!privateKeyPem) throw new Error(`Missing signing key env var: ${keyEnv}`);

    const publicKeyPem = flags['public-key'] ? await readFile(flags['public-key'], 'utf8') : undefined;
    const result = await buildSignedRendererOta({
      inputDir: flags.input,
      outputBundlePath: flags.output,
      outputManifestPath: flags.manifest,
      version: flags.version,
      revision: Number.parseInt(flags.revision, 10),
      minShellVersion: flags['min-shell-version'],
      bundleUrl: flags['bundle-url'],
      publishedAt: flags['published-at'] || new Date().toISOString(),
      releaseNotes: flags.notes || '',
      rolloutPercentage: flags.rollout ? Number.parseInt(flags.rollout, 10) : 100,
      privateKeyPem,
      publicKeyPem,
    });
    process.stdout.write(
      `Packed desktop renderer OTA ${flags.version}+${flags.revision} (${result.archiveSize} bytes, sha256=${result.sha256})\n`,
    );
    return;
  }

  if (command === 'verify') {
    const manifest = JSON.parse(await readFile(flags.manifest, 'utf8'));
    const publicKeyPem = await readFile(flags['public-key'], 'utf8');
    const payload = verifyOtaManifestSignature(manifest, publicKeyPem);
    if (flags['expected-version'] && payload.version !== flags['expected-version']) {
      throw new Error(`Expected OTA version ${flags['expected-version']}, received ${payload.version}`);
    }
    if (flags['expected-revision'] !== undefined) {
      const expectedRevision = Number.parseInt(flags['expected-revision'], 10);
      if (payload.revision !== expectedRevision) {
        throw new Error(`Expected OTA revision ${expectedRevision}, received ${payload.revision}`);
      }
    }
    if (flags.bundle) {
      const archive = await readFile(flags.bundle);
      const actualSha = createHash('sha256').update(archive).digest('hex');
      if (actualSha !== payload.sha256 || archive.length !== payload.size) {
        throw new Error('Bundle digest or size does not match signed manifest');
      }
    }
    process.stdout.write(`Verified desktop renderer OTA manifest ${payload.version}+${payload.revision}\n`);
    return;
  }

  throw new Error(`Unknown command: ${command ?? '(none)'}. Expected keygen, pack, or verify.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await runCli(process.argv.slice(2));
}
