'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const asar = require('@electron/asar');

const {
  PROJECT_FONTS_DIR,
  buildCssFromSpec,
  buildFontFaceCSS,
  buildInjectionCode,
  checkAntigravityRunning,
  findAsarPath,
  scanLocalFonts,
  getPatchStatus,
  applyPatch,
  restorePatch,
  fetchHttpsJson,
  checkToolUpdate,
  setupConversationDomFn,
  getPaths,
  resolveAsarCandidate,
  replaceFileSafely,
  runAsarCommand,
  sha256File,
  isValidUnpatchedAsarBackup,
} = require('../font-core');
const {
  resolveManagerPath,
  findRegistryInstallRoots,
  readAsarEntry,
  compareVersionStrings,
  parsePeInfo,
  inspectBuffer,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
  acquireFileLock,
  checkManagerRunning,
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

    // 1c. Structured PowerShell JSON registry discovery with UTF-8 non-ASCII install paths
    {
      let capturedScript = '';
      const utf8Roots = findRegistryInstallRoots({
        platform: 'win32',
        execFileSync: (cmd, args) => {
          assert.strictEqual(cmd, 'powershell.exe');
          capturedScript = args[args.length - 1];
          return JSON.stringify([
            {
              DisplayName: 'Antigravity',
              InstallLocation: 'C:\\Users\\کاربر\\AppData\\Local\\Programs\\Antigravity',
              DisplayIcon: 'C:\\Users\\کاربر\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe,0',
            },
          ]);
        },
      });
      assert(capturedScript.includes("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8"), 'PowerShell discovery must force UTF-8 output');
      assert(utf8Roots.includes('C:\\Users\\کاربر\\AppData\\Local\\Programs\\Antigravity'), 'UTF-8 registry install path must be preserved');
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

    // Path resolution variants including <install>/resources/language_server.exe
    assert.strictEqual(resolveManagerPath(installDir), exePath);
    assert.strictEqual(resolveManagerPath(resourcesDir), exePath);
    assert.strictEqual(resolveManagerPath(binDir), exePath);
    assert.strictEqual(resolveManagerPath(exePath), exePath);
    const resourcesDirectExe = path.join(resourcesDir, 'language_server.exe');
    fs.copyFileSync(exePath, resourcesDirectExe);
    assert.strictEqual(resolveManagerPath(resourcesDir), exePath);
    assert.strictEqual(resolveManagerPath(resourcesDirectExe), resourcesDirectExe);
    fs.rmSync(resourcesDirectExe, { force: true });

    // Cross-process lock: active lock blocks concurrent ops, stale lock is recovered, release cleans up
    const lockTestPath = path.join(tmpRoot, 'lock-test.agylock');
    {
      const releaseLock = acquireFileLock(lockTestPath);
      assert.strictEqual(fs.existsSync(lockTestPath), true);
      assert.throws(() => acquireFileLock(lockTestPath), /هم‌اکنون/);
      releaseLock();
      assert.strictEqual(fs.existsSync(lockTestPath), false);

      fs.writeFileSync(lockTestPath, JSON.stringify({ pid: process.pid, createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() }));
      const releaseStale = acquireFileLock(lockTestPath);
      assert.strictEqual(JSON.parse(fs.readFileSync(lockTestPath, 'utf8')).pid, process.pid);
      releaseStale();
      assert.strictEqual(fs.existsSync(lockTestPath), false);

      fs.writeFileSync(lockTestPath, JSON.stringify({ pid: 2147483646, createdAt: new Date().toISOString() }));
      const releaseDeadPid = acquireFileLock(lockTestPath);
      releaseDeadPid();
      assert.strictEqual(fs.existsSync(lockTestPath), false);
    }

    // Concurrent processes reclaiming the same stale lock: exactly one may win
    {
      const lockWorkerPath = path.join(tmpRoot, 'lock-worker.js');
      const regionPatcherPath = path.join(__dirname, '..', 'region-patcher.js');
      fs.writeFileSync(lockWorkerPath, `
        const fs = require('fs');
        const { acquireFileLock } = require(${JSON.stringify(regionPatcherPath)});
        fs.writeFileSync(process.argv[3], '1');
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(process.argv[4]) && Date.now() < deadline) {}
        try {
          const release = acquireFileLock(process.argv[2]);
          setTimeout(() => {
            release();
            process.stdout.write('WIN', () => process.exit(0));
          }, 150);
        } catch (_) {
          process.stdout.write('BUSY', () => process.exit(0));
        }
      `, 'utf8');
      const readyFiles = [0, 1, 2, 3].map(i => path.join(tmpRoot, `lock-ready-${i}`));
      const goFile = path.join(tmpRoot, 'lock-go');
      const raceLockPath = path.join(tmpRoot, 'race.agylock');
      fs.writeFileSync(raceLockPath, JSON.stringify({ pid: 2147483646, createdAt: new Date().toISOString() }));
      const workers = readyFiles.map(readyFile => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [lockWorkerPath, raceLockPath, readyFile, goFile]);
        let out = '';
        let err = '';
        child.stdout.on('data', chunk => { out += chunk; });
        child.stderr.on('data', chunk => { err += chunk; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, out, err }));
      }));
      const waitStart = Date.now();
      while (!readyFiles.every(file => fs.existsSync(file))) {
        if (Date.now() - waitStart > 10000) throw new Error('Lock race workers did not become ready');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      fs.writeFileSync(goFile, '1');
      const raceResults = await Promise.all(workers);
      for (const result of raceResults) {
        assert.strictEqual(result.code, 0, `Lock race worker failed: ${result.err}`);
      }
      assert.strictEqual(
        raceResults.filter(result => result.out === 'WIN').length,
        1,
        'Exactly one process must acquire a stale lock during concurrent recovery'
      );
      assert.strictEqual(fs.existsSync(raceLockPath), false, 'Lock must be released after concurrent recovery');
      assert.strictEqual(fs.existsSync(raceLockPath + '.reap'), false, 'Reap guard must be cleaned up after concurrent recovery');
    }

    // checkManagerRunning filters by executable path and uses write-probe fallback when PowerShell fails
    {
      const tasklistCsv = '"language_server.exe","4321","Console","1","10,000 K"\r\n';
      const makeMock = (psHandler) => (cmd, args) => {
        if (cmd === 'tasklist') return tasklistCsv;
        if (cmd === 'powershell.exe') return psHandler(args[args.length - 1]);
        throw new Error('unexpected command');
      };
      let psScript = '';
      let runningCheck = checkManagerRunning(exePath, {
        platform: 'win32',
        execFileSync: makeMock((script) => {
          psScript = script;
          return JSON.stringify({ ProcessId: 4321, ExecutablePath: exePath });
        }),
      });
      assert.strictEqual(runningCheck.running, true);
      assert.deepStrictEqual(runningCheck.pids, [4321]);
      assert(psScript.includes('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;'), 'Running check must force UTF-8 output');

      runningCheck = checkManagerRunning(exePath, {
        platform: 'win32',
        execFileSync: makeMock(() => JSON.stringify({ ProcessId: 4321, ExecutablePath: 'C:\\Other\\Antigravity\\language_server.exe' })),
      });
      assert.strictEqual(runningCheck.running, false, 'Another installation path must not be reported as running');

      runningCheck = checkManagerRunning(exePath, {
        platform: 'win32',
        execFileSync: makeMock(() => { throw new Error('PowerShell unavailable'); }),
      });
      assert.strictEqual(runningCheck.running, false, 'Writable isolated binary must pass write-probe fallback');

      const readonlyDir = path.join(tmpRoot, 'ReadOnlyInstall');
      fs.mkdirSync(readonlyDir, { recursive: true });
      const readonlyExe = path.join(readonlyDir, 'language_server.exe');
      fs.writeFileSync(readonlyExe, peV1);
      fs.chmodSync(readonlyExe, 0o444);
      try {
        runningCheck = checkManagerRunning(readonlyExe, {
          platform: 'win32',
          execFileSync: makeMock(() => { throw new Error('PowerShell unavailable'); }),
        });
        assert.strictEqual(runningCheck.running, false, 'Read-only write-probe error (EPERM/EACCES) must not be reported as running');
      } finally {
        try { fs.chmodSync(readonlyExe, 0o666); } catch (_) {}
      }
    }

    // Initial status
    let st = getRegionStatus(exePath);
    assert.strictEqual(st.found, true);
    assert.strictEqual(st.state, 'unpatched');
    assert.strictEqual(st.backupExists, false);

    // Active lock blocks region patch without touching the binary; release cleans lock file
    {
      const regionLockPath = exePath + '.agylock';
      const releaseLock = acquireFileLock(regionLockPath);
      assert.throws(() => applyRegionPatch(exePath), /هم‌اکنون/);
      assert.strictEqual(inspectBuffer(fs.readFileSync(exePath)).state, 'unpatched');
      releaseLock();
      assert.strictEqual(fs.existsSync(regionLockPath), false);
    }

    // Apply -> idempotent apply -> restore -> re-apply (no deadlock!)
    let res = applyRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.alreadyPatched, false);
    assert.strictEqual(res.status.state, 'patched');
    assert.strictEqual(res.status.backupExists, true);
    assert.strictEqual(fs.existsSync(exePath + '.agylock'), false, 'Region patch lock must be released after apply');

    res = applyRegionPatch(exePath);
    assert.strictEqual(res.alreadyPatched, true);

    res = restoreRegionPatch(exePath);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.status.state, 'unpatched');
    assert.strictEqual(res.status.backupExists, false, 'Backup must be cleaned up on restore');
    assert.strictEqual(fs.existsSync(exePath + '.agybak'), false);
    assert.strictEqual(fs.existsSync(exePath + '.agylock'), false, 'Region patch lock must be released after restore');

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

    // Root-level layouts:
    //   <install>/language_server.exe + <install>/resources/app.asar
    //   <install>/resources/language_server.exe + <install>/resources/app.asar
    const rootLayoutDir = path.join(tmpRoot, 'RootLayout');
    const rootLayoutResources = path.join(rootLayoutDir, 'resources');
    fs.mkdirSync(rootLayoutResources, { recursive: true });
    const rootLayoutExe = path.join(rootLayoutDir, 'language_server.exe');
    fs.copyFileSync(exePath, rootLayoutExe);
    fs.copyFileSync(dummyAsar, path.join(rootLayoutResources, 'app.asar'));
    assert.strictEqual(resolveManagerPath(rootLayoutDir), rootLayoutExe);
    assert.strictEqual(getRegionStatus(rootLayoutExe).version, '1.0.0', 'Version must resolve from resources/app.asar for root-level language_server.exe');
    const resourcesLayoutExe = path.join(rootLayoutResources, 'language_server.exe');
    fs.copyFileSync(exePath, resourcesLayoutExe);
    assert.strictEqual(getRegionStatus(resourcesLayoutExe).version, '1.0.0', 'Version must resolve from sibling app.asar for resources/language_server.exe');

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

    // Injected DOM helper: scoped MutationObserver updates and shadow-root registry behavior
    {
      const makeShadowRoot = () => {
        const styles = [];
        return {
          styles,
          getElementById(id) { return styles.find(s => s.id === id) || null; },
          appendChild(el) { styles.push(el); return el; },
        };
      };
      const makeHost = () => ({
        nodeType: 1,
        isConnected: true,
        shadowRoot: null,
        querySelectorAll() { return []; },
      });
      const allShadowHosts = [];
      let fullScans = 0;
      const existingShadow = makeShadowRoot();
      const existingHost = makeHost();
      existingShadow.host = existingHost;
      existingHost.shadowRoot = existingShadow;
      allShadowHosts.push(existingHost);

      const documentElement = {
        nodeType: 1,
        shadowRoot: null,
        querySelectorAll(selector) {
          if (selector === '*') {
            fullScans += 1;
            return allShadowHosts.slice();
          }
          return [];
        },
      };
      const fakeDocument = {
        documentElement,
        body: { nodeType: 1 },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        createElement() { return { id: '', textContent: '', tagName: 'STYLE' }; },
      };
      let mutationCallback = null;
      function FakeMutationObserver(cb) {
        mutationCallback = cb;
        this.observe = () => {};
      }
      const timers = [];
      function fakeSetTimeout(cb) {
        timers.push(cb);
        return timers.length;
      }
      function FakeElement() {}
      FakeElement.prototype.attachShadow = function() {
        const sr = makeShadowRoot();
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      };
      const fakeWindow = { Element: FakeElement };
      const runSetup = (cssText) => {
        const fn = new Function('window', 'document', 'MutationObserver', 'setTimeout',
          `${setupConversationDomFn.toString()}\nsetupConversationDomFn(${JSON.stringify(cssText)}, { autoConv: false, autoInput: false });`);
        fn(fakeWindow, fakeDocument, FakeMutationObserver, fakeSetTimeout);
      };

      runSetup('css-one');
      assert.strictEqual(existingShadow.styles.length, 1, 'Initial scan must style discovered shadow roots');
      assert.strictEqual(existingShadow.styles[0].id, '__ag_font_patch__');
      assert.strictEqual(existingShadow.styles[0].textContent, 'css-one');
      assert.strictEqual(fullScans, 1, 'Initial setup scans the DOM once');
      assert.strictEqual(typeof mutationCallback, 'function');

      const hookedHost = makeHost();
      const hookedShadow = FakeElement.prototype.attachShadow.call(hookedHost, { mode: 'open' });
      assert.strictEqual(hookedHost.shadowRoot, hookedShadow);
      assert.strictEqual(hookedShadow.styles.length, 1, 'attachShadow hook must style new shadow roots immediately');
      assert.strictEqual(hookedShadow.styles[0].textContent, 'css-one');
      assert.strictEqual(timers.length, 1, 'attachShadow hook must schedule a deferred style pass');
      timers.shift()();
      assert.strictEqual(hookedShadow.styles.length, 1, 'Deferred attachShadow pass must not duplicate style element');

      const newShadow = makeShadowRoot();
      const newHost = makeHost();
      newShadow.host = newHost;
      newHost.shadowRoot = newShadow;
      allShadowHosts.push(newHost);
      mutationCallback([{ addedNodes: [newHost] }]);
      assert.strictEqual(timers.length, 1);
      timers.shift()();
      assert.strictEqual(newShadow.styles.length, 1, 'Mutation pass must style newly added shadow roots');
      assert.strictEqual(newShadow.styles[0].textContent, 'css-one');
      assert.strictEqual(fullScans, 1, 'Scoped mutation pass must not rescan the entire DOM');

      mutationCallback([{ addedNodes: [] }]);
      timers.shift()();
      assert.strictEqual(fullScans, 1, 'Removal-only mutation must not trigger a full DOM scan');

      runSetup('css-two');
      assert.strictEqual(existingShadow.styles[0].textContent, 'css-two');
      assert.strictEqual(newShadow.styles[0].textContent, 'css-two');
      assert.strictEqual(hookedShadow.styles[0].textContent, 'css-two');
      assert.strictEqual(fullScans, 2, 'Full refresh must update all registered shadow roots');

      existingHost.isConnected = false;
      mutationCallback([{ addedNodes: [] }]);
      assert.strictEqual(timers.length, 1);
      timers.shift()();
      assert.strictEqual(fakeWindow.__agFontShadowRoots__.includes(existingShadow), false, 'Detached shadow roots must be pruned from the registry');
      assert.strictEqual(fakeWindow.__agFontShadowRoots__.includes(newShadow), true, 'Connected shadow roots must remain registered');
      assert.strictEqual(fakeWindow.__agFontShadowRoots__.includes(hookedShadow), true, 'Hook-discovered shadow roots must remain registered while connected');
    }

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

    // 3a2. Top-level main entry backup detection, backup preservation, lock blocking, and metadata backup hash checks
    {
      const topMainSrcDir = path.join(tmpRoot, 'dummy-top-main');
      fs.mkdirSync(topMainSrcDir, { recursive: true });
      fs.writeFileSync(path.join(topMainSrcDir, 'package.json'), JSON.stringify({ name: 'top-main', productName: 'Antigravity', version: '1.0.0' }));
      fs.writeFileSync(path.join(topMainSrcDir, 'electron-main.js'), "'use strict';\nconsole.log('top-level main');\n");
      const topMainResources = path.join(tmpRoot, 'TopMainApp', 'resources');
      fs.mkdirSync(topMainResources, { recursive: true });
      const topMainAsar = path.join(topMainResources, 'app.asar');
      await asar.createPackage(topMainSrcDir, topMainAsar);
      const originalTopAsarHash = sha256File(topMainAsar);

      await applyPatch({ asarPath: topMainAsar, fontsDir: PROJECT_FONTS_DIR });
      const topBackupPath = topMainAsar + '.backup';
      assert.strictEqual(isValidUnpatchedAsarBackup(topBackupPath).valid, true, 'Original top-level-main backup must be valid');
      assert.deepStrictEqual(isValidUnpatchedAsarBackup(topMainAsar), { valid: false, reason: 'already_patched' }, 'Patched top-level main entry must be detected');

      // Simulate a changed patched archive while a valid original backup exists: backup must not be overwritten
      const originalBackupHash = sha256File(topBackupPath);
      fs.appendFileSync(topMainAsar, Buffer.from('\n'));
      const preserveLogs = [];
      await applyPatch({ asarPath: topMainAsar, fontsDir: PROJECT_FONTS_DIR, onLog: (msg) => preserveLogs.push(msg) });
      assert.strictEqual(sha256File(topBackupPath), originalBackupHash, 'Re-applying over patched app.asar must preserve the valid unpatched backup');
      assert(preserveLogs.some(line => line.includes('keeping existing valid backup')), 'Backup preservation must be logged');
      assert.strictEqual(fs.existsSync(topMainAsar + '.agylock'), false, 'applyPatch lock must be released');

      // Active lock blocks font patch before modifying files
      const releaseFontLock = acquireFileLock(topMainAsar + '.agylock');
      await assert.rejects(() => applyPatch({ asarPath: topMainAsar, fontsDir: PROJECT_FONTS_DIR }), /هم‌اکنون/);
      releaseFontLock();

      assert.strictEqual(restorePatch({ asarPath: topMainAsar }).success, true);
      assert.strictEqual(sha256File(topMainAsar), originalTopAsarHash, 'Restored archive must match the original backup bytes');
      assert.strictEqual(fs.existsSync(topMainAsar + '.agylock'), false, 'restorePatch lock must be released');

      // restorePatch must reject a structurally valid but hash-mismatched backup when metadata records backupAsarHash
      const hashGuardResources = path.join(tmpRoot, 'HashGuardApp', 'resources');
      fs.mkdirSync(hashGuardResources, { recursive: true });
      const hashGuardAsar = path.join(hashGuardResources, 'app.asar');
      await asar.createPackage(srcAppDir, hashGuardAsar);
      await applyPatch({ asarPath: hashGuardAsar, fontsDir: PROJECT_FONTS_DIR });
      const altSrcDir = path.join(tmpRoot, 'dummy-alt-backup');
      fs.mkdirSync(path.join(altSrcDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(altSrcDir, 'package.json'), JSON.stringify({ name: 'dummy', version: '1.0.1' }));
      fs.writeFileSync(path.join(altSrcDir, 'dist', 'main.js'), "'use strict';\nconsole.log('different unpatched backup');\n");
      const altAsar = path.join(tmpRoot, 'alt-unpatched.asar');
      await asar.createPackage(altSrcDir, altAsar);
      fs.copyFileSync(altAsar, hashGuardAsar + '.backup');
      assert.strictEqual(isValidUnpatchedAsarBackup(hashGuardAsar + '.backup').valid, true);
      assert.throws(() => restorePatch({ asarPath: hashGuardAsar }), /متادیتا/, 'restorePatch must verify backupAsarHash from metadata');
      assert.strictEqual(fs.existsSync(hashGuardAsar + '.agylock'), false, 'restorePatch lock must be released after failed hash check');
    }

    // 3b. Registry discovery for findAsarPath + backup safety guards on restorePatch + semver tag sorting
    const customInstallRoot = path.join(tmpRoot, 'CustomAntigravity');
    const customResources = path.join(customInstallRoot, 'resources');
    fs.mkdirSync(customResources, { recursive: true });
    const customAsar = path.join(customResources, 'app.asar');
    await asar.createPackage(srcAppDir, customAsar);

    // 3c. findAsarPath custom-path validation, quote stripping, and %ENV% expansion
    {
      assert.strictEqual(resolveAsarCandidate(customAsar), customAsar);
      assert.strictEqual(resolveAsarCandidate(`"${customAsar}"`), customAsar);
      assert.strictEqual(findAsarPath(`"${customAsar}"`, { env: {} }), customAsar);
      const notAsarFile = path.join(tmpRoot, 'not-an-asar.txt');
      fs.writeFileSync(notAsarFile, 'not an asar archive');
      assert.strictEqual(resolveAsarCandidate(notAsarFile), null, 'Non-.asar file must be rejected');
      assert.strictEqual(findAsarPath(notAsarFile), null, 'Custom path must reject non-.asar files');
      const envInstallResources = path.join(tmpRoot, 'EnvAntigravity', 'resources');
      fs.mkdirSync(envInstallResources, { recursive: true });
      const envAsar = path.join(envInstallResources, 'app.asar');
      await asar.createPackage(srcAppDir, envAsar);
      const viaEnv = findAsarPath(null, {
        platform: 'linux',
        env: { HOME: path.join(tmpRoot, 'no-home'), ANTIGRAVITY_ASAR: '%custom_asar%', custom_asar: envAsar },
        includeRegistry: false,
      });
      assert.strictEqual(viaEnv, envAsar, 'ANTIGRAVITY_ASAR must support case-insensitive %ENV% expansion');
    }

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

    // 3d. Missing metadata recovery, backup refresh after update, and unpatched-archive restore guard
    {
      const refreshResources = path.join(tmpRoot, 'RefreshBackupApp', 'resources');
      fs.mkdirSync(refreshResources, { recursive: true });
      const refreshAsar = path.join(refreshResources, 'app.asar');
      await asar.createPackage(srcAppDir, refreshAsar);
      await applyPatch({ asarPath: refreshAsar, fontsDir: PROJECT_FONTS_DIR });
      const refreshPaths = getPaths(refreshAsar);
      assert.strictEqual(fs.existsSync(refreshPaths.backupPath), true, 'Initial patch must create a backup');
      fs.rmSync(refreshPaths.metaPath, { force: true });

      // Simulate an Antigravity update replacing app.asar while patch metadata is missing
      await asar.createPackage(updatedSrcDir, refreshAsar);
      const updatedV2Hash = sha256File(refreshAsar);
      await applyPatch({ asarPath: refreshAsar, fontsDir: PROJECT_FONTS_DIR });
      assert.strictEqual(sha256File(refreshPaths.backupPath), updatedV2Hash, 'Backup must refresh to the updated app.asar when metadata is missing');
      assert.strictEqual(restorePatch({ asarPath: refreshAsar }).success, true);
      assert.strictEqual(sha256File(refreshAsar), updatedV2Hash, 'Restore must return the refreshed v2 backup');

      // A valid backup must never overwrite an unpatched current app.asar
      fs.copyFileSync(refreshAsar, refreshPaths.backupPath);
      assert.strictEqual(isValidUnpatchedAsarBackup(refreshPaths.backupPath).valid, true);
      assert.throws(
        () => restorePatch({ asarPath: refreshAsar }),
        /نشانهٔ پچ فعال را ندارد/,
        'restorePatch must refuse restoring when current app.asar is not patched'
      );
      assert.strictEqual(fs.existsSync(refreshPaths.backupPath), true, 'Rejected restore must keep the backup untouched');
    }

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
      assert(pageRes.raw.includes('<style id="guiFontFaces">'), 'GUI font-face CSS must live in its own refreshable style element');
      assert(pageRes.raw.includes('function updateGuiFontFaces'), 'Client must update injected GUI font faces dynamically');
      assert(pageRes.raw.includes('پچ فعال ('), 'Active patch badge text must be present');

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
      assert(typeof statusAfterPatch.json.fontFaces === 'string' && statusAfterPatch.json.fontFaces.includes('@font-face'), '/api/status must include GUI font-face CSS');
      assert(statusAfterPatch.json.fontFaces.includes('Vazirmatn'), 'GUI font-face CSS must include bundled fonts');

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
      assert.strictEqual(syncRegionRes.json.asarSynced, true);
      assert(syncRegionRes.json.patchStatus && syncRegionRes.json.patchStatus.asarPath === customAsar, 'POST /api/region/path must return refreshed patch status for the synced app.asar');
      assert(typeof syncRegionRes.json.patchStatus.fontFaces === 'string' && syncRegionRes.json.patchStatus.fontFaces.includes('@font-face'));
      const syncedStatusRes = await httpRequest(port, 'GET', '/api/status');
      assert.strictEqual(syncedStatusRes.json.asarPath, customAsar, 'POST /api/region/path must sync currentAsarPath');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    // 4b. Dynamic GUI font-face refresh when a new font family is added to fonts/ while GUI is running
    {
      const dynamicFontsDir = path.join(tmpRoot, 'dynamic-fonts');
      const copyOneFont = (family) => {
        const destDir = path.join(dynamicFontsDir, family);
        fs.mkdirSync(destDir, { recursive: true });
        const sourceDir = path.join(PROJECT_FONTS_DIR, family);
        const fontFile = fs.readdirSync(sourceDir).find(name => /\.(ttf|otf)$/i.test(name));
        assert(fontFile, `Expected bundled font file in ${family}`);
        fs.copyFileSync(path.join(sourceDir, fontFile), path.join(destDir, fontFile));
      };
      copyOneFont('Vazirmatn');
      const dynamicServer = createAppServer({ initialAsarPath: dummyAsar, initialManagerPath: exePath, fontsDir: dynamicFontsDir });
      await new Promise(resolve => dynamicServer.listen(0, '127.0.0.1', resolve));
      const dynamicPort = dynamicServer.address().port;
      try {
        const beforeAdd = await httpRequest(dynamicPort, 'GET', '/api/status');
        assert.strictEqual(beforeAdd.status, 200);
        assert(beforeAdd.json.fontFaces.includes("font-family: 'Vazirmatn'"), 'Initial dynamic status must include Vazirmatn font faces');
        assert(!beforeAdd.json.fontFaces.includes("font-family: 'Mikhak'"), 'Mikhak must not be present before adding it');

        copyOneFont('Mikhak');
        const afterAdd = await httpRequest(dynamicPort, 'GET', '/api/status');
        assert.strictEqual(afterAdd.status, 200);
        assert(afterAdd.json.fontFaces.includes("font-family: 'Mikhak'"), 'Status response must include newly added font faces');
        assert(Array.isArray(afterAdd.json.fonts) && afterAdd.json.fonts.includes('Mikhak'), 'Status font list must include newly added family');
      } finally {
        await new Promise(resolve => dynamicServer.close(resolve));
      }
    }

    // 4c. Hardening regression tests (runtime sanitizers, atomic replace, safe npx, rollback, ASAR bounds, registry fallback, redirects, HTTP routes)
    {
      // Runtime sanitizers extracted directly from generated Electron injection code
      const weightMatch = injectedCode.match(/function sanitizeRuntimeWeight\([\s\S]*?\n    \}/);
      const rtlMatch = injectedCode.match(/function sanitizeRuntimeRtl\([\s\S]*?\n    \}/);
      assert(weightMatch && rtlMatch, 'Generated injection code must define sanitizeRuntimeWeight and sanitizeRuntimeRtl');
      const sanitizers = new Function(`${weightMatch[0]}\n${rtlMatch[0]}\nreturn { sanitizeRuntimeWeight, sanitizeRuntimeRtl };`)();
      assert.strictEqual(sanitizers.sanitizeRuntimeWeight('semibold', 400), 600);
      assert.strictEqual(sanitizers.sanitizeRuntimeWeight('BOLD', 400), 700);
      assert.strictEqual(sanitizers.sanitizeRuntimeWeight(550, 400), 600);
      assert.strictEqual(sanitizers.sanitizeRuntimeWeight('invalid', 400), 400);
      assert.strictEqual(sanitizers.sanitizeRuntimeWeight(50, 400), 400);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('auto', false), 'auto');
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('smart', false), 'auto');
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('rtl', false), true);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('true', false), true);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('1', false), true);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('false', true), false);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('off', true), false);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('ltr', true), false);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('0', true), false);
      assert.strictEqual(sanitizers.sanitizeRuntimeRtl('unknown', 'auto'), 'auto');

      // CSS escaping & token-aware icon exclusion
      const escapedFace = buildFontFaceCSS([{ family: "Bad'</style>", file: 'Bad/font.ttf', format: 'truetype', weight: 400 }], '/fonts/');
      assert(!escapedFace.includes('</style>'), 'buildFontFaceCSS must escape </style> sequences');
      assert(escapedFace.includes("\\'"), 'buildFontFaceCSS must escape single quotes');
      assert(!cssOut.includes(':not([class*="icon"])'), 'Icon exclusion must not match arbitrary substrings like favicon');
      assert(cssOut.includes(':not([class*="codicon"])') && cssOut.includes(':not([class^="icon-"])') && cssOut.includes(':not([class*="-icon "])') && cssOut.includes(':not([class*="material-icon"])'));

      // replaceFileSafely must preserve existing target file when direct and fallback replacements fail
      const rfDir = path.join(tmpRoot, 'replace-safe');
      fs.mkdirSync(rfDir, { recursive: true });
      const rfSrc = path.join(rfDir, 'src.tmp');
      const rfDst = path.join(rfDir, 'app.asar');
      fs.writeFileSync(rfSrc, 'NEW-CONTENT');
      fs.writeFileSync(rfDst, 'OLD-CONTENT');
      let directAttempts = 0;
      assert.throws(() => replaceFileSafely(rfSrc, rfDst, {
        renameSync(from, to) {
          if (from === rfSrc && to === rfDst) {
            directAttempts += 1;
            const err = new Error('Simulated rename failure');
            err.code = 'EPERM';
            throw err;
          }
          fs.renameSync(from, to);
        },
        copyFileSync() {
          throw new Error('Simulated copy failure');
        },
      }), /Simulated copy failure/);
      assert(directAttempts >= 2);
      assert.strictEqual(fs.readFileSync(rfDst, 'utf8'), 'OLD-CONTENT', 'Original target file must be rolled back when replacement fails');

      // replaceFileSafely succeeds via .prev fallback when direct rename throws once
      let firstDirect = true;
      replaceFileSafely(rfSrc, rfDst, {
        renameSync(from, to) {
          if (firstDirect && from === rfSrc && to === rfDst) {
            firstDirect = false;
            const err = new Error('Simulated Windows EEXIST');
            err.code = 'EEXIST';
            throw err;
          }
          fs.renameSync(from, to);
        },
      });
      assert.strictEqual(fs.readFileSync(rfDst, 'utf8'), 'NEW-CONTENT');
      assert.strictEqual(fs.readdirSync(rfDir).some(name => name.includes('.prev-')), false, '.prev file must be cleaned up');

      // replaceFileSafely must not fail in !targetExists branch if copy succeeded and temp cleanup fails
      const rfNewSrc = path.join(rfDir, 'src-new.tmp');
      fs.writeFileSync(rfNewSrc, 'NEW-CONTENT');
      const rfNewTarget = path.join(rfDir, 'new-target.asar');
      replaceFileSafely(rfNewSrc, rfNewTarget, {
        renameSync() { const err = new Error('EXDEV'); err.code = 'EXDEV'; throw err; },
        rmSync() { throw new Error('Simulated temp cleanup failure'); },
      });
      assert.strictEqual(fs.readFileSync(rfNewTarget, 'utf8'), 'NEW-CONTENT');

      // runAsarCommand must never invoke shell: true
      let capturedSpawn = null;
      await runAsarCommand('extract', 'C:\\a & b\\app.asar', 'C:\\out', 'pipe', {
        loadAsar() { const e = new Error('missing'); e.code = 'MODULE_NOT_FOUND'; throw e; },
        npxCli: 'C:\\fake\\npx-cli.js',
        spawnAsync: async (cmd, args, opts) => { capturedSpawn = { cmd, args, opts }; },
      });
      assert.strictEqual(capturedSpawn.cmd, process.execPath);
      assert.strictEqual(capturedSpawn.opts.shell, false);
      assert.strictEqual(capturedSpawn.args[4], 'C:\\a & b\\app.asar');

      await assert.rejects(
        () => runAsarCommand('extract', 'a.asar', 'out', 'pipe', {
          loadAsar() { const e = new Error('missing'); e.code = 'MODULE_NOT_FOUND'; throw e; },
          npxCli: null,
          platform: 'win32',
        }),
        /npm install/
      );

      let posixSpawn = null;
      await runAsarCommand('pack', '/tmp/src', '/tmp/out.asar', 'pipe', {
        loadAsar() { const e = new Error('missing'); e.code = 'MODULE_NOT_FOUND'; throw e; },
        npxCli: null,
        platform: 'linux',
        spawnAsync: async (cmd, args, opts) => { posixSpawn = { cmd, args, opts }; },
      });
      assert.strictEqual(posixSpawn.cmd, 'npx');
      assert.strictEqual(posixSpawn.opts.shell, false);

      // Empty ASAR archive must be rejected by isValidUnpatchedAsarBackup
      const emptyAsarDir = path.join(tmpRoot, 'empty-asar-src');
      fs.mkdirSync(emptyAsarDir, { recursive: true });
      const emptyAsarPath = path.join(tmpRoot, 'empty.asar');
      await asar.createPackage(emptyAsarDir, emptyAsarPath);
      assert.deepStrictEqual(isValidUnpatchedAsarBackup(emptyAsarPath), { valid: false, reason: 'missing_main' });

      // Corrupt ASAR passed to applyPatch must leave no backup, font-config.json, or copied fonts
      const corruptResources = path.join(tmpRoot, 'CorruptApp', 'resources');
      fs.mkdirSync(corruptResources, { recursive: true });
      const corruptAsar = path.join(corruptResources, 'app.asar');
      fs.writeFileSync(corruptAsar, 'not-a-valid-asar');
      await assert.rejects(() => applyPatch({ asarPath: corruptAsar, fontsDir: PROJECT_FONTS_DIR }));
      const corruptPaths = getPaths(corruptAsar);
      assert.strictEqual(fs.existsSync(corruptPaths.backupPath), false, 'Failed patch on corrupt ASAR must not create backup');
      assert.strictEqual(fs.existsSync(corruptPaths.configPath), false, 'Failed patch on corrupt ASAR must not write font-config.json');
      assert.strictEqual(fs.existsSync(corruptPaths.targetFontsDir), false, 'Failed patch on corrupt ASAR must not copy fonts');

      // If writing metadata fails after app.asar was already replaced, the new unpatched backup must NOT be deleted
      const metaFailResources = path.join(tmpRoot, 'MetaFailApp', 'resources');
      fs.mkdirSync(metaFailResources, { recursive: true });
      const metaFailAsar = path.join(metaFailResources, 'app.asar');
      await asar.createPackage(srcAppDir, metaFailAsar);
      const metaFailOrigHash = sha256File(metaFailAsar);
      const metaFailPaths = getPaths(metaFailAsar);
      fs.mkdirSync(metaFailPaths.metaPath, { recursive: true }); // force writeFileAtomically(metaPath) failure
      await assert.rejects(() => applyPatch({ asarPath: metaFailAsar, fontsDir: PROJECT_FONTS_DIR }));
      assert.strictEqual(fs.existsSync(metaFailPaths.backupPath), true, 'Backup must be preserved when metadata write fails after app.asar replacement');
      assert.strictEqual(sha256File(metaFailPaths.backupPath), metaFailOrigHash, 'Preserved backup must still match original unpatched app.asar');
      assert.strictEqual(fs.readdirSync(metaFailResources).some(name => name.includes('.tmp-') || name.includes('.prev-')), false, 'Temp staging files/dirs must be cleaned up');

      // readAsarEntry must reject out-of-bounds node.size cleanly without allocating huge buffers
      const badHeaderJson = Buffer.from(JSON.stringify({
        files: {
          'package.json': { size: 2000000000, offset: '0' },
        },
      }), 'utf8');
      const padLen = (4 - (badHeaderJson.length % 4)) % 4;
      const pickleLen = 4 + badHeaderJson.length + padLen;
      const headerPickle = Buffer.alloc(4 + pickleLen);
      headerPickle.writeUInt32LE(pickleLen, 0);
      headerPickle.writeUInt32LE(badHeaderJson.length, 4);
      badHeaderJson.copy(headerPickle, 8);
      const sizePickle = Buffer.alloc(8);
      sizePickle.writeUInt32LE(4, 0);
      sizePickle.writeUInt32LE(headerPickle.length, 4);
      const badBoundsAsar = path.join(tmpRoot, 'bad-bounds.asar');
      fs.writeFileSync(badBoundsAsar, Buffer.concat([sizePickle, headerPickle, Buffer.from('tiny')]));
      assert.strictEqual(readAsarEntry(badBoundsAsar, 'package.json'), null, 'Out-of-bounds ASAR entry size must return null');

      // findRegistryInstallRoots must fall back to reg.exe when PowerShell returns non-JSON error text
      let sawFallback = false;
      const fallbackRoots = findRegistryInstallRoots({
        platform: 'win32',
        execFileSync: (cmd) => {
          if (cmd === 'powershell.exe') return 'WARNING: Profile failed to load';
          sawFallback = true;
          return [
            'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Antigravity',
            '    DisplayName    REG_SZ    Antigravity',
            '    InstallLocation    REG_SZ    C:\\Fallback\\Antigravity',
          ].join('\r\n');
        },
      });
      assert.strictEqual(sawFallback, true, 'Non-JSON PowerShell output must fall back to reg.exe');
      assert(fallbackRoots.includes('C:\\Fallback\\Antigravity'));

      // compareVersionStrings must respect SemVer prerelease ordering
      assert(compareVersionStrings('1.10.0-beta.1', '1.10.0') < 0);
      assert(compareVersionStrings('1.10.0-beta.1', '1.10.0-rc.1') < 0);
      assert(compareVersionStrings('1.10.0-beta.2', '1.10.0-beta.10') < 0);
      assert.strictEqual(compareVersionStrings('1.10.0', '1.10.0'), 0);

      // fetchHttpsJson redirect handling (302 HTTPS follow, HTTP downgrade block, loop block)
      const { EventEmitter } = require('events');
      const mockGet = (routes) => (targetUrl, _opts, cb) => {
        const req = new EventEmitter();
        req.destroy = (err) => req.emit('error', err);
        process.nextTick(() => {
          const entry = routes[targetUrl];
          const res = new EventEmitter();
          res.statusCode = entry.statusCode;
          res.headers = entry.headers || {};
          res.resume = () => {};
          cb(res);
          if (entry.body !== undefined) res.emit('data', Buffer.from(entry.body));
          res.emit('end');
        });
        return req;
      };
      const redirRes = await fetchHttpsJson('https://example.test/old', 2000, {
        httpGet: mockGet({
          'https://example.test/old': { statusCode: 302, headers: { location: '/new' } },
          'https://example.test/new': { statusCode: 200, body: '{"tag_name":"v2.0.0"}' },
        }),
      });
      assert.strictEqual(redirRes.statusCode, 200);
      assert.strictEqual(redirRes.json.tag_name, 'v2.0.0');

      await assert.rejects(() => fetchHttpsJson('https://example.test/downgrade', 2000, {
        httpGet: mockGet({
          'https://example.test/downgrade': { statusCode: 301, headers: { location: 'http://example.test/insecure' } },
        }),
      }), /Only HTTPS/);

      await assert.rejects(() => fetchHttpsJson('https://example.test/loop-a', 2000, {
        httpGet: mockGet({
          'https://example.test/loop-a': { statusCode: 302, headers: { location: 'https://example.test/loop-b' } },
          'https://example.test/loop-b': { statusCode: 302, headers: { location: 'https://example.test/loop-a' } },
        }),
      }), /Redirect loop/);

      // findAsarPath picks highest Antigravity version across multiple installs on Windows
      const multiRoot = path.join(tmpRoot, 'MultiInstall');
      const v1Dir = path.join(multiRoot, 'Antigravity-Old', 'resources');
      const v2Dir = path.join(multiRoot, 'Antigravity-New', 'resources');
      fs.mkdirSync(v1Dir, { recursive: true });
      fs.mkdirSync(v2Dir, { recursive: true });
      const v1Asar = path.join(v1Dir, 'app.asar');
      const v2Asar = path.join(v2Dir, 'app.asar');
      await asar.createPackage(srcAppDir, v1Asar);
      await asar.createPackage(updatedSrcDir, v2Asar);
      const bestAsar = findAsarPath(null, {
        platform: 'win32',
        env: { LOCALAPPDATA: path.join(tmpRoot, 'no-local'), PROGRAMFILES: multiRoot, PATH: '' },
        includeRegistry: false,
      });
      assert.strictEqual(bestAsar, v2Asar, 'findAsarPath must select the highest-version Antigravity install');

      // checkAntigravityRunning filters by ExecutablePath and treats EPERM read-only as not running
      const agExe = path.resolve(path.dirname(v2Asar), '..', 'Antigravity.exe');
      const agTasklist = '"Antigravity.exe","7788","Console","1","20,000 K"\r\n';
      const filteredOut = checkAntigravityRunning(v2Asar, {
        platform: 'win32',
        existsSync: () => true,
        execFileSync: (cmd) => cmd === 'tasklist'
          ? agTasklist
          : JSON.stringify({ ProcessId: 7788, ExecutablePath: 'C:\\Other\\Antigravity.exe' }),
      });
      assert.strictEqual(filteredOut.running, false, 'checkAntigravityRunning must ignore another installation PID');
      const matchedOut = checkAntigravityRunning(v2Asar, {
        platform: 'win32',
        existsSync: () => true,
        execFileSync: (cmd) => cmd === 'tasklist'
          ? agTasklist
          : JSON.stringify({ ProcessId: 7788, ExecutablePath: agExe }),
      });
      assert.strictEqual(matchedOut.running, true);
      assert.deepStrictEqual(matchedOut.pids, [7788]);
      const epermProbe = checkAntigravityRunning(v2Asar, {
        platform: 'win32',
        existsSync: () => true,
        execFileSync: (cmd) => {
          if (cmd === 'tasklist') return agTasklist;
          throw new Error('PS unavailable');
        },
        openSync: () => { const err = new Error('readonly'); err.code = 'EPERM'; throw err; },
      });
      assert.strictEqual(epermProbe.running, false, 'EPERM write-probe must not be treated as running');
      const ebusyProbe = checkAntigravityRunning(v2Asar, {
        platform: 'win32',
        existsSync: () => true,
        execFileSync: (cmd) => {
          if (cmd === 'tasklist') return agTasklist;
          throw new Error('PS unavailable');
        },
        openSync: () => { const err = new Error('busy'); err.code = 'EBUSY'; throw err; },
      });
      assert.strictEqual(ebusyProbe.running, true, 'EBUSY write-probe must be treated as running');

      // Additional HTTP endpoint coverage: /fonts/ traversal, /api/asar, /api/install-asar, /api/open-fonts, /api/check-update, /api/region/path (asarSynced: false), 409 when running, /api/save skip sync while running
      let openedFolder = null;
      let runningFlag = false;
      const standaloneBinDir = path.join(tmpRoot, 'StandaloneBin');
      fs.mkdirSync(standaloneBinDir, { recursive: true });
      const standaloneExe = path.join(standaloneBinDir, 'language_server.exe');
      fs.writeFileSync(standaloneExe, peV1);

      const extraServer = createAppServer({
        initialAsarPath: v2Asar,
        initialManagerPath: exePath,
        checkUpdateFn: async () => ({ status: 'up_to_date', currentVersion: '1.11.0' }),
        installAsarFn: async () => ({ installed: true }),
        checkAntigravityRunningFn: () => ({ running: runningFlag, pids: runningFlag ? [999] : [] }),
        openFolderFn: async (dir) => { openedFolder = dir; },
      });
      await new Promise(resolve => extraServer.listen(0, '127.0.0.1', resolve));
      const extraPort = extraServer.address().port;
      const extraHeaders = { Origin: `http://127.0.0.1:${extraPort}`, 'Sec-Fetch-Site': 'same-origin' };
      try {
        const htmlCheck = await httpRequest(extraPort, 'GET', '/');
        assert(htmlCheck.raw.includes("selectedChatRtl === false ? 'flex-end' : 'flex-start'"));
        assert(htmlCheck.raw.includes('if (res.asarSynced && res.patchStatus) applyLoadedData(res.patchStatus);'));
        assert(htmlCheck.raw.includes('function escapeCssFontName('));

        const validFont = await httpRequest(extraPort, 'GET', '/fonts/Vazirmatn/Vazirmatn-Regular.ttf');
        assert.strictEqual(validFont.status, 200);
        const trav1 = await httpRequest(extraPort, 'GET', '/fonts/../package.json');
        assert(trav1.status === 403 || trav1.status === 404);
        const trav2 = await httpRequest(extraPort, 'GET', '/fonts/%2e%2e%2fpackage.json');
        assert.strictEqual(trav2.status, 403);

        const updRes = await httpRequest(extraPort, 'GET', '/api/check-update');
        assert.strictEqual(updRes.status, 200);
        assert.strictEqual(updRes.json.status, 'up_to_date');

        const installRes = await httpRequest(extraPort, 'POST', '/api/install-asar', {}, extraHeaders);
        assert.strictEqual(installRes.status, 200);
        assert.strictEqual(installRes.json.success, true);

        const openRes = await httpRequest(extraPort, 'POST', '/api/open-fonts', {}, extraHeaders);
        assert.strictEqual(openRes.status, 200);
        assert.strictEqual(openedFolder, path.resolve(PROJECT_FONTS_DIR));

        const badAsarRes = await httpRequest(extraPort, 'POST', '/api/asar', { asarPath: path.join(tmpRoot, 'missing.asar') }, extraHeaders);
        assert.strictEqual(badAsarRes.status, 404);
        const okAsarRes = await httpRequest(extraPort, 'POST', '/api/asar', { asarPath: v1Asar }, extraHeaders);
        assert.strictEqual(okAsarRes.status, 200);
        assert.strictEqual(okAsarRes.json.status.asarPath, v1Asar);

        // Region path without sibling app.asar must report asarSynced: false and keep currentAsarPath unchanged
        const unsyncedRegion = await httpRequest(extraPort, 'POST', '/api/region/path', { managerPath: standaloneExe }, extraHeaders);
        assert.strictEqual(unsyncedRegion.status, 200);
        assert.strictEqual(unsyncedRegion.json.asarSynced, false);
        assert.strictEqual(unsyncedRegion.json.patchStatus.asarPath, v1Asar);

        // Patch v1Asar cleanly, then simulate Antigravity running -> 409 on patch/restore and fontsSynced: false on save
        const okPatch = await httpRequest(extraPort, 'POST', '/api/patch', { uiFont: 'Vazirmatn', uiFontSize: '15px' }, extraHeaders);
        assert.strictEqual(okPatch.status, 200);
        runningFlag = true;
        const patch409 = await httpRequest(extraPort, 'POST', '/api/patch', { uiFont: 'Vazirmatn' }, extraHeaders);
        assert.strictEqual(patch409.status, 409);
        const restore409 = await httpRequest(extraPort, 'POST', '/api/restore', {}, extraHeaders);
        assert.strictEqual(restore409.status, 409);
        const v1TargetFonts = getPaths(v1Asar).targetFontsDir;
        fs.rmSync(v1TargetFonts, { recursive: true, force: true });
        const saveWhileRunning = await httpRequest(extraPort, 'POST', '/api/save', { uiFontSize: '16px' }, extraHeaders);
        assert.strictEqual(saveWhileRunning.status, 200);
        assert.strictEqual(saveWhileRunning.json.fontsSynced, false);
        assert.strictEqual(fs.existsSync(v1TargetFonts), false, 'POST /api/save must not rewrite fonts while Antigravity is running');
      } finally {
        await new Promise(resolve => extraServer.close(resolve));
      }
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
      assert(regRestoreOut.includes('restored successfully'), 'CLI --region-restore output');
      const regPatchOut = execFileSync(process.execPath, [cliPath, '--region-patch', '--region-path', exePath], { encoding: 'utf8' });
      assert(regPatchOut.includes('Region patch'), 'CLI --region-patch output');

      // CLI --save-only must sync fonts to resources when the target app.asar is already patched
      const cliResources = path.join(tmpRoot, 'CliInstall', 'resources');
      fs.mkdirSync(cliResources, { recursive: true });
      const cliAsar = path.join(cliResources, 'app.asar');
      await asar.createPackage(srcAppDir, cliAsar);
      await applyPatch({ asarPath: cliAsar, fontsDir: PROJECT_FONTS_DIR });
      const cliTargetFonts = path.join(cliResources, 'antigravity-fonts');
      fs.rmSync(cliTargetFonts, { recursive: true, force: true });
      assert.strictEqual(fs.existsSync(cliTargetFonts), false);

      const cliStatusPatchedOut = execFileSync(process.execPath, [cliPath, '--status', '--asar', cliAsar], { encoding: 'utf8' });
      assert(cliStatusPatchedOut.includes('Active (tool v'), 'CLI status must label the patcher tool version accurately');
      assert(!cliStatusPatchedOut.includes('app v'), 'CLI status must not mislabel the tool version as the Antigravity app version');

      const saveOnlyOut = execFileSync(
        process.execPath,
        [cliPath, '--asar', cliAsar, '--save-only', '--font', 'Mikhak', '--weight', '600', '--size', '18'],
        { encoding: 'utf8' }
      );
      assert(saveOnlyOut.includes('font files to Antigravity resources'), 'CLI --save-only must report font synchronization');
      assert.strictEqual(fs.existsSync(cliTargetFonts), true, 'CLI --save-only must recreate resources/antigravity-fonts when patched');
      assert.strictEqual(scanLocalFonts(cliTargetFonts).length, scanLocalFonts(PROJECT_FONTS_DIR).length, 'CLI --save-only must copy all bundled fonts');
      const cliSavedConfig = JSON.parse(fs.readFileSync(path.join(cliResources, 'font-config.json'), 'utf8'));
      assert.strictEqual(cliSavedConfig.uiFont, 'Mikhak');
      assert.strictEqual(cliSavedConfig.uiFontWeight, 600);
      assert.strictEqual(cliSavedConfig.uiFontSize, '18px');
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
