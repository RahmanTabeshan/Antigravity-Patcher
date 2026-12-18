'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const asar = require('@electron/asar');

const {
  PROJECT_FONTS_DIR,
  buildCssFromSpec,
  buildInjectionCode,
  findAsarPath,
  scanLocalFonts,
  getPatchStatus,
  applyPatch,
  restorePatch,
  checkToolUpdate,
} = require('../font-core');
const {
  resolveManagerPath,
  findRegistryInstallRoots,
  readAsarEntry,
  parsePeInfo,
  inspectBuffer,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
} = require('../region-patcher');
const { createAppServer } = require('../font-gui');

const SAMPLE_ORIG = Buffer.from([
  0x80, 0x78, 0x08, 0x00, 0x74, 0x12,
  0x48, 0x8b, 0x44, 0x24, 0x30,
  0x48, 0x89, 0x44, 0x60,
]);

/**
 * Build a minimal valid PE buffer with configurable Machine and section payloads.
 */
function buildSyntheticPe({ machine = 0x8664, textPayload = Buffer.alloc(64, 0x90), rdataPayload = Buffer.alloc(64, 0x00) } = {}) {
  const peOffset = 0x80;
  const optHeaderSize = 0xf0;
  const numSections = 2;
  const secTableOff = peOffset + 24 + optHeaderSize;
  const headersEnd = Math.ceil((secTableOff + numSections * 40) / 512) * 512;

  const textRawPtr = headersEnd;
  const textRawSize = Math.ceil(textPayload.length / 512) * 512;
  const rdataRawPtr = textRawPtr + textRawSize;
  const rdataRawSize = Math.ceil(rdataPayload.length / 512) * 512;

  const buf = Buffer.alloc(rdataRawPtr + rdataRawSize, 0x00);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(peOffset, 0x3c);

  buf.write('PE\0\0', peOffset, 'ascii');
  buf.writeUInt16LE(machine, peOffset + 4);
  buf.writeUInt16LE(numSections, peOffset + 6);
  buf.writeUInt16LE(optHeaderSize, peOffset + 20);
  buf.writeUInt16LE(0x20b, peOffset + 24); // PE32+ magic

  // .text section
  buf.write('.text', secTableOff, 'ascii');
  buf.writeUInt32LE(textPayload.length, secTableOff + 8);
  buf.writeUInt32LE(0x1000, secTableOff + 12);
  buf.writeUInt32LE(textRawSize, secTableOff + 16);
  buf.writeUInt32LE(textRawPtr, secTableOff + 20);

  // .rdata section
  const sec2 = secTableOff + 40;
  buf.write('.rdata', sec2, 'ascii');
  buf.writeUInt32LE(rdataPayload.length, sec2 + 8);
  buf.writeUInt32LE(0x2000, sec2 + 12);
  buf.writeUInt32LE(rdataRawSize, sec2 + 16);
  buf.writeUInt32LE(rdataRawPtr, sec2 + 20);

  textPayload.copy(buf, textRawPtr);
  rdataPayload.copy(buf, rdataRawPtr);
  return buf;
}

