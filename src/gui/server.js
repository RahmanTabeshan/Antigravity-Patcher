#!/usr/bin/env node
/**
 * Antigravity Patcher GUI Server (Synchronized with CLI via src/core)
 * Usage: node src/gui/server.js [--port=4545] [--asar=<path>] [--no-open]
 */

const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  PROJECT_FONTS_DIR,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  scanLocalFonts,
  getFontFamiliesFromEntries,
  getFontWeightsByFamilyFromEntries,
  checkAntigravityRunning,
  findAsarPath,
  getPaths,
  loadConfig,
  saveConfig,
  buildFontFaceCSS,
  syncFontsToResources,
  getPatchStatus,
  installAsarPackage,
  applyPatch,
  restorePatch,
  checkToolUpdate,
} = require('../core');
const {
  findManagerBinary,
  resolveManagerPath,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
} = require('../core/region-patcher');
const {
  parseGuiArgs,
  sendJson,
  readJsonBody,
  openBrowserUrl,
  isValidLocalPostRequest,
  resolveResourcesDir,
  serveFileFromRoot,
} = require('./http-helpers');

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML_CACHE = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace('<title>Antigravity Patcher</title>', `<title>Antigravity Patcher v${APP_VERSION}</title>`)
  .replace('>v—</span>', `>v${APP_VERSION}</span>`);

const CLIENT_TIMEOUT_MS = 20 * 1000;
const SHUTDOWN_GRACE_MS = 5 * 1000;
const STARTUP_IDLE_MS = 60 * 1000;

