const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PROJECT_ROOT, expandEnvVars, parseSemver, compareSemver } = require('./constants');
const { findRegistryInstallRoots, readAsarEntry } = require('./region-patcher');

function resolveAsarCandidate(candidatePath, env = process.env) {
  if (!candidatePath || !String(candidatePath).trim()) return null;
  const unquoted = String(candidatePath).trim().replace(/^"(.*)"$/s, '$1').trim();
  if (!unquoted) return null;
  const expanded = expandEnvVars(unquoted, env);
  if (/%[^%]+%/.test(expanded)) return null;
  const resolved = path.resolve(expanded);
  try {
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      return path.basename(resolved).toLowerCase() === 'app.asar' || resolved.toLowerCase().endsWith('.asar')
        ? resolved
        : null;
    }
    if (stat.isDirectory()) {
      const direct = path.join(resolved, 'app.asar');
      if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
      const nested = path.join(resolved, 'resources', 'app.asar');
      if (fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested;
    }
  } catch (e) {}
  return null;
}

function readAppVersionFromAsar(asarPath) {
  try {
    const raw = readAsarEntry(asarPath, 'package.json');
    if (!raw) return null;
    const metadata = JSON.parse(raw.toString('utf8'));
    const productName = `${metadata.productName || ''} ${metadata.name || ''}`;
    const candidate = String(metadata.version || '').trim();
    if (/antigravity/i.test(productName) && parseSemver(candidate)) {
      return candidate;
    }
  } catch (e) {}
  return null;
}

function pickBestAsarCandidate(candidatePaths, platform = process.platform) {
  const unique = Array.from(new Map(
    candidatePaths.map(p => [platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p), path.resolve(p)])
  ).values());
  if (unique.length <= 1) return unique[0] || null;
  unique.sort((a, b) => {
    const verA = readAppVersionFromAsar(a);
    const verB = readAppVersionFromAsar(b);
    if (verA && verB) {
      const diff = compareSemver(verB, verA);
      if (diff !== 0) return diff;
    } else if (verA || verB) {
      return verB ? 1 : -1;
    }
    try {
      return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
    } catch (e) {
      return 0;
    }
  });
  return unique[0] || null;
}

/**
 * Resolve Antigravity's app.asar path from an optional override, standard defaults,
 * environment variables, or Windows uninstall registry entries.
 */
function findAsarPath(customPath, options = {}) {
  const env = options.env || process.env;
  const explicitCustom = typeof customPath === 'string' && customPath.trim() ? customPath.trim() : '';
  if (explicitCustom) {
    return resolveAsarCandidate(explicitCustom, env);
  }
  const envAsar = typeof env.ANTIGRAVITY_ASAR === 'string' ? env.ANTIGRAVITY_ASAR.trim() : '';
  if (envAsar) {
    const resolvedEnvAsar = resolveAsarCandidate(envAsar, env);
    if (resolvedEnvAsar) return resolvedEnvAsar;
  }

  const platform = options.platform || os.platform();
  let candidates = [];

  if (platform === 'win32') {
    for (const explicitEnvDir of [env.ANTIGRAVITY_PATH, env.ANTIGRAVITY_INSTALL_PATH].filter(Boolean)) {
      const hit = resolveAsarCandidate(explicitEnvDir, env);
      if (hit) return hit;
    }

    const localAppData = env.LOCALAPPDATA || '';
    const discovered = [];
    const addHit = (cand) => {
      const hit = resolveAsarCandidate(cand, env);
      if (hit) discovered.push(hit);
    };

    candidates = [
      path.join(localAppData, 'Programs', 'antigravity', 'resources', 'app.asar'),
      path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app.asar'),
      'C:\\Program Files\\Antigravity\\resources\\app.asar',
      'C:\\Program Files (x86)\\Antigravity\\resources\\app.asar',
    ].filter(Boolean);

    for (const cand of candidates) addHit(cand);

    if (options.includeRegistry !== false) {
      const regRoots = findRegistryInstallRoots({ platform, execFileSync: options.execFileSync, env });
      for (const root of regRoots) addHit(root);
    }

    const scanRoots = [
      path.join(localAppData, 'Programs'),
      env.PROGRAMFILES,
      env['PROGRAMFILES(X86)'],
      env.PROGRAMDATA,
      env.APPDATA,
    ].filter(Boolean);

    for (const scanRoot of scanRoots) {
      try {
        for (const name of fs.readdirSync(scanRoot)) {
          if (!name.toLowerCase().includes('antigravity')) continue;
          addHit(path.join(scanRoot, name));
        }
      } catch (e) {}
    }

    for (const entry of (env.PATH || '').split(path.delimiter)) {
      const dir = entry.trim().replace(/^"|"$/g, '');
      if (!dir) continue;
      const hit = resolveAsarCandidate(dir, env) || resolveAsarCandidate(path.dirname(dir), env);
      if (hit) discovered.push(hit);
    }

    return pickBestAsarCandidate(discovered, platform);
  } else if (platform === 'darwin') {
    candidates = [
      '/Applications/Antigravity.app/Contents/Resources/app.asar',
      path.join(os.homedir(), 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app.asar'),
    ];
  } else {
    candidates = [
      path.join(os.homedir(), '.local', 'share', 'Antigravity', 'resources', 'app.asar'),
      '/opt/Antigravity/resources/app.asar',
      '/usr/lib/antigravity/resources/app.asar',
      '/usr/share/antigravity/resources/app.asar',
    ];
  }

  return candidates.find(p => fs.existsSync(p)) || null;
}

/**
 * Parse tasklist CSV lines for a given process image name and return PIDs.
 */
function parseTasklistPids(csvText, imageName = 'Antigravity.exe') {
  if (!csvText || typeof csvText !== 'string') return [];
  const lowerImg = imageName.toLowerCase();
  const pids = [];
  for (const rawLine of csvText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('"')) continue;
    const match = line.match(/^"([^"]+)","(\d+)"/);
    if (match && match[1].toLowerCase() === lowerImg) {
      pids.push(Number(match[2]));
    }
  }
  return pids;
}