function httpRequest(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders },
      (res) => {
        let raw = '';
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-patcher-test-'));
  try {
    // 1. PE parsing & section-scoped scanning
    {
      const textBuf = Buffer.concat([Buffer.alloc(32, 0x90), SAMPLE_ORIG, Buffer.alloc(16, 0xc3)]);
      const rdataDecoy = Buffer.concat([Buffer.alloc(16, 0x00), SAMPLE_ORIG, Buffer.alloc(16, 0x00)]);
      const peBuf = buildSyntheticPe({ machine: 0x8664, textPayload: textBuf, rdataPayload: rdataDecoy });
      const peInfo = parsePeInfo(peBuf);
      assert(peInfo && peInfo.isX64, 'Expected x64 PE');
      assert.strictEqual(peInfo.textSection.name, '.text');
      const scan = inspectBuffer(peBuf);
      assert.strictEqual(scan.state, 'unpatched', 'Should ignore .rdata decoy and match unique .text signature');

      const armPe = buildSyntheticPe({ machine: 0xaa64, textPayload: textBuf });
      assert.strictEqual(inspectBuffer(armPe).state, 'unsupported');
      assert.strictEqual(inspectBuffer(armPe).architecture, '0xaa64');

      const noHitPe = buildSyntheticPe({ machine: 0x8664, textPayload: Buffer.alloc(64, 0x90) });
      assert.strictEqual(inspectBuffer(noHitPe).state, 'unknown');

      const dupHitPe = buildSyntheticPe({ machine: 0x8664, textPayload: Buffer.concat([SAMPLE_ORIG, SAMPLE_ORIG]) });
      assert.strictEqual(inspectBuffer(dupHitPe).state, 'unknown');
    }

    // 1b. Windows uninstall registry discovery (reg.exe output parsing)
    {
      const sampleReg = [
        '',
        'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Antigravity',
        '    DisplayName    REG_SZ    Antigravity',
        '    InstallLocation    REG_SZ    C:\\Users\\Test\\AppData\\Local\\Programs\\Antigravity',
        '    DisplayIcon    REG_SZ    "C:\\Users\\Test\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe",0',
        '',
        'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Unrelated',
        '    DisplayName    REG_SZ    Some Other App',
        '    InstallLocation    REG_SZ    C:\\Other',
        '',
        'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AntigravityAlt',
        '    DisplayName    REG_SZ    Antigravity (Alt)',
        '    DisplayIcon    REG_EXPAND_SZ    C:\\Alt\\Antigravity\\Antigravity.exe,0',
        '',
      ].join('\r\n');
      const roots = findRegistryInstallRoots({
        platform: 'win32',
        execFileSync: () => sampleReg,
      });
      assert(roots.includes('C:\\Users\\Test\\AppData\\Local\\Programs\\Antigravity'), 'InstallLocation must be discovered');
      assert(roots.includes('C:\\Alt\\Antigravity'), 'DisplayIcon directory must be discovered');
      assert(!roots.some(r => /Other/.test(r)), 'Unrelated registry entries must be ignored');
      assert.strictEqual(findRegistryInstallRoots({ platform: 'linux' }).length, 0);
    }

    // 2. Region patch -> restore -> re-patch lifecycle & stale backup recovery
    const installDir = path.join(tmpRoot, 'Antigravity');
    const resourcesDir = path.join(installDir, 'resources');
    const binDir = path.join(resourcesDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const exePath = path.join(binDir, 'language_server.exe');

    const peV1 = buildSyntheticPe({
      machine: 0x8664,
      textPayload: Buffer.concat([Buffer.alloc(24, 0x90), SAMPLE_ORIG, Buffer.alloc(24, 0x90)]),
    });
    fs.writeFileSync(exePath, peV1);

    // Path resolution variants
    assert.strictEqual(resolveManagerPath(installDir), exePath);
    assert.strictEqual(resolveManagerPath(resourcesDir), exePath);
    assert.strictEqual(resolveManagerPath(binDir), exePath);
    assert.strictEqual(resolveManagerPath(exePath), exePath);

    // Initial status
    let st = getRegionStatus(exePath);
    assert.strictEqual(st.found, true);
    assert.strictEqual(st.state, 'unpatched');
    assert.strictEqual(st.backupExists, false);

    // Apply -> idempotent apply -> restore -> re-apply (no deadlock!)
    let res = applyRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.alreadyPatched, false);
    assert.strictEqual(res.status.state, 'patched');
    assert.strictEqual(res.status.backupExists, true);

    res = applyRegionPatch(exePath);
    assert.strictEqual(res.alreadyPatched, true);

    res = restoreRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.status.state, 'unpatched');
    assert.strictEqual(res.status.backupExists, false, 'Backup must be cleaned up on restore');
    assert.strictEqual(fs.existsSync(exePath + '.agybak'), false);

    // Second apply after restore must succeed cleanly
    res = applyRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.status.state, 'patched');
    assert.strictEqual(res.status.backupExists, true);

    // Simulate Antigravity auto-update overwriting language_server.exe while old .agybak stays
    const peV2 = buildSyntheticPe({
      machine: 0x8664,
      textPayload: Buffer.concat([Buffer.alloc(128, 0x90), SAMPLE_ORIG, Buffer.alloc(64, 0x90)]),
    });
    fs.writeFileSync(exePath, peV2);
    res = applyRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.status.state, 'patched');
    res = restoreRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(Buffer.compare(fs.readFileSync(exePath), peV2), 0, 'Restored binary must match v2');

    // Simulate read-only failure on open('r+') -> must NOT leave orphaned .agybak
    if (process.platform === 'win32') {
      fs.chmodSync(exePath, 0o444);
      assert.throws(() => applyRegionPatch(exePath));
      assert.strictEqual(fs.existsSync(exePath + '.agybak'), false, 'Failed patch must not leave orphaned backup');
      fs.chmodSync(exePath, 0o666);
    }

    // 3. Font-core ASAR patch + restore + injection JS syntax verification
    const srcAppDir = path.join(tmpRoot, 'dummy-app-src');
    fs.mkdirSync(path.join(srcAppDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(srcAppDir, 'package.json'), JSON.stringify({ name: 'dummy', productName: 'Antigravity', version: '1.0.0' }));
    fs.writeFileSync(path.join(srcAppDir, 'dist', 'main.js'), "'use strict';\nconsole.log('main');\n");
    const dummyAsar = path.join(resourcesDir, 'app.asar');
    await asar.createPackage(srcAppDir, dummyAsar);

    assert.strictEqual(resolveManagerPath(dummyAsar), exePath);

    // Dependency-free ASAR reader + Antigravity version detection from app.asar
    const pkgFromAsar = readAsarEntry(dummyAsar, 'package.json');
    assert(pkgFromAsar && JSON.parse(pkgFromAsar.toString('utf8')).version === '1.0.0', 'readAsarEntry must read package.json');
    const mainFromAsar = readAsarEntry(dummyAsar, 'dist/main.js');
    assert(mainFromAsar && mainFromAsar.toString('utf8').includes("console.log('main')"), 'readAsarEntry must read nested files');
    assert.strictEqual(readAsarEntry(dummyAsar, 'missing.txt'), null);
    assert.strictEqual(getRegionStatus(exePath).version, '1.0.0', 'Version must be read from app.asar');

    const fontEntries = scanLocalFonts(PROJECT_FONTS_DIR);
    assert(fontEntries.length > 0, 'Project fonts directory must have fonts');
    const injectedCode = buildInjectionCode(fontEntries, { uiFont: 'Vazirmatn', uiFontWeight: 500, uiFontSize: '15px' });
    // Verify generated injection script parses cleanly as JS
    new vm.Script(injectedCode);
    const cssOut = buildCssFromSpec(fontEntries, { uiFont: 'Vazirmatn', uiFontWeight: 500, uiFontSize: '15px', chatRtl: 'auto' });
    assert(cssOut.includes('Vazirmatn') && cssOut.includes('unicode-bidi: plaintext'));

    const patchRes = await applyPatch({ asarPath: dummyAsar, fontsDir: PROJECT_FONTS_DIR });
    assert.strictEqual(patchRes.success, true);
    const postPatch = getPatchStatus(dummyAsar, PROJECT_FONTS_DIR);
    assert.strictEqual(postPatch.patched, true);
    assert.strictEqual(postPatch.hasBackup, true);

    const restRes = restorePatch({ asarPath: dummyAsar });
    assert.strictEqual(restRes.success, true);
    const postRestore = getPatchStatus(dummyAsar, PROJECT_FONTS_DIR);
    assert.strictEqual(postRestore.patched, false);
    assert.strictEqual(postRestore.legacyPatched, false, 'A freshly restored app must not be reported as an outdated patch');
    assert.strictEqual(postRestore.hasBackup, false, 'Backup must be cleaned up after restore');

    // Re-patch after restore must work cleanly
    const patchAgain = await applyPatch({ asarPath: dummyAsar, fontsDir: PROJECT_FONTS_DIR });
    assert.strictEqual(patchAgain.success, true);
    assert.strictEqual(restorePatch({ asarPath: dummyAsar }).success, true);

    // 3b. Registry discovery for findAsarPath + backup safety guards on restorePatch + semver tag sorting
    const customInstallRoot = path.join(tmpRoot, 'CustomAntigravity');
    const customResources = path.join(customInstallRoot, 'resources');
    fs.mkdirSync(customResources, { recursive: true });
    const customAsar = path.join(customResources, 'app.asar');
    await asar.createPackage(srcAppDir, customAsar);

    const discoveredAsar = findAsarPath(null, {
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(tmpRoot, 'empty-local'), PATH: '' },
      execFileSync: () => [
        'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Antigravity',
        '    DisplayName    REG_SZ    Antigravity',
        `    InstallLocation    REG_SZ    ${customInstallRoot}`,
      ].join('\r\n'),
    });
    assert.strictEqual(discoveredAsar, customAsar, 'findAsarPath must discover custom install root from Windows registry');

    // Patch customAsar, then simulate an Antigravity update replacing app.asar -> restorePatch must refuse downgrade
    await applyPatch({ asarPath: customAsar, fontsDir: PROJECT_FONTS_DIR });
    const updatedSrcDir = path.join(tmpRoot, 'dummy-app-v2');
    fs.mkdirSync(path.join(updatedSrcDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(updatedSrcDir, 'package.json'), JSON.stringify({ name: 'dummy', productName: 'Antigravity', version: '2.0.0' }));
    fs.writeFileSync(path.join(updatedSrcDir, 'dist', 'main.js'), "'use strict';\nconsole.log('updated main v2');\n");
    await asar.createPackage(updatedSrcDir, customAsar);

    const updatedStatus = getPatchStatus(customAsar, PROJECT_FONTS_DIR);
    assert.strictEqual(updatedStatus.asarUpdated, true, 'Updated app.asar must be detected');
    assert.throws(
      () => restorePatch({ asarPath: customAsar }),
      /به‌روزرسانی شده/,
      'restorePatch must refuse overwriting an updated Antigravity app.asar with an older backup'
    );

    // Re-patching after update refreshes backup, then corrupting/patching backup must also be rejected
    await applyPatch({ asarPath: customAsar, fontsDir: PROJECT_FONTS_DIR });
    const customBackup = customAsar + '.backup';
    fs.copyFileSync(customAsar, customBackup); // backup is now patched!
    assert.throws(
      () => restorePatch({ asarPath: customAsar }),
      /خودِ نسخهٔ پچ‌شده/,
      'restorePatch must reject an already-patched app.asar.backup'
    );

    // Tag fallback in checkToolUpdate must select highest Semver tag, not first element
    const updateCheck = await checkToolUpdate({
      currentVersion: '1.10.2',
      fetchJson: async (url) => {
        if (url.includes('/releases/latest')) return { statusCode: 404, json: null };
        return {
          statusCode: 200,
          json: [{ name: 'v1.9.0' }, { name: 'v1.12.0' }, { name: 'v1.10.2' }],
        };
      },
    });
    assert.strictEqual(updateCheck.status, 'update_available');
    assert.strictEqual(updateCheck.latestVersion, '1.12.0', 'Tag fallback must sort by Semver');

    // 4. Isolated HTTP server tests (Region endpoints + CSRF protection)
    const server = createAppServer({ initialAsarPath: dummyAsar, initialManagerPath: exePath });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const pageRes = await httpRequest(port, 'GET', '/');
      assert.strictEqual(pageRes.status, 200);
      assert(pageRes.raw.includes('regionPathOverrideBox'));
      assert(pageRes.raw.includes('refreshRegionStatus(true, true)'));

      const stRes = await httpRequest(port, 'GET', '/api/region/status');
      assert.strictEqual(stRes.status, 200);
      assert.strictEqual(stRes.json.state, 'unpatched');
      assert.strictEqual(stRes.json.managerRunning, false);

      // CSRF blocks cross-origin POST
      const evilOrigin = await httpRequest(port, 'POST', '/api/region/patch', {}, { Origin: 'https://evil.example' });
      assert.strictEqual(evilOrigin.status, 403);
      const crossSite = await httpRequest(port, 'POST', '/api/region/patch', {}, { 'Sec-Fetch-Site': 'cross-site' });
      assert.strictEqual(crossSite.status, 403);
      const badHost = await httpRequest(port, 'POST', '/api/region/patch', {}, { Host: 'evil.example:4545' });
      assert.strictEqual(badHost.status, 403);

      // Same-origin POST works through full patch -> restore -> re-patch cycle
      const sameHeaders = { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' };
      const p1 = await httpRequest(port, 'POST', '/api/region/patch', {}, sameHeaders);
      assert.strictEqual(p1.status, 200);
      assert.strictEqual(p1.json.status.state, 'patched');

      const r1 = await httpRequest(port, 'POST', '/api/region/restore', {}, sameHeaders);
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r1.json.status.state, 'unpatched');
      assert.strictEqual(r1.json.status.backupExists, false);

      const p2 = await httpRequest(port, 'POST', '/api/region/patch', {}, sameHeaders);
      assert.strictEqual(p2.status, 200);
      assert.strictEqual(p2.json.status.state, 'patched');

      const badPath = await httpRequest(port, 'POST', '/api/region/path', { managerPath: path.join(tmpRoot, 'nope') }, sameHeaders);
      assert.strictEqual(badPath.status, 404);
      assert(badPath.json.error.length > 0);

      // Font patch / save / restore endpoints
      const patchHttp = await httpRequest(port, 'POST', '/api/patch', {
        uiFont: 'Vazirmatn',
        uiFontWeight: 500,
        uiFontSize: '16px',
        chatLineHeight: 1.7,
        chatRtl: 'auto',
        chatInputRtl: 'auto',
      }, sameHeaders);
      assert.strictEqual(patchHttp.status, 200);
      assert.strictEqual(patchHttp.json.success, true);
      assert.strictEqual(patchHttp.json.status.patched, true);
      assert.strictEqual(patchHttp.json.status.hasBackup, true);

      const statusAfterPatch = await httpRequest(port, 'GET', '/api/status');
      assert.strictEqual(statusAfterPatch.status, 200);
      assert.strictEqual(statusAfterPatch.json.patched, true);
      assert.strictEqual(statusAfterPatch.json.config.uiFontWeight, 500);

      const saveHttp = await httpRequest(port, 'POST', '/api/save', { uiFontSize: '17px' }, sameHeaders);
      assert.strictEqual(saveHttp.status, 200);
      assert.strictEqual(saveHttp.json.success, true);
      assert.strictEqual(saveHttp.json.config.uiFontSize, '17px');
      assert.strictEqual(saveHttp.json.config.uiFontWeight, 500, 'Partial save must keep other saved fields');

      const restoreHttp = await httpRequest(port, 'POST', '/api/restore', {}, sameHeaders);
      assert.strictEqual(restoreHttp.status, 200);
      assert.strictEqual(restoreHttp.json.success, true);
      assert.strictEqual(restoreHttp.json.status.patched, false);
      assert.strictEqual(restoreHttp.json.status.legacyPatched, false);
      assert.strictEqual(restoreHttp.json.status.hasBackup, false);

      // Setting custom region path also syncs currentAsarPath when app.asar exists alongside it
      const customBinDir = path.join(customResources, 'bin');
      fs.mkdirSync(customBinDir, { recursive: true });
      const customExe = path.join(customBinDir, 'language_server.exe');
      fs.writeFileSync(customExe, peV1);
      const syncRegionRes = await httpRequest(port, 'POST', '/api/region/path', { managerPath: customExe }, sameHeaders);
      assert.strictEqual(syncRegionRes.status, 200);
      const syncedStatusRes = await httpRequest(port, 'GET', '/api/status');
      assert.strictEqual(syncedStatusRes.json.asarPath, customAsar, 'POST /api/region/path must sync currentAsarPath');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    // 5. CLI smoke checks (including Region commands)
    {
      const { execFileSync } = require('child_process');
      const cliPath = path.join(__dirname, '..', 'font-patcher.js');
      const versionOut = execFileSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8' });
      assert(versionOut.includes('antigravity-patcher'), 'CLI --version output');
      const listOut = execFileSync(process.execPath, [cliPath, '--list'], { encoding: 'utf8' });
      assert(listOut.includes('Vazirmatn'), 'CLI --list must include Vazirmatn');
      const helpOut = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
      assert(helpOut.includes('--restore') && helpOut.includes('--line-height') && helpOut.includes('--region-patch'), 'CLI --help must list font & region options');

      const regStatusOut = execFileSync(process.execPath, [cliPath, '--region-status', '--region-path', exePath], { encoding: 'utf8' });
      assert(regStatusOut.includes('patched'), 'CLI --region-status output');
      const regRestoreOut = execFileSync(process.execPath, [cliPath, '--region-restore', '--region-path', exePath], { encoding: 'utf8' });
      assert(regRestoreOut.includes('bazgardani'), 'CLI --region-restore output');
      const regPatchOut = execFileSync(process.execPath, [cliPath, '--region-patch', '--region-path', exePath], { encoding: 'utf8' });
      assert(regPatchOut.includes('Region patch'), 'CLI --region-patch output');
    }

    console.log('ALL ISOLATED TESTS PASSED!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
