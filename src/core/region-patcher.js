'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BACKUP_SUFFIX = '.agybak';
const LOCK_SUFFIX = '.agylock';
const LOCK_STALE_MS = 30 * 60 * 1000;
const LOCK_GUARD_STALE_MS = 10 * 1000;
const VERSION_CACHE_LIMIT = 64;
const VERSION_CACHE = new Map();

const PE_MACHINE_AMD64 = 0x8664;
const IMAGE_SCN_MEM_EXECUTE = 0x20000000;

/**
 * Check whether a PID is still alive (EPERM means it exists but belongs to another user).
 */
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

function isStaleLockRecord(raw, mtimeMs, staleMs = LOCK_STALE_MS) {
  let info = null;
  try { info = JSON.parse(raw); } catch (_) {}
  if (info && typeof info === 'object' && Number.isInteger(Number(info.pid))) {
    const createdAt = Date.parse(info.createdAt);
    const age = Number.isFinite(createdAt) ? (Date.now() - createdAt) : staleMs + 1;
    return !isProcessAlive(Number(info.pid)) || age > staleMs;
  }
  return Date.now() - mtimeMs > Math.min(5000, staleMs);
}

function lockBusyError() {
  return new Error('عملیات پچ یا بازگردانی دیگری هم‌اکنون در حال اجراست؛ لطفاً صبر کنید و دوباره تلاش کنید.');
}

/**
 * Serialize stale-lock cleanup between processes. The guard is held only for the
 * few milliseconds needed to verify and remove a stale lock, so it never blocks
 * normal operations that hold a live lock.
 */
