import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { transformJoxBytes } from '@jojo/content';
import { buildSignedRendererOta } from '../../../tools/release/desktop-ota.mjs';

test.describe('Real Electron client', () => {
  test('starts the sandboxed client and navigates core desktop features', async () => {
    for (const asset of [
      'dist/assets/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
      'dist/assets/pdfjs/wasm/qcms_bg.wasm',
      'dist/assets/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
    ]) {
      expect(existsSync(path.resolve(import.meta.dirname, '..', asset))).toBe(true);
    }

    const userDataDir = await mkdtemp(path.join(tmpdir(), 'jojo-desktop-e2e-'));
    let receivedGatewayRequest: { authorization?: string; body?: string } = {};
    let pdfRangeHits = 0;
    const pdfObjectKey = 'content/newspapers/rmrb/items/1976/10/1976-10-09/assets/issue.pdf.jox';
    const samplePdfPlain = Buffer.from('%PDF-1.7\n%JOJO-ELECTRON-E2E\n%%EOF\n', 'ascii');
    const samplePdfMasked = Buffer.from(transformJoxBytes(samplePdfPlain, pdfObjectKey, 0));
    const gatewayServer = createServer((request, response) => {
      if (request.url?.startsWith(`/${pdfObjectKey}`)) {
        pdfRangeHits += 1;
        const range = request.headers.range ?? 'bytes=0-33';
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        const begin = Number(match?.[1] ?? 0);
        const end = Math.min(Number(match?.[2] ?? samplePdfMasked.length - 1), samplePdfMasked.length - 1);
        const slice = samplePdfMasked.subarray(begin, end + 1);
        response.writeHead(206, {
          'content-type': 'application/octet-stream',
          'content-range': `bytes ${begin}-${end}/${samplePdfMasked.length}`,
          'content-length': String(slice.length),
        });
        response.end(slice);
        return;
      }
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        receivedGatewayRequest = {
          authorization: request.headers.authorization,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.write('event: text_delta\ndata: {"delta":"桌面流式响应"}\n\n');
        response.end('event: done\ndata: {}\n\n');
      });
    });
    await new Promise<void>((resolve, reject) => {
      gatewayServer.once('error', reject);
      gatewayServer.listen(0, '127.0.0.1', resolve);
    });
    const gatewayPort = (gatewayServer.address() as AddressInfo).port;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        args: ['electron/main.js', `--user-data-dir=${userDataDir}`],
        cwd: path.resolve(import.meta.dirname, '..'),
        env: {
          ...process.env,
          JOJO_DESKTOP_RENDERER_URL: '',
          JOJO_DESKTOP_READER_ORIGIN: `http://127.0.0.1:${gatewayPort}`,
          JOJO_DESKTOP_AGENT_ORIGIN: `http://127.0.0.1:${gatewayPort}`,
          JOJO_DESKTOP_ARCHIVE_CDN_ORIGIN: `http://127.0.0.1:${gatewayPort}`,
        },
      });
      const page = await application.firstWindow();

      await expect.poll(() => page.evaluate(() => window.jojoDesktop?.appName), { timeout: 20_000 }).toBe('jojo-desktop');
      await expect(page.getByRole('heading', { name: '今天读什么？' })).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => page.url()).toMatch(/^file:/);
      await expect(page).toHaveTitle('JOJO看报');
      const nativeWindowState = await application.evaluate(({ BrowserWindow, screen }) => {
        const [window] = BrowserWindow.getAllWindows();
        const normalBounds = window.getNormalBounds();
        const workArea = screen.getDisplayMatching(normalBounds).workArea;
        return {
          autoHideMenuBar: window.isMenuBarAutoHide(),
          menuBarVisible: window.isMenuBarVisible(),
          title: window.getTitle(),
          hasRestoreMargin: normalBounds.width < workArea.width || normalBounds.height < workArea.height,
        };
      });
      expect(nativeWindowState).toEqual({
        autoHideMenuBar: true,
        menuBarVisible: false,
        title: 'JOJO看报',
        hasRestoreMargin: true,
      });

      const agentResponse = await page.evaluate(async () => {
        const response = await fetch('jojo-agent://reader/ask', {
          method: 'POST',
          headers: {
            authorization: 'Bearer desktop-test-token',
            'content-type': 'application/json',
            'makers-conversation-id': 'desktop-e2e',
          },
          body: JSON.stringify({ message: '测试桌面网关' }),
        });
        return {
          status: response.status,
          contentType: response.headers.get('content-type'),
          body: await response.text(),
        };
      });
      expect(agentResponse.status).toBe(200);
      expect(agentResponse.contentType).toContain('text/event-stream');
      expect(agentResponse.body).toContain('桌面流式响应');
      expect(receivedGatewayRequest.authorization).toBe('Bearer desktop-test-token');
      expect(receivedGatewayRequest.body).toBe('{"message":"测试桌面网关"}');

      const pdfCacheResult = await page.evaluate(async ({ origin, key }) => {
        const resolved = window.jojoDesktop?.resolveArchivePdfUrl?.(`${origin}/${key}?v=e2e`, key) ?? '';
        const first = await fetch(resolved, { headers: { Range: 'bytes=0-15' } });
        const second = await fetch(resolved, { headers: { Range: 'bytes=0-15' } });
        return {
          resolved,
          firstStatus: first.status,
          firstHeader: await first.text(),
          secondStatus: second.status,
          secondHeader: await second.text(),
        };
      }, { origin: `http://127.0.0.1:${gatewayPort}`, key: pdfObjectKey });
      expect(pdfCacheResult.resolved).toMatch(/^jojo-archive-pdf:\/\/cdn\//);
      expect(pdfCacheResult.firstStatus).toBe(206);
      expect(pdfCacheResult.firstHeader.startsWith('%PDF-1.7')).toBe(true);
      expect(pdfCacheResult.secondStatus).toBe(206);
      expect(pdfCacheResult.secondHeader).toBe(pdfCacheResult.firstHeader);
      expect(pdfRangeHits).toBe(1);

      await page.evaluate(() => window.jojoDesktop?.setFeatureAvailability?.({ rag: true, times: true }));
      await expect.poll(() => application?.evaluate(({ Menu }) => {
        const navigationMenu = Menu.getApplicationMenu()?.items.find((item) => item.label === '前往');
        return navigationMenu?.submenu?.items.map((item) => item.label) ?? [];
      })).toEqual(expect.arrayContaining(['AI（Beta）', '时事（Beta）']));

      const navigation = page.getByRole('navigation', { name: '主导航' });
      await expect(navigation.getByText(/Press|书刊制作|JOJO Times|时事/i)).toHaveCount(0);
      await expect(navigation.getByRole('link', { name: '搜索' })).toBeVisible();
      await expect(navigation.getByRole('link', { name: '关于' })).toBeVisible();
      await expect(navigation.getByRole('link', { name: 'AI' })).toHaveCount(0);
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '资料库' }).click();
      await expect(page.getByPlaceholder('搜索报刊、书名或简介')).toBeVisible();
      await expect(page.getByRole('button', { name: '报纸' })).toBeVisible();
      await expect(page.getByRole('button', { name: '期刊' })).toBeVisible();
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '搜索' }).click();
      await expect(page.getByRole('textbox', { name: '全文检索关键词' })).toBeVisible();
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '关于' }).click();
      await expect(page.getByRole('heading', { name: '关于 JOJO 看报' })).toBeVisible();

      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
      await expect(page.getByRole('dialog', { name: '关闭窗口' })).toBeVisible();
      await page.getByRole('button', { name: '确认' }).click();
      await expect.poll(() => application?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
      await expect(page.getByRole('dialog', { name: '关闭窗口' })).toHaveCount(0);
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
      await expect.poll(() => application?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
      await expect(page.getByRole('dialog', { name: '关闭窗口' })).toHaveCount(0);
    } finally {
      await application?.close();
      await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
      await rm(userDataDir, { recursive: true, force: true });
    }
  });

  test('downloads, verifies, applies, and marks healthy a signed renderer JS OTA update', async () => {
    const desktopRoot = path.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(await readFile(path.join(desktopRoot, 'package.json'), 'utf8')) as { version: string };
    const workDir = await mkdtemp(path.join(tmpdir(), 'jojo-desktop-ota-e2e-'));
    const userDataDir = await mkdtemp(path.join(tmpdir(), 'jojo-desktop-ota-user-'));
    const stagedDist = path.join(workDir, 'dist');
    await cp(path.join(desktopRoot, 'dist'), stagedDist, { recursive: true });
    const indexPath = path.join(stagedDist, 'index.html');
    const originalHtml = await readFile(indexPath, 'utf8');
    await writeFile(indexPath, originalHtml.replace('<head>', '<head><meta name="jojo-ota-e2e" content="r99">'));

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const bundleName = `jojo-desktop-renderer-${pkg.version}-r99.tar.gz`;
    const bundlePath = path.join(workDir, bundleName);
    const manifestPath = path.join(workDir, 'latest.json');

    let serverPort = 0;
    const otaServer = createServer(async (request, response) => {
      if (request.url === '/releases/desktop/stable/renderer-ota/latest.json') {
        const body = await readFile(manifestPath);
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': String(body.length) });
        response.end(body);
        return;
      }
      if (request.url === `/releases/desktop/stable/renderer-ota/bundles/${bundleName}`) {
        const body = await readFile(bundlePath);
        response.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(body.length) });
        response.end(body);
        return;
      }
      response.writeHead(404);
      response.end('not found');
    });

    await new Promise<void>((resolve, reject) => {
      otaServer.once('error', reject);
      otaServer.listen(0, '127.0.0.1', resolve);
    });
    serverPort = (otaServer.address() as AddressInfo).port;

    await buildSignedRendererOta({
      inputDir: stagedDist,
      outputBundlePath: bundlePath,
      outputManifestPath: manifestPath,
      version: pkg.version,
      revision: 99,
      minShellVersion: pkg.version,
      bundleUrl: `http://127.0.0.1:${serverPort}/releases/desktop/stable/renderer-ota/bundles/${bundleName}`,
      publishedAt: '2026-12-02T02:00:00Z',
      releaseNotes: 'Desktop E2E OTA',
      rolloutPercentage: 100,
      privateKeyPem: privateKey,
      publicKeyPem: publicKey,
    });

    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        args: ['electron/main.js', `--user-data-dir=${userDataDir}`],
        cwd: desktopRoot,
        env: {
          ...process.env,
          JOJO_DESKTOP_RENDERER_URL: '',
          JOJO_DESKTOP_OTA_BASE_URL: `http://127.0.0.1:${serverPort}`,
          JOJO_DESKTOP_OTA_PUBLIC_KEY: publicKey,
        },
      });
      const page = await application.firstWindow();
      await expect.poll(() => page.evaluate(() => window.jojoDesktop?.appName), { timeout: 20_000 }).toBe('jojo-desktop');

      const checkResult = await page.evaluate(() => window.jojoDesktop?.updates?.check());
      expect(checkResult, JSON.stringify(checkResult)).toMatchObject({
        supported: true,
        kind: 'renderer',
        phase: 'downloaded',
        availableVersion: `${pkg.version}+99`,
      });

      await expect(page.getByText('新内容已就绪')).toBeVisible();
      await page.getByRole('button', { name: '立即刷新' }).click();

      await expect.poll(
        async () => {
          try {
            return await page.evaluate(
              () => document.querySelector('meta[name="jojo-ota-e2e"]')?.getAttribute('content') ?? null,
            );
          } catch {
            return null;
          }
        },
        { timeout: 15_000 },
      ).toBe('r99');

      const appInfo = await page.evaluate(() => window.jojoDesktop?.getAppInfo?.());
      expect(appInfo?.rendererVersion).toBe(`${pkg.version}+99`);

      await expect.poll(async () => {
        const state = JSON.parse(await readFile(path.join(userDataDir, 'renderer-ota', 'state.json'), 'utf8')) as {
          probation: unknown;
          active?: { id?: string };
        };
        return { activeId: state.active?.id, probation: state.probation };
      }).toEqual({
        activeId: `${pkg.version}+99`,
        probation: null,
      });
    } finally {
      await application?.close();
      await new Promise<void>((resolve) => otaServer.close(() => resolve()));
      await rm(workDir, { recursive: true, force: true });
      await rm(userDataDir, { recursive: true, force: true });
    }
  });
});