function createAppServer({
  initialAsarPath = null,
  initialManagerPath = null,
  fontsDir = PROJECT_FONTS_DIR,
  checkUpdateFn = checkToolUpdate,
  installAsarFn = installAsarPackage,
  checkAntigravityRunningFn = checkAntigravityRunning,
  openFolderFn = null,
  autoShutdown = false,
  shutdownGraceMs = SHUTDOWN_GRACE_MS,
  clientTimeoutMs = CLIENT_TIMEOUT_MS,
  startupIdleMs = STARTUP_IDLE_MS,
  onShutdown = null,
} = {}) {
  let currentAsarPath = findAsarPath(initialAsarPath);
  let currentManagerPath = initialManagerPath
    ? resolveManagerPath(initialManagerPath)
    : (resolveManagerPath(currentAsarPath) || findManagerBinary());
  let isBusy = false;
  let server = null;
  let shutdownTriggered = false;
  let shutdownTimer = null;
  let sawClient = false;
  const startedAt = Date.now();
  let lastClientActivityAt = startedAt;
  const activeClients = new Map();

  function triggerShutdown() {
    if (shutdownTriggered || isBusy) return;
    shutdownTriggered = true;
    clearInterval(sweepTimer);
    if (shutdownTimer) {
      clearTimeout(shutdownTimer);
      shutdownTimer = null;
    }
    if (typeof onShutdown === 'function') {
      onShutdown();
      return;
    }
    if (server) {
      server.close(() => process.exit(0));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      setTimeout(() => process.exit(0), 1500).unref();
    } else {
      process.exit(0);
    }
  }

  function pruneStaleClients(now = Date.now()) {
    for (const [id, lastSeen] of activeClients.entries()) {
      if (now - lastSeen > clientTimeoutMs) {
        activeClients.delete(id);
      }
    }
  }

  function evaluateShutdown() {
    if (!autoShutdown || shutdownTriggered || isBusy) return;
    const now = Date.now();
    pruneStaleClients(now);
    if (activeClients.size > 0) return;
    if (sawClient) {
      if (now - lastClientActivityAt >= shutdownGraceMs) triggerShutdown();
    } else if (now - startedAt >= startupIdleMs) {
      triggerShutdown();
    }
  }

  function scheduleGraceCheck() {
    if (!autoShutdown || shutdownTriggered) return;
    if (shutdownTimer) clearTimeout(shutdownTimer);
    shutdownTimer = setTimeout(() => {
      shutdownTimer = null;
      evaluateShutdown();
    }, shutdownGraceMs + 50);
    if (typeof shutdownTimer.unref === 'function') shutdownTimer.unref();
  }

  const sweepIntervalMs = Math.max(500, Math.min(5000, Math.floor(shutdownGraceMs / 2) || 500));
  const sweepTimer = autoShutdown ? setInterval(evaluateShutdown, sweepIntervalMs) : null;
  if (sweepTimer && typeof sweepTimer.unref === 'function') sweepTimer.unref();

  function ensureManagerPath(forceRefresh = false) {
    if (forceRefresh) {
      const detected = findManagerBinary();
      if (detected || !resolveManagerPath(currentManagerPath)) {
        currentManagerPath = detected;
      }
      return currentManagerPath;
    }
    if (!currentManagerPath || !resolveManagerPath(currentManagerPath)) {
      currentManagerPath = findManagerBinary();
    }
    return currentManagerPath;
  }

  function getRegionSnapshot(precomputedStatus = null) {
    const snapshot = precomputedStatus || getRegionStatus(currentManagerPath);
    const resourcesDir = snapshot.managerPath ? resolveResourcesDir(snapshot.managerPath) : null;
    const managerAsar = resourcesDir ? path.join(resourcesDir, 'app.asar') : null;
    const runningState = managerAsar && fs.existsSync(managerAsar)
      ? checkAntigravityRunningFn(managerAsar)
      : { running: false, pids: [] };
    const managerState = snapshot.managerPath
      ? checkManagerRunning(snapshot.managerPath)
      : { running: false, pids: [] };
    return {
      ...snapshot,
      antigravityRunning: runningState.running,
      antigravityPids: runningState.pids || [],
      managerRunning: managerState.running,
      managerPids: managerState.pids || [],
    };
  }

  function handleRegionMutation(res, actionFn) {
    if (isBusy) {
      sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست؛ کمی صبر کنید.' });
      return;
    }
    isBusy = true;
    try {
      const targetPath = ensureManagerPath(false);
      if (!targetPath) {
        sendJson(res, 404, { success: false, error: 'Antigravity پیدا نشد.' });
        return;
      }
      const status = getRegionSnapshot();
      if (status.antigravityRunning || status.managerRunning) {
        sendJson(res, 409, {
          success: false,
          error: status.antigravityRunning
            ? 'Antigravity باز است. ابتدا آن را ببندید.'
            : 'پروسس language_server.exe هنوز در حال اجراست. ابتدا آن را ببندید.',
          status,
        });
        return;
      }
      const result = actionFn(targetPath);
      sendJson(res, 200, { ...result, status: getRegionSnapshot(result.status) });
    } catch (e) {
      sendJson(res, 500, { success: false, error: e.message, status: getRegionSnapshot() });
    } finally {
      isBusy = false;
    }
  }

  function buildFontCatalog() {
    const entries = scanLocalFonts(fontsDir);
    return {
      entries,
      fonts: getFontFamiliesFromEntries(entries),
      fontWeights: getFontWeightsByFamilyFromEntries(entries),
      fontFaces: buildFontFaceCSS(entries, '/fonts/'),
    };
  }

  function getPatchStatusPayload() {
    const catalog = buildFontCatalog();
    const status = getPatchStatus(currentAsarPath, fontsDir, catalog.entries, { checkRunningFn: checkAntigravityRunningFn });
    return {
      ...status,
      fontFaces: catalog.fontFaces,
      bounds: {
        minFontSize: MIN_FONT_SIZE,
        maxFontSize: MAX_FONT_SIZE,
        minLineHeight: MIN_LINE_HEIGHT,
        maxLineHeight: MAX_LINE_HEIGHT,
      },
    };
  }

  function rejectIfAntigravityRunning(res) {
    const runningState = checkAntigravityRunningFn(currentAsarPath);
    if (!runningState.running) return false;
    sendJson(res, 409, {
      success: false,
      error: 'برنامه Antigravity هنوز باز است. لطفاً ابتدا آن را کاملاً ببندید و دوباره تلاش کنید.',
      status: getPatchStatusPayload(),
    });
    return true;
  }

  server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    let parsedUrl;
    let pathname;
    try {
      parsedUrl = new URL(req.url, 'http://127.0.0.1');
      pathname = parsedUrl.pathname;
    } catch (e) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    if (req.method === 'POST' && !isValidLocalPostRequest(req)) {
      sendJson(res, 403, { success: false, error: 'درخواست غیرمجاز (Cross-Origin) مسدود شد.' });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/fonts/')) {
      let requested;
      try {
        requested = decodeURIComponent(pathname.slice('/fonts/'.length));
      } catch (e) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      serveFileFromRoot(res, fontsDir, requested, 'public, max-age=31536000');
      return;
    }

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(INDEX_HTML_CACHE);
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/css/')) {
      let requested;
      try {
        requested = decodeURIComponent(pathname.slice(1));
      } catch (e) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      serveFileFromRoot(res, PUBLIC_DIR, requested);
      return;
    }

    if (req.method === 'GET' && pathname === '/fonts.css') {
      const entries = scanLocalFonts(fontsDir);
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(buildFontFaceCSS(entries, '/fonts/'));
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/js/')) {
      let requested;
      try {
        requested = decodeURIComponent(pathname.slice(1));
      } catch (e) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      serveFileFromRoot(res, PUBLIC_DIR, requested);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/heartbeat') {
      try {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === 'string' && body.tabId.trim() ? body.tabId.trim().slice(0, 128) : 'default';
        const now = Date.now();
        sawClient = true;
        lastClientActivityAt = now;
        activeClients.set(tabId, now);
        if (shutdownTimer) {
          clearTimeout(shutdownTimer);
          shutdownTimer = null;
        }
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, e.statusCode || 400, { ok: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/bye') {
      try {
        const body = await readJsonBody(req);
        const tabId = typeof body.tabId === 'string' && body.tabId.trim() ? body.tabId.trim().slice(0, 128) : 'default';
        activeClients.delete(tabId);
        lastClientActivityAt = Date.now();
        if (activeClients.size === 0) scheduleGraceCheck();
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, e.statusCode || 400, { ok: false, error: e.message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, getPatchStatusPayload());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      sendJson(res, 200, loadConfig(currentAsarPath));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/fonts') {
      const catalog = buildFontCatalog();
      sendJson(res, 200, {
        fonts: catalog.fonts,
        fontWeights: catalog.fontWeights,
        fontFaces: catalog.fontFaces,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/version') {
      sendJson(res, 200, {
        appVersion: APP_VERSION,
        schemaVersion: PATCH_SCHEMA_VERSION,
        minFontSize: MIN_FONT_SIZE,
        maxFontSize: MAX_FONT_SIZE,
        minLineHeight: MIN_LINE_HEIGHT,
        maxLineHeight: MAX_LINE_HEIGHT,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/region/status') {
      try {
        const forceRefresh = parsedUrl.searchParams.get('refresh') === '1';
        ensureManagerPath(forceRefresh);
        sendJson(res, 200, getRegionSnapshot());
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/path') {
      try {
        const body = await readJsonBody(req);
        const found = resolveManagerPath(body.managerPath);
        if (!found) {
          sendJson(res, 404, { success: false, error: 'فایل language_server.exe در مسیر واردشده پیدا نشد.' });
          return;
        }
        currentManagerPath = found;
        const linkedResources = resolveResourcesDir(found);
        const linkedAsar = linkedResources ? findAsarPath(linkedResources) : null;
        let asarSynced = false;
        if (linkedAsar) {
          currentAsarPath = linkedAsar;
          asarSynced = true;
        }
        sendJson(res, 200, {
          success: true,
          status: getRegionSnapshot(),
          asarSynced,
          patchStatus: currentAsarPath ? getPatchStatusPayload() : null,
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/patch') {
      handleRegionMutation(res, applyRegionPatch);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/restore') {
      handleRegionMutation(res, restoreRegionPatch);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/check-update') {
      const info = await checkUpdateFn();
      sendJson(res, 200, info);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/install-asar') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        await installAsarFn();
        sendJson(res, 200, { success: true, status: getPatchStatusPayload() });
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/asar') {
      try {
        const body = await readJsonBody(req);
        const found = findAsarPath(body.asarPath);
        if (!found) {
          sendJson(res, 404, { success: false, error: 'فایل app.asar در مسیر واردشده پیدا نشد.' });
          return;
        }
        currentAsarPath = found;
        const linkedManager = resolveManagerPath(found);
        if (linkedManager) currentManagerPath = linkedManager;
        sendJson(res, 200, { success: true, status: getPatchStatusPayload() });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/save') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        const body = await readJsonBody(req);
        const saved = saveConfig(currentAsarPath, body);
        const status = getPatchStatusPayload();
        let fontsSynced = null;
        if (status.patched) {
          if (status.antigravityRunning) {
            fontsSynced = false;
          } else {
            syncFontsToResources(getPaths(currentAsarPath).targetFontsDir, fontsDir);
            fontsSynced = true;
          }
        }
        sendJson(res, 200, { success: true, config: saved, fontsSynced, status });
      } catch (e) {
        sendJson(res, e.statusCode || 400, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/open-fonts') {
      try {
        const fontsRoot = path.resolve(fontsDir);
        fs.mkdirSync(fontsRoot, { recursive: true });
        if (openFolderFn) {
          await openFolderFn(fontsRoot);
        } else if (process.platform === 'win32') {
          const child = spawn('explorer.exe', [fontsRoot], { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
          const child = spawn(cmd, [fontsRoot], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        sendJson(res, 200, { success: true, fontsDir: fontsRoot });
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/patch') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        if (rejectIfAntigravityRunning(res)) return;
        const body = await readJsonBody(req);
        const current = loadConfig(currentAsarPath);
        const nextConfig = {
          uiFont: body.uiFont !== undefined ? body.uiFont : current.uiFont,
          uiFontWeight: body.uiFontWeight !== undefined ? body.uiFontWeight : current.uiFontWeight,
          codeFont: body.codeFont !== undefined ? body.codeFont : current.codeFont,
          uiFontSize: body.uiFontSize !== undefined ? body.uiFontSize : current.uiFontSize,
          chatLineHeight: body.chatLineHeight !== undefined ? body.chatLineHeight : current.chatLineHeight,
          chatRtl: body.chatRtl !== undefined ? body.chatRtl : current.chatRtl,
          chatInputRtl: body.chatInputRtl !== undefined ? body.chatInputRtl : current.chatInputRtl,
        };
        const result = await applyPatch({
          asarPath: currentAsarPath,
          config: nextConfig,
          fontsDir,
          stdio: 'pipe',
        });
        sendJson(res, 200, {
          success: true,
          config: result.config,
          status: getPatchStatusPayload(),
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/restore') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        if (rejectIfAntigravityRunning(res)) return;
        restorePatch({ asarPath: currentAsarPath });
        sendJson(res, 200, {
          success: true,
          status: getPatchStatusPayload(),
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });
  server.on('close', () => {
    if (sweepTimer) clearInterval(sweepTimer);
    if (shutdownTimer) {
      clearTimeout(shutdownTimer);
      shutdownTimer = null;
    }
  });
  return server;
}

if (require.main === module) {
  const args = parseGuiArgs(process.argv.slice(2));
  const server = createAppServer({ initialAsarPath: args.asar, autoShutdown: true });
  const targetUrl = `http://127.0.0.1:${args.port}`;

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      if (args.openBrowser) openBrowserUrl(targetUrl);
      process.exit(0);
    }
    console.error('❌ Error starting server:', e.message);
    process.exit(1);
  });

  server.listen(args.port, '127.0.0.1', () => {
    console.log('\n✅ GUI server started successfully!');
    console.log('🌐 Address:');
    console.log(`   ${targetUrl}\n`);
    if (args.openBrowser) openBrowserUrl(targetUrl);
  });
}

module.exports = { createAppServer };