/**
 * Check whether the Antigravity desktop process linked to `asarPath` is currently running.
 * Only triggers when the host executable exists alongside `resources/` (avoids false positives on temp test archives).
 */
function checkAntigravityRunning(asarPath, options = {}) {
  const empty = { running: false, pids: [], processName: null, executablePath: null };
  if (!asarPath) return empty;

  const platform = options.platform || os.platform();
  const execFn = options.execFileSync || execFileSync;
  const existsFn = options.existsSync || fs.existsSync;
  const resolvedAsar = path.resolve(asarPath);
  const resourcesDir = path.dirname(resolvedAsar);

  let processName = null;
  let expectedExe = null;

  if (platform === 'win32') {
    processName = 'Antigravity.exe';
    expectedExe = path.resolve(resourcesDir, '..', processName);
  } else if (platform === 'darwin') {
    processName = 'Antigravity';
    expectedExe = path.resolve(resourcesDir, '..', 'MacOS', processName);
  } else {
    processName = 'antigravity';
    expectedExe = path.resolve(resourcesDir, '..', processName);
  }

  if (!existsFn(expectedExe)) return empty;

  try {
    if (platform === 'win32') {
      const out = execFn(
        'tasklist',
        ['/FI', `IMAGENAME eq ${processName}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', timeout: 2500, windowsHide: true }
      );
      const pids = parseTasklistPids(out, processName);
      if (pids.length === 0) {
        return { running: false, pids: [], processName, executablePath: expectedExe };
      }

      const resolvedTarget = path.resolve(expectedExe).toLowerCase();
      try {
        const safeName = processName.replace(/'/g, "''");
        const psOut = execFn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ' +
            `@(Get-CimInstance Win32_Process -Filter "Name='${safeName}'" -ErrorAction SilentlyContinue | Select-Object ProcessId,ExecutablePath) | ConvertTo-Json -Compress`,
          ],
          { encoding: 'utf8', timeout: 10000, windowsHide: true }
        );
        const parsed = JSON.parse(String(psOut || '').trim() || '[]');
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        const matchedPids = [];
        let sawAnyPath = false;
        for (const row of rows) {
          if (!row || typeof row.ProcessId !== 'number') continue;
          if (row.ExecutablePath) {
            sawAnyPath = true;
            if (path.resolve(String(row.ExecutablePath)).toLowerCase() === resolvedTarget) {
              matchedPids.push(row.ProcessId);
            }
          }
        }
        if (sawAnyPath) {
          return { running: matchedPids.length > 0, pids: matchedPids, processName, executablePath: expectedExe };
        }
      } catch (_) {}

      const openFn = options.openSync || fs.openSync;
      const closeFn = options.closeSync || fs.closeSync;
      try {
        const probeFd = openFn(expectedExe, 'r+');
        try { closeFn(probeFd); } catch (_) {}
        return { running: false, pids: [], processName, executablePath: expectedExe };
      } catch (probeError) {
        const code = probeError && probeError.code;
        if (code === 'EBUSY' || code === 'ETXTBSY') {
          return { running: true, pids, processName, executablePath: expectedExe };
        }
        return { running: false, pids: [], processName, executablePath: expectedExe };
      }
    }

    const out = execFn('pgrep', ['-x', processName], { encoding: 'utf8', timeout: 2000 });
    const pids = String(out || '')
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter(Number.isFinite);
    return { running: pids.length > 0, pids, processName, executablePath: expectedExe };
  } catch (e) {
    return { running: false, pids: [], processName, executablePath: expectedExe };
  }
}

function findCliScriptPath(scriptName, options = {}) {
  const execPath = options.execPath || process.execPath;
  const env = options.env || process.env;
  const existsFn = options.existsSync || fs.existsSync;
  const nodeDir = path.dirname(execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', scriptName),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', scriptName),
  ];
  for (const entry of String(env.PATH || '').split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/s, '$1').trim();
    if (!dir) continue;
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', scriptName));
    candidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', scriptName));
    candidates.push(path.join(dir, '..', 'node_modules', 'npm', 'bin', scriptName));
  }
  return candidates.find(p => {
    try { return existsFn(p); } catch (e) { return false; }
  }) || null;
}

function findNpxCliPath(options = {}) {
  return findCliScriptPath('npx-cli.js', options);
}

function findNpmCliPath(options = {}) {
  return findCliScriptPath('npm-cli.js', options);
}

/**
 * Inspect whether @electron/asar is locally installed in node_modules or npx is available.
 */
function getAsarBackendStatus(options = {}) {
  const resolveFn = options.resolve || ((pkg) => require.resolve(pkg, { paths: [PROJECT_ROOT] }));
  let installed = false;
  try {
    resolveFn('@electron/asar');
    installed = true;
  } catch (e) {}

  const npmCli = options.npmCli !== undefined ? options.npmCli : findNpmCliPath();
  const npxCli = options.npxCli !== undefined ? options.npxCli : findNpxCliPath();
  const mode = installed ? 'local' : (npxCli ? 'npx' : 'missing');

  return {
    installed,
    mode,
    hasNpm: Boolean(npmCli),
    hasNpx: Boolean(npxCli),
  };
}

function spawnAsync(command, args, { stdio = 'pipe', shell = false, cwd = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio, shell, cwd, windowsHide: true });
    let stderrText = '';

    if (stdio === 'pipe' && child.stderr) {
      child.stderr.on('data', chunk => { stderrText += chunk; });
    }
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(stderrText.trim() || `Command exited with code ${code}`));
    });
  });
}

/**
 * Install @electron/asar locally via npm inside the project directory after explicit user consent.
 */
async function installAsarPackage({ cwd = PROJECT_ROOT, stdio = 'pipe' } = {}) {
  const npmCli = findNpmCliPath();
  if (npmCli) {
    await spawnAsync(process.execPath, [npmCli, 'install', '--omit=dev', '--no-audit', '--no-fund'], { stdio, cwd });
    return { installed: true, via: 'npm-cli' };
  }

  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
    await spawnAsync(comspec, ['/d', '/s', '/c', 'npm.cmd install --omit=dev --no-audit --no-fund'], { stdio, cwd, shell: false });
    return { installed: true, via: 'npm' };
  }
  await spawnAsync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { stdio, cwd, shell: false });
  return { installed: true, via: 'npm' };
}

async function runAsarCommand(subcommand, source, target, stdio = 'pipe', options = {}) {
  if (subcommand !== 'extract' && subcommand !== 'pack') {
    throw new Error(`دستور نامعتبر ASAR: ${subcommand}`);
  }
  const loadAsar = options.loadAsar || (() => require('@electron/asar'));
  try {
    const asar = loadAsar();
    if (subcommand === 'extract') asar.extractAll(source, target);
    else await asar.createPackage(source, target);
    return;
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
  }

  const spawnFn = options.spawnAsync || spawnAsync;
  const npxCli = options.npxCli !== undefined ? options.npxCli : findNpxCliPath(options);
  if (npxCli) {
    await spawnFn(process.execPath, [npxCli, '--yes', '@electron/asar', subcommand, source, target], { stdio, shell: false });
    return;
  }

  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    await spawnFn('npx', ['--yes', '@electron/asar', subcommand, source, target], { stdio, shell: false });
    return;
  }

  throw new Error('پکیج @electron/asar نصب نیست و فایل npx-cli.js نیز پیدا نشد. لطفاً با دستور "npm install" پکیج را به‌صورت محلی نصب کنید.');
}

function runAsarExtract(asarFile, destDir, stdio = 'pipe') {
  return runAsarCommand('extract', asarFile, destDir, stdio);
}

function runAsarPack(srcDir, destAsar, stdio = 'pipe') {
  return runAsarCommand('pack', srcDir, destAsar, stdio);
}

module.exports = {
  resolveAsarCandidate,
  findAsarPath,
  parseTasklistPids,
  checkAntigravityRunning,
  findNpxCliPath,
  findNpmCliPath,
  getAsarBackendStatus,
  installAsarPackage,
  runAsarCommand,
  runAsarExtract,
  runAsarPack,
};