function acquireReapGuard(guardPath) {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let fd = null;
    try {
      fd = fs.openSync(guardPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), token }), 'utf8');
      try { fs.closeSync(fd); } catch (_) {}
      let released = false;
      return function releaseGuard() {
        if (released) return;
        released = true;
        try {
          const raw = fs.readFileSync(guardPath, 'utf8');
          const info = JSON.parse(raw);
          if (info && info.token === token) fs.rmSync(guardPath, { force: true });
        } catch (_) {
          // Never delete a guard that cannot be proven to be ours.
        }
      };
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) {}
        try { fs.rmSync(guardPath, { force: true }); } catch (_) {}
      }
      if (!error || error.code !== 'EEXIST') throw error;
    }

    let raw;
    let stat;
    try {
      stat = fs.statSync(guardPath);
      raw = fs.readFileSync(guardPath, 'utf8');
    } catch (readError) {
      if (readError && readError.code === 'ENOENT') continue;
      return null;
    }
    if (!isStaleLockRecord(raw, stat.mtimeMs, LOCK_GUARD_STALE_MS)) return null;

    // Move the stale guard aside atomically so at most one process can reclaim it.
    const quarantine = `${guardPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      fs.renameSync(guardPath, quarantine);
    } catch (renameError) {
      if (renameError && renameError.code === 'ENOENT') continue;
      return null;
    }
    let movedRaw = null;
    try { movedRaw = fs.readFileSync(quarantine, 'utf8'); } catch (_) {}
    if (movedRaw !== raw) {
      // A fresh guard replaced the stale one right before the rename; restore it without clobbering.
      try {
        if (!fs.existsSync(guardPath)) fs.copyFileSync(quarantine, guardPath, fs.constants.COPYFILE_EXCL);
      } catch (_) {}
      try { fs.rmSync(quarantine, { force: true }); } catch (_) {}
      return null;
    }
    try { fs.rmSync(quarantine, { force: true }); } catch (_) {}
  }
  return null;
}

/**
 * Create an exclusive cross-process lock file and return its release function.
 * Locks left behind by dead processes (or older than 30 minutes) are cleaned up automatically.
 */
function acquireFileLock(lockPath) {
  if (!lockPath) throw new Error('مسیر قفل عملیات مشخص نیست.');
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const guardPath = `${lockPath}.reap`;

  let fd = null;
  for (let attempt = 0; attempt < 4 && fd === null; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
    }

    let stat;
    let raw;
    try {
      stat = fs.statSync(lockPath);
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (readError) {
      // Only retry when the lock vanished; transient sharing/permission errors must not delete a live lock.
      if (readError && readError.code === 'ENOENT') continue;
      throw lockBusyError();
    }
    if (!isStaleLockRecord(raw, stat.mtimeMs)) {
      throw lockBusyError();
    }

    const releaseGuard = acquireReapGuard(guardPath);
    if (!releaseGuard) {
      // Another process is reclaiming the stale lock right now; do not race its cleanup.
      throw lockBusyError();
    }
    try {
      let latestRaw = null;
      try {
        latestRaw = fs.readFileSync(lockPath, 'utf8');
      } catch (recheckError) {
        // Lock vanished or became unreadable; retry without deleting anything under the guard.
        continue;
      }
      if (latestRaw !== raw) {
        // A fresh lock replaced the stale one while we waited for the guard; re-inspect it next round.
        continue;
      }
      try { fs.rmSync(lockPath, { force: true }); } catch (_) {}
    } finally {
      releaseGuard();
    }
  }

  if (fd === null) {
    throw lockBusyError();
  }

  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), 'utf8');
  } catch (writeError) {
    try { fs.closeSync(fd); } catch (_) {}
    fd = null;
    try { fs.rmSync(lockPath, { force: true }); } catch (_) {}
    throw writeError;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }

  let released = false;
  return function releaseLock() {
    if (released) return;
    released = true;
    try {
      const raw = fs.readFileSync(lockPath, 'utf8');
      const info = JSON.parse(raw);
      if (info && Number(info.pid) === process.pid) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch (_) {
      // Never force-delete a lock we cannot prove is ours (it may have been reclaimed by another process).
    }
  };
}

/**
 * Resolve a directory or executable path to Antigravity's language_server.exe.
 */
function resolveManagerPath(input) {
  if (!input || !String(input).trim()) return null;
  const rawPath = String(input)
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .trim()
    .replace(/%([^%]+)%/g, (match, name) => {
      if (Object.prototype.hasOwnProperty.call(process.env, name)) return process.env[name];
      const lower = String(name).toLowerCase();
      const key = Object.keys(process.env).find(entry => entry.toLowerCase() === lower);
      return key !== undefined ? process.env[key] : match;
    });
  if (!rawPath || /%[^%]+%/.test(rawPath)) return null;
  const resolved = path.resolve(rawPath);

  try {
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      const base = path.basename(resolved).toLowerCase();
      if (base === 'language_server.exe') return resolved;
      if (base === 'app.asar') {
        const dir = path.dirname(resolved);
        const candidates = [
          path.join(dir, 'bin', 'language_server.exe'),
          path.join(dir, 'language_server.exe'),
        ];
        return candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile()) || null;
      }
      return null;
    }

    if (stat.isDirectory()) {
      const candidates = [
        path.join(resolved, 'resources', 'bin', 'language_server.exe'),
        path.join(resolved, 'resources', 'language_server.exe'),
        path.join(resolved, 'bin', 'language_server.exe'),
        path.join(resolved, 'language_server.exe'),
      ];
      return candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile()) || null;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function parseVersionParts(version) {
  if (typeof version !== 'string') return null;
  const match = version.trim().replace(/^[vV]/, '').match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    core: match[1].split('.').map(Number),
    prerelease: match[2] ? match[2].split('.') : [],
  };
}

function compareVersionStrings(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  if (!pa || !pb) {
    const fallbackParse = value => String(value || '')
      .replace(/^[vV]/, '')
      .split(/[+-]/, 1)[0]
      .split('.')
      .map(part => (/^\d+$/.test(part) ? Number(part) : 0));
    const left = fallbackParse(a);
    const right = fallbackParse(b);
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const difference = (left[i] || 0) - (right[i] || 0);
      if (difference) return difference;
    }
    return 0;
  }

  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i += 1) {
    const difference = (pa.core[i] || 0) - (pb.core[i] || 0);
    if (difference) return difference;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length > 0) return 1;
  if (pa.prerelease.length > 0 && pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const segA = pa.prerelease[i];
    const segB = pb.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA !== segB) {
      const numA = /^\d+$/.test(segA);
      const numB = /^\d+$/.test(segB);
      if (numA && numB) return Number(segA) - Number(segB);
      if (numA !== numB) return numA ? -1 : 1;
      return segA > segB ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Read and validate the JSON header of an ASAR archive.
 * Returns { header, headerSize } or null when the archive is missing/corrupt.
 */
function readAsarHeaderInfo(asarPath) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const sizeBuf = Buffer.alloc(8);
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) return null;
    const headerSize = sizeBuf.readUInt32LE(4);
    if (headerSize < 8 || headerSize > 256 * 1024 * 1024) return null;

    const headerBuf = Buffer.alloc(headerSize);
    let headerRead = 0;
    while (headerRead < headerSize) {
      const n = fs.readSync(fd, headerBuf, headerRead, headerSize - headerRead, 8 + headerRead);
      if (n <= 0) break;
      headerRead += n;
    }
    if (headerRead !== headerSize) return null;

    const stringSize = headerBuf.readUInt32LE(4);
    if (stringSize <= 0 || 8 + stringSize > headerSize) return null;
    const header = JSON.parse(headerBuf.toString('utf8', 8, 8 + stringSize));
    if (!header || typeof header !== 'object' || !header.files || typeof header.files !== 'object') return null;
    return { header, headerSize };
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function readAsarHeader(asarPath) {
  const info = readAsarHeaderInfo(asarPath);
  return info ? info.header : null;
}

/**
 * Read a single file entry from an Electron ASAR archive without external dependencies.
 * Returns a Buffer, or null when the entry is missing, unpacked, or the archive is invalid.
 */
function readAsarEntry(asarPath, entryPath) {
  const info = readAsarHeaderInfo(asarPath);
  if (!info) return null;
  const { header, headerSize } = info;
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');

    const parts = String(entryPath || '').split('/').filter(Boolean);
    if (parts.length === 0) return null;
    let node = header;
    for (const part of parts) {
      if (!node || !node.files || !Object.prototype.hasOwnProperty.call(node.files, part)) return null;
      node = node.files[part];
    }
    if (!node || node.unpacked || node.link || typeof node.offset !== 'string' || typeof node.size !== 'number') return null;

    const fileSize = fs.fstatSync(fd).size;
    const entryOffset = Number(node.offset);
    if (!Number.isSafeInteger(entryOffset) || entryOffset < 0 || !Number.isSafeInteger(node.size) || node.size < 0) {
      return null;
    }
    const dataOffset = 8 + headerSize + entryOffset;
    if (!Number.isSafeInteger(dataOffset) || dataOffset < 0 || dataOffset + node.size > fileSize) return null;
    const data = Buffer.alloc(node.size);
    let dataRead = 0;
    while (dataRead < node.size) {
      const n = fs.readSync(fd, data, dataRead, node.size - dataRead, dataOffset + dataRead);
      if (n <= 0) break;
      dataRead += n;
    }
    return dataRead === node.size ? data : null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

/**
 * Return candidate resources directories for all supported language_server.exe layouts.
 */
function getCandidateResourcesDirs(managerPath) {
  if (!managerPath) return [];
  const exeDir = path.dirname(path.resolve(managerPath));
  const base = path.basename(exeDir).toLowerCase();
  const dirs = [];
  const add = dir => {
    const resolved = path.resolve(dir);
    if (!dirs.some(existing => existing.toLowerCase() === resolved.toLowerCase())) dirs.push(resolved);
  };

  if (base === 'resources') {
    add(exeDir);
  } else if (base === 'bin') {
    const parent = path.dirname(exeDir);
    add(path.join(parent, 'resources'));
    add(parent);
  } else {
    add(path.join(exeDir, 'resources'));
    add(exeDir);
  }
  return dirs;
}

/**
 * Resolve the Antigravity resources directory from a language_server.exe path.
 * Supports <install>/resources/bin/language_server.exe, <install>/bin/language_server.exe,
 * <install>/resources/language_server.exe, and <install>/language_server.exe layouts.
 */
function resolveResourcesDir(managerPath) {
  if (!managerPath) return null;
  const exeDir = path.dirname(path.resolve(managerPath));
  const candidates = getCandidateResourcesDirs(managerPath);
  const withAsar = candidates.find(dir => {
    try { return fs.existsSync(path.join(dir, 'app.asar')); } catch (_) { return false; }
  });
  if (withAsar) return withAsar;
  const base = path.basename(exeDir).toLowerCase();
  if (base === 'resources') return exeDir;
  if (base === 'bin') return path.dirname(exeDir);
  return exeDir;
}

/**
 * Read Antigravity's version from its own app package, rather than guessing it
 * from the language server's PE version fields (which are often empty).
 */
function readAntigravityVersion(managerPath) {
  if (!managerPath) return null;
  const resourcesDirs = getCandidateResourcesDirs(managerPath);
  const asarPaths = resourcesDirs.map(dir => path.join(dir, 'app.asar'));
  const packagePaths = [];
  for (const dir of resourcesDirs) {
    const appPkg = path.join(dir, 'app', 'package.json');
    const directPkg = path.join(dir, 'package.json');
    if (!packagePaths.includes(appPkg)) packagePaths.push(appPkg);
    if (!packagePaths.includes(directPkg)) packagePaths.push(directPkg);
  }
  const cacheKey = path.resolve(managerPath).toLowerCase();
  const stamps = [];

  for (const filePath of [...asarPaths, ...packagePaths]) {
    try {
      const stat = fs.statSync(filePath);
      stamps.push(filePath.toLowerCase() + ':' + stat.size + ':' + stat.mtimeMs);
    } catch (_) {
      stamps.push(filePath.toLowerCase() + ':missing');
    }
  }
  const stamp = stamps.join('|');
  const cached = VERSION_CACHE.get(cacheKey);
  if (cached && cached.stamp === stamp) return cached.version;

  let version = null;
  const acceptPackage = raw => {
    const metadata = JSON.parse(String(raw));
    const productName = String(metadata.productName || '') + ' ' + String(metadata.name || '');
    const candidate = String(metadata.version || '').trim();
    if (/antigravity/i.test(productName) && /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(candidate)) {
      return candidate;
    }
    return null;
  };

  for (const asarPath of asarPaths) {
    try {
      if (!fs.existsSync(asarPath)) continue;
      const raw = readAsarEntry(asarPath, 'package.json');
      if (raw) version = acceptPackage(raw);
      if (version) break;
    } catch (_) {}
  }

  if (!version) {
    for (const packagePath of packagePaths) {
      try {
        if (!fs.existsSync(packagePath)) continue;
        version = acceptPackage(fs.readFileSync(packagePath, 'utf8'));
        if (version) break;
      } catch (_) {}
    }
  }

  VERSION_CACHE.set(cacheKey, { stamp, version });
  while (VERSION_CACHE.size > VERSION_CACHE_LIMIT) {
    const oldest = VERSION_CACHE.keys().next().value;
    VERSION_CACHE.delete(oldest);
  }
  return version;
}

/**
 * Read Antigravity install locations from Windows uninstall registry entries.
 * Registry data is only used to locate candidate directories; the binary is
 * still validated by resolveManagerPath before it is returned.
 */
function findRegistryInstallRoots(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return [];
  const execFn = options.execFileSync || execFileSync;
  const env = options.env || process.env;

  const roots = new Set();
  const expandEnv = value => String(value || '').replace(/%([^%]+)%/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
    const lower = String(name).toLowerCase();
    const key = Object.keys(env).find(entry => entry.toLowerCase() === lower);
    return key !== undefined ? env[key] : match;
  });
  const addEntry = entry => {
    if (!entry || typeof entry !== 'object') return;
    const displayName = entry.displayname !== undefined ? entry.displayname : (entry.DisplayName !== undefined ? entry.DisplayName : '');
    if (!/antigravity/i.test(String(displayName || ''))) return;
    const rawLocation = entry.installlocation !== undefined ? entry.installlocation : entry.InstallLocation;
    const installLocation = expandEnv(rawLocation).trim().replace(/^"|"$/g, '');
    if (installLocation && !/%[^%]+%/.test(installLocation)) roots.add(installLocation);

    const rawIcon = entry.displayicon !== undefined ? entry.displayicon : entry.DisplayIcon;
    const iconValue = expandEnv(rawIcon).trim();
    const iconMatch = iconValue.match(/^"([^"]+\.exe)"/i) || iconValue.match(/^(.+?\.exe)(?:,\s*-?\d+)?$/i);
    if (iconMatch) roots.add(path.dirname(iconMatch[1]));
  };

  const parseLegacyOutput = output => {
    let entry = null;
    const flush = () => addEntry(entry);
    for (const line of String(output || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^HKEY_[^\r\n]+$/i.test(trimmed)) {
        flush();
        entry = { displayname: '', installlocation: '', displayicon: '' };
        continue;
      }
      if (!entry) continue;
      const value = line.match(/^\s*(DisplayName|InstallLocation|DisplayIcon)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
      if (value) entry[value[1].toLowerCase()] = value[2].trim();
    }
    flush();
  };

  const parseStructuredOutput = output => {
    const trimmed = String(output || '').trim();
    if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return { parsed: false, entries: [] };
    try {
      const parsed = JSON.parse(trimmed);
      return { parsed: true, entries: Array.isArray(parsed) ? parsed : [parsed] };
    } catch (_) {
      return { parsed: false, entries: [] };
    }
  };

  // PowerShell writes UTF-8 when [Console]::OutputEncoding is set, so non-ASCII
  // installation paths (for example Persian usernames) survive registry discovery.
  const psScript = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    "$paths = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall')",
    '$items = foreach ($p in $paths) { if (Test-Path -LiteralPath $p) { Get-ChildItem -LiteralPath $p | ForEach-Object { $v = Get-ItemProperty -LiteralPath $_.PSPath; if ($v.DisplayName -or $v.InstallLocation -or $v.DisplayIcon) { [pscustomobject]@{ DisplayName = [string]$v.DisplayName; InstallLocation = [string]$v.InstallLocation; DisplayIcon = [string]$v.DisplayIcon } } } } }',
    'ConvertTo-Json -InputObject @($items) -Compress',
  ].join('; ');

  let psOutput = '';
  try {
    psOutput = execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    psOutput = error && error.stdout ? String(error.stdout) : '';
  }

  const structured = parseStructuredOutput(psOutput);
  if (structured.parsed) {
    structured.entries.forEach(addEntry);
    return Array.from(roots);
  }
  if (String(psOutput || '').trim() && /^HKEY_/im.test(String(psOutput))) {
    parseLegacyOutput(psOutput);
    return Array.from(roots);
  }

  // Fallback for systems where Windows PowerShell is unavailable.
  const rootKeys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const comspec = env.ComSpec || env.COMSPEC || process.env.ComSpec || 'cmd.exe';
  for (const key of rootKeys) {
    try {
      const output = execFn(comspec, ['/d', '/s', '/c', `chcp 65001>nul & reg.exe query "${key}" /s`], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024,
      });
      parseLegacyOutput(output);
    } catch (error) {
      if (error && error.stdout) parseLegacyOutput(String(error.stdout));
    }
  }

  return Array.from(roots);
}

/**
 * Auto-detect Antigravity's language_server.exe on Windows.
 */
function findManagerBinary() {
  const local = process.env.LOCALAPPDATA || '';
  const roots = [
    process.env.ANTIGRAVITY_PATH,
    process.env.ANTIGRAVITY_INSTALL_PATH,
    path.join(local, 'Programs', 'Antigravity'),
    path.join(local, 'Programs', 'antigravity'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Antigravity'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Antigravity'),
  ].filter(Boolean);
  const scanRoots = [
    path.join(local, 'Programs'),
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.PROGRAMDATA,
    process.env.APPDATA,
  ].filter(Boolean);
  const candidates = new Map();
  const addCandidate = input => {
    const found = resolveManagerPath(input);
    if (found) {
      const resolved = path.resolve(found);
      candidates.set(resolved.toLowerCase(), resolved);
    }
  };

  for (const root of roots) addCandidate(root);
  for (const root of findRegistryInstallRoots()) addCandidate(root);
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const directory = entry.trim().replace(/^"|"$/g, '');
    if (directory) addCandidate(path.join(directory, 'language_server.exe'));
  }
  for (const scanRoot of scanRoots) {
    try {
      for (const name of fs.readdirSync(scanRoot)) {
        if (!name.toLowerCase().includes('antigravity')) continue;
        addCandidate(path.join(scanRoot, name));
      }
    } catch (_) {}
  }

  return Array.from(candidates.values()).sort((a, b) => {
    const versionDifference = compareVersionStrings(
      readAntigravityVersion(b),
      readAntigravityVersion(a)
    );
    if (versionDifference) return versionDifference;
    try {
      return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
    } catch (_) {
      return 0;
    }
  })[0] || null;
}

/**
 * Parse PE headers from an open file descriptor (or Buffer) and locate the .text section.
 */
function parsePeInfo(source) {
  const readSlice = (offset, length) => {
    if (Buffer.isBuffer(source)) {
      if (offset + length > source.length) return null;
      return source.subarray(offset, offset + length);
    }
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(source, buf, 0, length, offset);
    return bytesRead === length ? buf : null;
  };

  const dos = readSlice(0, 64);
  if (!dos || dos.readUInt16LE(0) !== 0x5a4d) return null; // 'MZ'
  const peOffset = dos.readUInt32LE(0x3c);
  if (peOffset < 64 || peOffset > 0x10000) return null;

  const coff = readSlice(peOffset, 24);
  if (!coff || coff.readUInt32LE(0) !== 0x00004550) return null; // 'PE\0\0'
  const machine = coff.readUInt16LE(4);
  const numSections = coff.readUInt16LE(6);
  const optionalHeaderSize = coff.readUInt16LE(20);
  if (numSections === 0 || numSections > 96) return null;

  const secTableOffset = peOffset + 24 + optionalHeaderSize;
  const secTable = readSlice(secTableOffset, numSections * 40);
  if (!secTable) return null;

  const sections = [];
  for (let i = 0; i < numSections; i += 1) {
    const off = i * 40;
    const name = secTable.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
    const virtualSize = secTable.readUInt32LE(off + 8);
    const rawSize = secTable.readUInt32LE(off + 16);
    const rawPtr = secTable.readUInt32LE(off + 20);
    const characteristics = secTable.readUInt32LE(off + 36);
    sections.push({ name, virtualSize, rawSize, rawPtr, characteristics });
  }

  const isExecutable = s => (s.characteristics & IMAGE_SCN_MEM_EXECUTE) !== 0;
  const textSection = sections.find(s => s.name === '.text' && isExecutable(s))
    || sections.find(isExecutable)
    || sections.find(s => s.name === '.text')
    || null;
  return {
    machine,
    isX64: machine === PE_MACHINE_AMD64,
    architecture: machine === PE_MACHINE_AMD64 ? 'x64' : `0x${machine.toString(16)}`,
    sections,
    textSection,
  };
}

function isRexPrefix(byte) {
  return byte >= 0x40 && byte <= 0x4f;
}

/**
 * Iterate opcode occurrences lazily. A preceding 0x40-0x4f byte is deliberately not folded in
 * here: it may just as well be the last byte of the previous instruction (e.g. the disp8 of
 * `mov rax, [rsp+0x40]` directly before the Region gate in the shipped Antigravity binary).
 * Callers try the raw opcode offset first and only fall back to the REX-folded offset
 * (opcodeOffset - 1) when the raw decoding fails, which is what genuine REX.B encodings need.
 */
function forEachOpcodeOffset(data, opcode, callback) {
  let offset = data.indexOf(opcode);
  while (offset >= 0) {
    callback(offset);
    offset = data.indexOf(opcode, offset + 1);
  }
}

function opcodeCandidates(data, opcodeOffset) {
  // Raw opcode offset first: a 0x40-0x4f byte in front of it usually belongs to the previous
  // instruction and must never be stolen. A folded match (opcodeOffset - 1) is only reachable
  // when the raw decoding fails, which happens for genuine REX.B gates (base r8-r15) because
  // the result suffix then stores through the same r8-r15 base and rejects the low-register
  // raw decoding. A REX.W-only prefix (0x48) can never rescue a failing raw match: it does not
  // change base/group/addressing, so the raw decoding either already matched or both fail.
  // In the folded path REX.B bytes with ignored W/X bits (0x49/0x43/0x4b) decode like 0x41 and
  // the patch always normalizes them to the canonical 0x41 form written by encodeSetRegionFlag.
  if (opcodeOffset > 0 && isRexPrefix(data[opcodeOffset - 1])) {
    return [opcodeOffset, opcodeOffset - 1];
  }
  return [opcodeOffset];
}

// Original gate = cmp (4-9 bytes: disp8/disp32, optional SIB, REX.B for r8-r15) + je rel8/rel32
// (2 or 6 bytes). Since opcodeCandidates prefers the raw opcode offset, an optional REX.W-only
// prefix in front of a low-register cmp stays outside the patch region, so the NOP padding
// written by encodeSetRegionFlag is always exactly one of:
//   disp8 + rel8  -> 2 NOPs,   disp32 + rel8  -> 5 NOPs,
//   disp8 + rel32 -> 6 NOPs,   disp32 + rel32 -> 9 NOPs.
const ORIGINAL_BRANCH_NOP_COUNTS = new Set([2, 5, 6, 9]);

function readRexPrefix(data, offset, end) {
  if (offset >= end) return { rex: 0, offset };
  const prefix = data[offset];
  if (isRexPrefix(prefix)) {
    return { rex: prefix, offset: offset + 1 };
  }
  return { rex: 0, offset };
}

/**
 * Decode the simple base+displacement addressing used by the Region gate.
 * Indexed, RIP-relative, and absolute operands are deliberately rejected.
 */
function decodeMemoryOperand(data, offset, end, modrm, rex) {
  const mod = modrm >>> 6;
  const rm = modrm & 7;
  if (mod !== 1 && mod !== 2) return null;
  // REX.X only extends a SIB index register, which this gate never uses.
  if (rex & 0x02) return null;

  let baseReg = rm | ((rex & 0x01) ? 8 : 0);
  if (rm === 4) {
    if (offset >= end) return null;
    const sib = data[offset++];
    // Canonical encodings use scale 0 and no index; non-zero scale bits are meaningless without
    // an index register and never appear in compiler output for this addressing form.
    if ((sib >>> 6) !== 0) return null;
    const indexReg = (sib >>> 3) & 7;
    if (indexReg !== 4) return null;
    baseReg = (sib & 7) | ((rex & 0x01) ? 8 : 0);
  }

  const displacementSize = mod === 1 ? 1 : 4;
  if (offset + displacementSize > end) return null;
  const displacement = displacementSize === 1
    ? data.readInt8(offset)
    : data.readInt32LE(offset);
  return {
    baseReg,
    displacement,
    nextOffset: offset + displacementSize,
  };
}

function decodeByteMemoryImmediate(data, offset, end, opcode, group, immediate) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (offset + 2 > end || data[offset++] !== opcode) return null;

  const modrm = data[offset++];
  if (((modrm >>> 3) & 7) !== group || (rex & 0x04)) return null;
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  if (!memory || memory.displacement !== 8 || memory.nextOffset >= end) return null;
  offset = memory.nextOffset;
  if (data[offset++] !== immediate) return null;
  return { baseReg: memory.baseReg, length: offset - start };
}

function decodeEqualBranch(data, offset, end) {
  let length;
  let displacement;
  if (offset + 2 <= end && data[offset] === 0x74) {
    length = 2;
    displacement = data.readInt8(offset + 1);
  } else if (offset + 6 <= end && data[offset] === 0x0f && data[offset + 1] === 0x84) {
    length = 6;
    displacement = data.readInt32LE(offset + 2);
  } else {
    return null;
  }

  // The target gate skips forward to the alternate result path.
  const target = offset + length + displacement;
  if (displacement <= 0 || target >= end) return null;
  return { length, target };
}

function decodeMoveFromStack(data, offset, end) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (!(rex & 0x08) || offset + 2 > end || data[offset++] !== 0x8b) return null;

  const modrm = data[offset++];
  const register = ((modrm >>> 3) & 7) | ((rex & 0x04) ? 8 : 0);
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  // The gate reads its local result struct above rsp (Windows x64 has no red zone).
  if (!memory || memory.baseReg !== 4 || memory.displacement < 0) return null;
  return { register, length: memory.nextOffset - start };
}

function decodeMoveToResultField(data, offset, end, baseReg, sourceReg) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (!(rex & 0x08) || offset + 2 > end || data[offset++] !== 0x89) return null;

  const modrm = data[offset++];
  const register = ((modrm >>> 3) & 7) | ((rex & 0x04) ? 8 : 0);
  if (register !== sourceReg) return null;
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  if (!memory || memory.baseReg !== baseReg || memory.displacement !== 0x60) return null;
  return { length: memory.nextOffset - start };
}

function decodeResultSuffix(data, offset, end, baseReg) {
  const load = decodeMoveFromStack(data, offset, end);
  if (!load) return null;
  const store = decodeMoveToResultField(data, offset + load.length, end, baseReg, load.register);
  if (!store) return null;
  return { length: load.length + store.length };
}

function encodeSetRegionFlag(baseReg, patchLength) {
  const lowReg = baseReg & 7;
  const bytes = [];
  if (baseReg >= 8) bytes.push(0x41); // REX.B for r8-r15
  bytes.push(0xc6, 0x40 | lowReg); // mov byte ptr [base+disp8], imm8
  if (lowReg === 4) bytes.push(0x24); // SIB: no index, rsp/r12 base
  bytes.push(0x08, 0x01); // field +8 = true
  if (bytes.length > patchLength) return null;
  while (bytes.length < patchLength) bytes.push(0x90);
  return Buffer.from(bytes);
}

function decodeOriginalGate(data, offset) {
  const cmp = decodeByteMemoryImmediate(data, offset, data.length, 0x80, 7, 0x00);
  if (!cmp) return null;
  const branchOffset = offset + cmp.length;
  const branch = decodeEqualBranch(data, branchOffset, data.length);
  if (!branch) return null;
  const suffixOffset = branchOffset + branch.length;
  const suffix = decodeResultSuffix(data, suffixOffset, data.length, cmp.baseReg);
  if (!suffix) return null;
  // The conditional branch must jump past the result suffix, not into its middle.
  if (branch.target < suffixOffset + suffix.length) return null;
  const patchLength = cmp.length + branch.length;
  const patchBytes = encodeSetRegionFlag(cmp.baseReg, patchLength);
  if (!patchBytes) return null;
  return { patchLength, patchBytes };
}

function decodePatchedGate(data, offset) {
  const set = decodeByteMemoryImmediate(data, offset, data.length, 0xc6, 0, 0x01);
  if (!set) return null;
  // Only the exact bytes produced by encodeSetRegionFlag are a patch: REX.B 0x41 (never 0x43/
  // 0x49/0x4b with REX.X/REX.W), mod=1 disp8, SIB 0x24 only for rsp/r12 (never a non-zero scale
  // like 0x64/0xa4/0xe4), disp 0x08, imm 0x01. Any other same-length mov byte form is unrelated code.
  const canonicalSet = encodeSetRegionFlag(set.baseReg, set.length);
  if (!canonicalSet || !data.subarray(offset, offset + set.length).equals(canonicalSet)) return null;
  // The result suffix always starts with a REX byte (0x48-0x4f), never with 0x90, so the NOP
  // run stops exactly where the padding of the patch ends. Counts above 9 cannot be a patch.
  let nopCount = 0;
  while (nopCount <= 9
    && offset + set.length + nopCount < data.length
    && data[offset + set.length + nopCount] === 0x90) {
    nopCount += 1;
  }
  if (!ORIGINAL_BRANCH_NOP_COUNTS.has(nopCount)) return null;
  const patchLength = set.length + nopCount;
  if (!decodeResultSuffix(data, offset + patchLength, data.length, set.baseReg)) return null;
  return { patchLength };
}

// Free-tier eligibility gate inside authclient.checkFreeTierEligibility (Go, x64):
//   cmp r9, 9 ; jne +rel8 ; movabs r9, "free-tier" ; cmp [r8], r9 ; jne +rel8 ; cmp byte [r8+8], 'r'
// The patch turns the first jne (0x75) into jmp (0xeb) with the same displacement so the
// "free-tier" plan check is always skipped, matching what the region/eligibility bypass needs.
const FREE_TIER_MOVABS = Buffer.from([0x49, 0xb9, 0x66, 0x72, 0x65, 0x65, 0x2d, 0x74, 0x69, 0x65]);
const FREE_TIER_CMP_LEN = Buffer.from([0x49, 0x83, 0xf9, 0x09]);
const FREE_TIER_CMP_REF = Buffer.from([0x4d, 0x39, 0x08]);
const FREE_TIER_CMP_BYTE = Buffer.from([0x41, 0x80, 0x78, 0x08, 0x72]);
const FREE_TIER_TAIL_LENGTH = 20;
const FREE_TIER_ORIGINAL_OPCODE = 0x75;
const FREE_TIER_PATCHED_OPCODE = 0xeb;

function decodeFreeTierAt(data, movabsOffset) {
  const cmpOffset = movabsOffset - 6;
  const branchOffset = movabsOffset - 2;
  if (cmpOffset < 0 || movabsOffset + FREE_TIER_TAIL_LENGTH > data.length) return null;
  if (!data.subarray(cmpOffset, cmpOffset + 4).equals(FREE_TIER_CMP_LEN)) return null;

  const opcode = data[branchOffset];
  if (opcode !== FREE_TIER_ORIGINAL_OPCODE && opcode !== FREE_TIER_PATCHED_OPCODE) return null;
  const displacement = data.readInt8(branchOffset + 1);
  if (displacement <= 0) return null;
  const target = branchOffset + 2 + displacement;
  // The branch must jump past the whole "free-tier" comparison block.
  if (target <= movabsOffset + FREE_TIER_TAIL_LENGTH || target >= data.length) return null;

  if (!data.subarray(movabsOffset, movabsOffset + 10).equals(FREE_TIER_MOVABS)) return null;
  const refOffset = movabsOffset + 10;
  if (!data.subarray(refOffset, refOffset + 3).equals(FREE_TIER_CMP_REF)) return null;
  if (data[refOffset + 3] !== 0x75) return null;
  const tailDisplacement = data.readInt8(refOffset + 4);
  if (tailDisplacement <= 0) return null;
  // Both mismatch branches of the "free-tier" comparison converge on the same alternate path.
  // Other code that happens to compare a string against "free-tier" (for example a generic
  // string-equality helper elsewhere in the binary) does not share this shape.
  if (refOffset + 5 + tailDisplacement !== target) return null;
  if (!data.subarray(refOffset + 5, refOffset + 10).equals(FREE_TIER_CMP_BYTE)) return null;

  const patched = opcode === FREE_TIER_PATCHED_OPCODE;
  return {
    offset: branchOffset,
    patchLength: 2,
    state: patched ? 'patched' : 'unpatched',
    patchBytes: patched ? null : Buffer.from([FREE_TIER_PATCHED_OPCODE, displacement & 0xff]),
  };
}

// True only for a "free-tier" comparison block that has the full gate shape except for the
// branch-target convergence check; used to flag a mutated/unknown gate instead of ignoring it.
function isFreeTierGateLike(data, movabsOffset) {
  const cmpOffset = movabsOffset - 6;
  if (cmpOffset < 0 || movabsOffset + FREE_TIER_TAIL_LENGTH > data.length) return false;
  if (!data.subarray(cmpOffset, cmpOffset + 4).equals(FREE_TIER_CMP_LEN)) return false;
  const opcode = data[movabsOffset - 2];
  if (opcode !== FREE_TIER_ORIGINAL_OPCODE && opcode !== FREE_TIER_PATCHED_OPCODE) return false;
  const displacement = data.readInt8(movabsOffset - 1);
  if (displacement <= 0) return false;
  const target = movabsOffset + displacement;
  if (target <= movabsOffset + FREE_TIER_TAIL_LENGTH || target >= data.length) return false;
  const refOffset = movabsOffset + 10;
  if (!data.subarray(refOffset, refOffset + 3).equals(FREE_TIER_CMP_REF)) return false;
  if (data[refOffset + 3] !== 0x75) return false;
  if (data.readInt8(refOffset + 4) <= 0) return false;
  return data.subarray(refOffset + 5, refOffset + 10).equals(FREE_TIER_CMP_BYTE);
}

function collectRegionMatches(data, baseOffset = 0) {
  const authOriginal = new Map();
  const authPatched = new Map();

  forEachOpcodeOffset(data, 0x80, (opcodeOffset) => {
    for (const offset of opcodeCandidates(data, opcodeOffset)) {
      const match = decodeOriginalGate(data, offset);
      if (!match) continue;
      authOriginal.set(baseOffset + offset, {
        offset: baseOffset + offset,
        patchLength: match.patchLength,
        patchBytes: match.patchBytes,
        signature: 'semantic',
      });
      break;
    }
  });

  forEachOpcodeOffset(data, 0xc6, (opcodeOffset) => {
    for (const offset of opcodeCandidates(data, opcodeOffset)) {
      const match = decodePatchedGate(data, offset);
      if (!match) continue;
      authPatched.set(baseOffset + offset, {
        offset: baseOffset + offset,
        patchLength: match.patchLength,
        signature: 'semantic',
      });
      break;
    }
  });

  const freeTierOriginal = new Map();
  const freeTierPatched = new Map();
  let freeTierInvalid = 0;
  let movabsOffset = data.indexOf(FREE_TIER_MOVABS);
  while (movabsOffset >= 0) {
    const match = decodeFreeTierAt(data, movabsOffset);
    if (match) {
      const entry = {
        offset: baseOffset + match.offset,
        patchLength: match.patchLength,
        signature: 'freeTier',
        ...(match.patchBytes ? { patchBytes: match.patchBytes } : {}),
      };
      (match.state === 'patched' ? freeTierPatched : freeTierOriginal).set(entry.offset, entry);
    } else if (isFreeTierGateLike(data, movabsOffset)) {
      freeTierInvalid += 1;
    }
    movabsOffset = data.indexOf(FREE_TIER_MOVABS, movabsOffset + 1);
  }

  return {
    auth: { original: Array.from(authOriginal.values()), patched: Array.from(authPatched.values()) },
    freeTier: {
      original: Array.from(freeTierOriginal.values()),
      patched: Array.from(freeTierPatched.values()),
      invalid: freeTierInvalid,
    },
  };
}

function summarizeGate(id, originalMatches, patchedMatches) {
  if (patchedMatches.length === 1 && originalMatches.length === 0) {
    return { id, state: 'patched', offset: patchedMatches[0].offset, patchLength: patchedMatches[0].patchLength };
  }
  if (originalMatches.length === 1 && patchedMatches.length === 0) {
    return {
      id,
      state: 'unpatched',
      offset: originalMatches[0].offset,
      patchLength: originalMatches[0].patchLength,
      patchBytes: originalMatches[0].patchBytes,
    };
  }
  if (originalMatches.length === 0 && patchedMatches.length === 0) {
    return { id, state: 'missing', offset: null, patchLength: null };
  }
  return { id, state: 'unknown', offset: null, patchLength: null };
}

function inspectRegionSlice(scanSlice, baseOffset = 0, size = null) {
  const matches = collectRegionMatches(scanSlice, baseOffset);
  const common = {
    architecture: 'x64',
    ...(size === null ? {} : { size }),
  };
  const gates = {
    auth: summarizeGate('auth', matches.auth.original, matches.auth.patched),
    freeTier: summarizeGate('freeTier', matches.freeTier.original, matches.freeTier.patched),
  };
  if (matches.freeTier.invalid > 0) {
    // A "free-tier" signature that does not decode as the known gate is treated as unknown,
    // never as a binary that simply lacks the gate.
    gates.freeTier = { id: 'freeTier', state: 'unknown', offset: null, patchLength: null };
  }

  // The auth gate is required; the free-tier gate is optional for older/other binaries that do not contain it.
  if (gates.auth.state === 'unknown' || gates.auth.state === 'missing' || gates.freeTier.state === 'unknown') {
    return { state: 'unknown', offset: null, patchLength: null, ...common, gates };
  }

  const activeGates = [gates.auth, gates.freeTier].filter(gate => gate.state !== 'missing');
  const patchedCount = activeGates.filter(gate => gate.state === 'patched').length;
  let state = 'unknown';
  if (patchedCount === 0) state = 'unpatched';
  else if (patchedCount === activeGates.length) state = 'patched';
  else state = 'partial';

  const result = {
    state,
    offset: gates.auth.offset,
    patchLength: gates.auth.patchLength,
    ...common,
    gates,
  };
  if (state === 'unpatched' && gates.auth.patchBytes) result.patchBytes = gates.auth.patchBytes;
  return result;
}

/**
 * Inspect an in-memory buffer (restricted to .text if valid x64 PE, or full buffer for synthetic buffers).
 */
function inspectBuffer(data) {
  const pe = parsePeInfo(data);
  if (pe && !pe.isX64) {
    return { state: 'unsupported', offset: null, architecture: pe.architecture };
  }

  let scanSlice = data;
  let baseOffset = 0;
  if (pe && pe.textSection && pe.textSection.rawSize > 0) {
    const end = Math.min(data.length, pe.textSection.rawPtr + pe.textSection.rawSize);
    if (pe.textSection.rawPtr < end) {
      scanSlice = data.subarray(pe.textSection.rawPtr, end);
      baseOffset = pe.textSection.rawPtr;
    }
  }

  return inspectRegionSlice(scanSlice, baseOffset);
}

/**
 * Read exactly `length` bytes at `position`; returns the number of bytes actually read.
 */
function readFullySync(fd, buffer, length, position) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buffer, total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

/**
 * fsync a file so a following rename cannot expose unflushed data after a crash.
 */
function fsyncFileSync(filePath) {
  const fd = fs.openSync(filePath, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function copyFileDurableSync(src, dst, flags) {
  fs.copyFileSync(src, dst, flags);
  fsyncFileSync(dst);
}

/**
 * Inspect a binary file on disk by reading only PE headers and the .text section when present.
 */
function inspectBinaryFile(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const pe = parsePeInfo(fd);
    if (pe && !pe.isX64) {
      return { state: 'unsupported', offset: null, architecture: pe.architecture, size: stat.size };
    }

    if (pe && pe.textSection && pe.textSection.rawSize > 0 && pe.textSection.rawPtr < stat.size) {
      const readLen = Math.min(pe.textSection.rawSize, stat.size - pe.textSection.rawPtr);
      const textBuf = Buffer.allocUnsafe(readLen);
      const totalRead = readFullySync(fd, textBuf, readLen, pe.textSection.rawPtr);
      if (totalRead === readLen) {
        return inspectRegionSlice(textBuf, pe.textSection.rawPtr, stat.size);
      }
      // A short read must not be scanned as a truncated slice; fall back to a full read.
    }

    const fullBuf = fs.readFileSync(filePath);
    return { ...inspectBuffer(fullBuf), size: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Check whether the target language_server.exe (matching managerPath) is currently running on Windows.
 */
function checkManagerRunning(managerPath, options = {}) {
  if (!managerPath) return { running: false, pids: [] };
  const platform = options.platform || os.platform();
  if (platform !== 'win32') return { running: false, pids: [] };

  const execFn = options.execFileSync || execFileSync;
  const resolvedTarget = path.resolve(managerPath).toLowerCase();
  const imageName = path.basename(managerPath);
  try {
    const out = execFn(
      'tasklist',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 2500, windowsHide: true }
    );
    const lowerImg = imageName.toLowerCase();
    const pids = [];
    for (const rawLine of String(out || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('"')) continue;
      const m = line.match(/^"([^"]+)","(\d+)"/);
      if (m && m[1].toLowerCase() === lowerImg) pids.push(Number(m[2]));
    }
    if (pids.length === 0) return { running: false, pids: [] };

    // Filter by ExecutablePath so another installation or isolated test binary is not falsely flagged
    try {
      const safeName = imageName.replace(/'/g, "''");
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
        return { running: matchedPids.length > 0, pids: matchedPids };
      }
    } catch (_) {}

    // If process-path inspection failed, probe write access: a running executable is locked by Windows.
    try {
      const probeFd = fs.openSync(managerPath, 'r+');
      try { fs.closeSync(probeFd); } catch (_) {}
      return { running: false, pids: [] };
    } catch (probeError) {
      const code = probeError && probeError.code;
      if (code === 'EBUSY' || code === 'ETXTBSY') {
        return { running: true, pids };
      }
      // EPERM/EACCES can simply mean a read-only or non-writable file, not a running process.
      return { running: false, pids: [] };
    }
  } catch (_) {
    return { running: false, pids: [] };
  }
}

function serializeGateStatus(gate) {
  if (!gate) return null;
  return { state: gate.state, offset: gate.offset, patchLength: gate.patchLength };
}

function buildStatusRecord(managerPath, scan) {
  const backupPath = managerPath + BACKUP_SUFFIX;
  return {
    found: true,
    managerPath,
    backupPath,
    version: readAntigravityVersion(managerPath),
    backupExists: fs.existsSync(backupPath),
    state: scan.state,
    size: scan.size,
    architecture: scan.architecture,
    gates: scan.gates ? {
      auth: serializeGateStatus(scan.gates.auth),
      freeTier: serializeGateStatus(scan.gates.freeTier),
    } : null,
  };
}

function getRegionStatus(inputPath) {
  const managerPath = resolveManagerPath(inputPath) || (!inputPath ? findManagerBinary() : null);
  if (!managerPath) {
    return {
      found: false,
      managerPath: null,
      backupPath: null,
      version: null,
      backupExists: false,
      state: 'missing',
      size: null,
      architecture: null,
      gates: null,
    };
  }
  const scan = inspectBinaryFile(managerPath);
  return buildStatusRecord(managerPath, scan);
}

/**
 * Verify that two files are identical outside the given [offset, offset + length) ranges.
 * Compares in fixed-size chunks so large binaries (hundreds of MB) are never loaded whole.
 */
function filesEqualExceptRanges(currentPath, backupPath, ranges) {
  let sizeCurrent;
  let sizeBackup;
  try {
    sizeCurrent = fs.statSync(currentPath).size;
    sizeBackup = fs.statSync(backupPath).size;
  } catch (_) {
    return false;
  }
  if (sizeCurrent !== sizeBackup) return false;

  const size = sizeCurrent;
  const clamped = [];
  for (const range of ranges || []) {
    const offset = Number(range && range.offset);
    const length = Number(range && range.length);
    if (!Number.isFinite(offset) || !Number.isFinite(length) || length <= 0) continue;
    const start = Math.max(0, Math.min(offset, size));
    const end = Math.max(0, Math.min(offset + length, size));
    if (end > start) clamped.push({ start, end });
  }
  clamped.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of clamped) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }

  const gaps = [];
  let position = 0;
  for (const range of merged) {
    if (range.start > position) gaps.push([position, range.start]);
    position = Math.max(position, range.end);
  }
  if (position < size) gaps.push([position, size]);

  const chunkSize = 1024 * 1024;
  const bufA = Buffer.allocUnsafe(chunkSize);
  const bufB = Buffer.allocUnsafe(chunkSize);
  const fdA = fs.openSync(currentPath, 'r');
  let fdB = null;
  try {
    fdB = fs.openSync(backupPath, 'r');
    for (const [start, end] of gaps) {
      let pos = start;
      while (pos < end) {
        const len = Math.min(chunkSize, end - pos);
        if (readFullySync(fdA, bufA, len, pos) !== len) return false;
        if (readFullySync(fdB, bufB, len, pos) !== len) return false;
        if (Buffer.compare(bufA.subarray(0, len), bufB.subarray(0, len)) !== 0) return false;
        pos += len;
      }
    }
    return true;
  } finally {
    try { fs.closeSync(fdA); } catch (_) {}
    if (fdB !== null) {
      try { fs.closeSync(fdB); } catch (_) {}
    }
  }
}

function gatesMatchLayout(currentGates, backupGates) {
  const ids = new Set([...Object.keys(currentGates || {}), ...Object.keys(backupGates || {})]);
  for (const id of ids) {
    const current = currentGates ? currentGates[id] : null;
    const backup = backupGates ? backupGates[id] : null;
    const currentState = current ? current.state : 'missing';
    const backupState = backup ? backup.state : 'missing';
    if (currentState === 'missing' || backupState === 'missing') {
      if (currentState !== backupState) return false;
      continue;
    }
    if (current.offset !== backup.offset || current.patchLength !== backup.patchLength) return false;
  }
  return true;
}

function applyRegionPatch(inputPath) {
  const managerPath = resolveManagerPath(inputPath);
  if (!managerPath) throw new Error('فایل language_server.exe آنتی‌گراویتی پیدا نشد.');

  const releaseLock = acquireFileLock(managerPath + LOCK_SUFFIX);
  try {
    if (checkManagerRunning(managerPath).running) {
      throw new Error('پروسس language_server.exe هنوز در حال اجراست؛ ابتدا Antigravity را کاملاً ببندید.');
    }

    const scan = inspectBinaryFile(managerPath);
    if (scan.state === 'patched') {
      return { success: true, alreadyPatched: true, status: buildStatusRecord(managerPath, scan) };
    }
    if (scan.state !== 'unpatched' && scan.state !== 'partial') {
      throw new Error('این نسخه از Antigravity پشتیبانی نمی‌شود.');
    }

    const gates = scan.gates || {};
    const pending = Object.values(gates)
      .filter(gate => gate && gate.state === 'unpatched')
      .sort((a, b) => a.offset - b.offset);
    if (pending.length === 0 || !gates.auth || gates.auth.state === 'missing') {
      throw new Error('الگوی پچ معتبر نیست؛ برای جلوگیری از تغییر فایل، عملیات متوقف شد.');
    }
    for (const gate of pending) {
      if (!Buffer.isBuffer(gate.patchBytes) || gate.patchBytes.length !== gate.patchLength) {
        throw new Error('الگوی پچ معتبر نیست؛ برای جلوگیری از تغییر فایل، عملیات متوقف شد.');
      }
    }

    const backupPath = managerPath + BACKUP_SUFFIX;
    let createdBackup = false;

    if (fs.existsSync(backupPath)) {
      const backupScan = inspectBinaryFile(backupPath);
      if (backupScan.state !== 'unpatched') {
        throw new Error('فایل پشتیبان موجود معتبر نیست؛ برای جلوگیری از تخریب فایل، عملیات متوقف شد.');
      }
      if (scan.state === 'unpatched') {
        // Always synchronize backup with the current unpatched binary so stale backups from updates never block restore
        const tmpBak = backupPath + '.agytmp';
        try {
          copyFileDurableSync(managerPath, tmpBak);
          fs.renameSync(tmpBak, backupPath);
        } catch (err) {
          try { if (fs.existsSync(tmpBak)) fs.unlinkSync(tmpBak); } catch (_) {}
          throw err;
        }
      } else {
        // Partial patch: keep the pristine backup, but verify it is the original counterpart of this binary.
        const patchedRanges = Object.values(gates)
          .filter(gate => gate.state === 'patched')
          .map(gate => ({ offset: gate.offset, length: gate.patchLength }));
        if (
          !gatesMatchLayout(gates, backupScan.gates) ||
          backupScan.size !== scan.size ||
          !filesEqualExceptRanges(managerPath, backupPath, patchedRanges)
        ) {
          throw new Error('نسخهٔ پشتیبان با فایل فعلی تطبیق ندارد؛ عملیات متوقف شد.');
        }
      }
    } else {
      if (scan.state === 'partial') {
        throw new Error('فایل فعلی بخشی از پچ را دارد و نسخهٔ پشتیبان اصلی موجود نیست؛ ابتدا فایل اصلی را بازگردانی کنید.');
      }
      fs.copyFileSync(managerPath, backupPath, fs.constants.COPYFILE_EXCL);
      try {
        fsyncFileSync(backupPath);
      } catch (err) {
        try { if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath); } catch (_) {}
        throw err;
      }
      createdBackup = true;
    }

    const rollback = () => {
      try {
        if (fs.existsSync(backupPath)) {
          const tmpRollback = managerPath + '.agytmp';
          copyFileDurableSync(backupPath, tmpRollback);
          fs.renameSync(tmpRollback, managerPath);
        }
      } catch (_) {}
      if (createdBackup) {
        try { if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath); } catch (_) {}
      }
    };

    let fd = null;
    try {
      fd = fs.openSync(managerPath, 'r+');
      for (const gate of pending) {
        fs.writeSync(fd, gate.patchBytes, 0, gate.patchBytes.length, gate.offset);
      }
      fs.fsyncSync(fd);
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) {}
        fd = null;
      }
      rollback();
      throw error;
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) {}
      }
    }

    // Re-read the patched binary: a silent write failure (file lock, antivirus, disk issue) must
    // never be reported as success.
    const verified = inspectBinaryFile(managerPath);
    const verifiedGates = verified.gates || {};
    const expectedGates = Object.values(gates).filter(gate => gate.state !== 'missing');
    const verifiedOk = verified.state === 'patched'
      && expectedGates.every(gate => {
        const next = verifiedGates[gate.id];
        return next
          && next.state === 'patched'
          && next.offset === gate.offset
          && next.patchLength === gate.patchLength;
      });
    if (!verifiedOk) {
      rollback();
      throw new Error('نوشتن پچ تأیید نشد؛ احتمالاً فایل قفل است یا برنامه در حال اجراست. Antigravity را ببندید و دوباره تلاش کنید.');
    }

    return { success: true, alreadyPatched: false, status: buildStatusRecord(managerPath, verified) };
  } finally {
    releaseLock();
  }
}

function restoreRegionPatch(inputPath) {
  const managerPath = resolveManagerPath(inputPath);
  if (!managerPath) throw new Error('فایل language_server.exe آنتی‌گراویتی پیدا نشد.');

  const releaseLock = acquireFileLock(managerPath + LOCK_SUFFIX);
  try {
    if (checkManagerRunning(managerPath).running) {
      throw new Error('پروسس language_server.exe هنوز در حال اجراست؛ ابتدا Antigravity را کاملاً ببندید.');
    }

    const backupPath = managerPath + BACKUP_SUFFIX;
    if (!fs.existsSync(backupPath)) throw new Error('نسخهٔ پشتیبان برای این فایل پیدا نشد.');

    const currentScan = inspectBinaryFile(managerPath);
    if (currentScan.state !== 'patched' && currentScan.state !== 'partial') {
      throw new Error('فایل فعلی امضای پچ‌شدهٔ شناخته‌شده ندارد؛ برای جلوگیری از بازگردانی نسخهٔ نامرتبط، عملیات متوقف شد.');
    }

    const backupScan = inspectBinaryFile(backupPath);
    if (
      backupScan.size !== currentScan.size ||
      backupScan.state !== 'unpatched' ||
      !gatesMatchLayout(currentScan.gates, backupScan.gates)
    ) {
      throw new Error('نسخهٔ پشتیبان با فایل فعلی تطبیق ندارد؛ بازگردانی خودکار انجام نشد.');
    }

    const patchedRanges = Object.values(currentScan.gates || {})
      .filter(gate => gate && gate.state === 'patched')
      .map(gate => ({ offset: gate.offset, length: gate.patchLength }));
    if (patchedRanges.length === 0 || !filesEqualExceptRanges(managerPath, backupPath, patchedRanges)) {
      throw new Error('نسخهٔ پشتیبان متعلق به همین نسخهٔ فایل نیست؛ بازگردانی متوقف شد.');
    }

    const tempPath = managerPath + '.agytmp';
    try {
      copyFileDurableSync(backupPath, tempPath);
      fs.renameSync(tempPath, managerPath);
    } catch (error) {
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (_) {}
      throw error;
    }

    // Remove backup after successful restore so the user can re-patch cleanly without deadlock
    try {
      if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
    } catch (_) {}

    const nextScan = { ...backupScan, state: 'unpatched' };
    return { success: true, status: buildStatusRecord(managerPath, nextScan) };
  } finally {
    releaseLock();
  }
}

module.exports = {
  findManagerBinary,
  resolveManagerPath,
  resolveResourcesDir,
  findRegistryInstallRoots,
  readAsarHeader,
  readAsarEntry,
  readAntigravityVersion,
  compareVersionStrings,
  parsePeInfo,
  inspectBuffer,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
  acquireFileLock,
};
