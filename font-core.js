const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { findRegistryInstallRoots, readAsarEntry, readAsarHeader, acquireFileLock } = require('./region-patcher');

const PROJECT_FONTS_DIR = path.join(__dirname, 'fonts');
const INJECTION_MARKER = '/* === ANTIGRAVITY FONT PATCHER === */';
const PATCH_SCHEMA_VERSION = 10;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 72;
const MIN_LINE_HEIGHT = 1.2;
const MAX_LINE_HEIGHT = 2.4;
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const HASH_CACHE_LIMIT = 64;
const HASH_CACHE = new Map();

function expandEnvVars(value, env = process.env) {
  const sourceEnv = env || {};
  return String(value || '').replace(/%([^%]+)%/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(sourceEnv, name)) return sourceEnv[name];
    const lower = String(name).toLowerCase();
    const key = Object.keys(sourceEnv).find(entry => entry.toLowerCase() === lower);
    return key !== undefined ? sourceEnv[key] : match;
  });
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && SEMVER_REGEX.test(pkg.version.trim())) {
      return pkg.version.trim();
    }
  } catch (e) {}
  return '1.11.0';
}

const APP_VERSION = readPackageVersion();

function parseSemver(version) {
  if (typeof version !== 'string') return null;
  const match = version.trim().replace(/^v/i, '').match(SEMVER_REGEX);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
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
      if (numA && numB) return Number(segA) > Number(segB) ? 1 : -1;
      if (numA !== numB) return numA ? -1 : 1;
      return segA > segB ? 1 : -1;
    }
  }
  return 0;
}

const CHAT_SIZE_SELECTORS = Object.freeze([
  '[data-ag-chat-pane="1"]',
  '[data-testid="agent-input-box"]',
  '[id="antigravity.agentSidePanelInputBox"]',
  '.surface-composer-card',
  '.interactive-session',
  '.interactive-item-container',
  '.chat-markdown-part',
  '.chat-editor-container',
  '[class*="cascade"]',
  '[class*="chat-widget"]',
  '[class*="chat-container"]',
  '[class*="chat-response"]',
  '[class*="chat-message"]',
  '[class*="conversation-"]',
  '[data-view-id*="chat"]',
  '[data-view-id*="cascade"]',
  '[data-view-id*="agent"]',
]);

const DEFAULT_CONFIG = Object.freeze({
  uiFont: 'Vazirmatn',
  uiFontWeight: 400,
  codeFont: 'JetBrains Mono, Consolas, monospace',
  uiFontSize: '15px',
  chatLineHeight: 1.65,
  chatRtl: false,
  chatInputRtl: false,
});

// Longest keys first so "extrabold"/"semibold"/"extralight" match before "bold"/"light"
const WEIGHT_ENTRIES = [
  ['extralight', 200],
  ['extrabold', 800],
  ['semibold', 600],
  ['thin', 100],
  ['light', 300],
  ['regular', 400],
  ['medium', 500],
  ['bold', 700],
  ['black', 900],
];

/**
 * Determine CSS font-weight from a font file stem.
 */
function detectFontWeight(fontName) {
  const lower = fontName.toLowerCase();
  for (const [key, value] of WEIGHT_ENTRIES) {
    if (lower.includes(key)) return value;
  }
  return 400;
}

/**
 * Group font files into unified families without weights.
 */
function detectFamilyAndWeight(fontName) {
  const lower = fontName.toLowerCase();

  if (lower.includes('vazirmatn')) {
    return { family: 'Vazirmatn', weight: detectFontWeight(fontName) };
  }
  if (lower === 'sahel-vf') {
    return { family: 'Sahel', weight: '100 900' };
  }
  if (lower === 'sahel' || lower.startsWith('sahel-')) {
    return { family: 'Sahel', weight: detectFontWeight(fontName) };
  }
  if (lower.startsWith('notosansarabic')) {
    return { family: 'NotoSansArabic', weight: detectFontWeight(fontName) };
  }
  if (lower.startsWith('ibmplexsansarabic')) {
    return { family: 'IBMPlexSansArabic', weight: detectFontWeight(fontName) };
  }
  if (lower.startsWith('mikhak')) {
    return { family: 'Mikhak', weight: detectFontWeight(fontName) };
  }
  if (lower.startsWith('samim')) {
    return { family: 'Samim', weight: detectFontWeight(fontName) };
  }

  const stripped = fontName.replace(/[-_ ](?:thin|extralight|light|regular|medium|semibold|bold|extrabold|black|vf)$/i, '');
  const weight = stripped !== fontName
    ? (lower.endsWith('vf') ? '100 900' : detectFontWeight(fontName))
    : 400;

  return { family: stripped || fontName, weight };
}

/**
 * Scan local .ttf/.otf font files inside categorized family subfolders (and root fallback).
 */
function scanLocalFonts(fontsDir = PROJECT_FONTS_DIR) {
  if (!fs.existsSync(fontsDir)) return [];

  const entries = [];
  const dirItems = fs.readdirSync(fontsDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  const pushFontFile = (relFile, categoryFolder) => {
    const ext = path.extname(relFile).toLowerCase();
    if (ext !== '.ttf' && ext !== '.otf') return;

    const baseName = path.basename(relFile);
    const name = path.parse(baseName).name;
    const format = ext === '.ttf' ? 'truetype' : 'opentype';
    const detected = detectFamilyAndWeight(name);
    const family = categoryFolder || detected.family;
    const weight = detected.weight;

    entries.push({
      file: relFile.replace(/\\/g, '/'),
      name,
      ext: ext.slice(1),
      format,
      family,
      weight,
    });
  };

  for (const item of dirItems) {
    if (item.isDirectory()) {
      const subDir = path.join(fontsDir, item.name);
      const subFiles = fs.readdirSync(subDir, { withFileTypes: true })
        .filter(sub => sub.isFile())
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const sub of subFiles) {
        pushFontFile(path.posix.join(item.name, sub.name), item.name);
      }
    } else if (item.isFile()) {
      pushFontFile(item.name, null);
    }
  }

  return entries;
}

function getFontFamiliesFromEntries(entries) {
  const families = Array.from(new Set(entries.map(e => e.family)));

  families.sort((a, b) => {
    const aVazir = a.toLowerCase() === 'vazirmatn';
    const bVazir = b.toLowerCase() === 'vazirmatn';
    if (aVazir && !bVazir) return -1;
    if (!aVazir && bVazir) return 1;
    return a.localeCompare(b);
  });

  return families;
}

/**
 * Return unique UI font family names with Vazirmatn prioritized first.
 */
function getFontFamilies(fontsDir = PROJECT_FONTS_DIR) {
  return getFontFamiliesFromEntries(scanLocalFonts(fontsDir));
}

function getFontWeightsByFamilyFromEntries(entries) {
  const map = new Map();

  for (const entry of entries) {
    if (!map.has(entry.family)) map.set(entry.family, new Set());
    const bucket = map.get(entry.family);
    if (typeof entry.weight === 'string' && entry.weight.includes(' ')) {
      [300, 400, 500, 600, 700].forEach(w => bucket.add(w));
    } else {
      const n = Number(entry.weight);
      if (Number.isFinite(n) && n >= 100 && n <= 900) bucket.add(n);
    }
  }

  const result = {};
  for (const [family, set] of map.entries()) {
    const sorted = Array.from(set).sort((a, b) => a - b);
    result[family] = sorted.length > 0 ? sorted : [400];
  }
  return result;
}

/**
 * Return sorted available numeric CSS weights for each local font family.
 */
function getFontWeightsByFamily(fontsDir = PROJECT_FONTS_DIR) {
  return getFontWeightsByFamilyFromEntries(scanLocalFonts(fontsDir));
}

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
 * Derive all patch-related paths inside Antigravity's resources directory.
 */
function getPaths(asarPath) {
  const resolvedAsar = path.resolve(asarPath);
  const resourcesDir = path.dirname(resolvedAsar);
  return {
    asarPath: resolvedAsar,
    resourcesDir,
    backupPath: path.join(resourcesDir, 'app.asar.backup'),
    configPath: path.join(resourcesDir, 'font-config.json'),
    metaPath: path.join(resourcesDir, 'font-patch-meta.json'),
    inspectPath: path.join(resourcesDir, 'font-inspect.json'),
    workDir: path.join(resourcesDir, 'app_working'),
    tempAsarPath: path.join(resourcesDir, 'app.asar.tmp'),
    targetFontsDir: path.join(resourcesDir, 'antigravity-fonts'),
  };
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

function sanitizeFontValue(value, fallback, strict = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') {
    if (strict) throw new Error('نام فونت باید یک رشته باشد.');
    return fallback;
  }

  const trimmed = value.trim();
  if (!trimmed) return fallback;

  if (/[{};:<>\r\n\\"']/.test(trimmed)) {
    if (strict) throw new Error('نام فونت شامل کاراکترهای غیرمجاز است.');
    return fallback;
  }
  return trimmed;
}

function normalizeFontSize(value, fallback = DEFAULT_CONFIG.uiFontSize, strict = false) {
  if (value === undefined || value === null || value === '') return fallback;

  const raw = String(value).trim();
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*(?:px)?$/i);
  if (!match) {
    if (strict) throw new Error(`اندازهٔ فونت نامعتبر است: "${raw}". عددی بین ${MIN_FONT_SIZE} تا ${MAX_FONT_SIZE} وارد کنید.`);
    return fallback;
  }

  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < MIN_FONT_SIZE || num > MAX_FONT_SIZE) {
    if (strict) throw new Error(`اندازهٔ فونت باید بین ${MIN_FONT_SIZE} تا ${MAX_FONT_SIZE} باشد.`);
    return fallback;
  }

  return `${num}px`;
}

function normalizeFontWeight(value, fallback = DEFAULT_CONFIG.uiFontWeight, strict = false) {
  if (value === undefined || value === null || value === '') return fallback;

  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    const namedMap = {
      thin: 100,
      extralight: 200,
      light: 300,
      normal: 400,
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      extrabold: 800,
      black: 900,
    };
    if (namedMap[lower] !== undefined) return namedMap[lower];
  }

  const num = Number(String(value).trim());
  if (!Number.isFinite(num) || num < 100 || num > 900) {
    if (strict) throw new Error(`وزن فونت نامعتبر است: "${value}". مقداری بین 100 تا 900 وارد کنید.`);
    return fallback;
  }

  return Math.round(num / 100) * 100 || 400;
}

function normalizeLineHeight(value, fallback = DEFAULT_CONFIG.chatLineHeight, strict = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const raw = String(value).trim().toLowerCase();
  if (raw === 'default' || raw === 'auto' || raw === 'normal') return fallback;

  const num = Number(raw);
  if (!Number.isFinite(num) || num < MIN_LINE_HEIGHT || num > MAX_LINE_HEIGHT) {
    if (strict) {
      throw new Error(`فاصلهٔ خط نامعتبر است: "${value}". عددی بین ${MIN_LINE_HEIGHT} تا ${MAX_LINE_HEIGHT} وارد کنید.`);
    }
    return fallback;
  }
  return Math.round(num * 100) / 100;
}

function normalizeRtlMode(value, fallback = false, strict = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const lower = String(value).trim().toLowerCase();
  if (lower === 'auto' || lower === 'smart') return 'auto';
  if (lower === 'true' || lower === 'rtl' || lower === 'on' || lower === '1') return true;
  if (lower === 'false' || lower === 'off' || lower === 'ltr' || lower === '0') return false;
  if (strict) {
    throw new Error(`حالت جهت نامعتبر است: "${value}". مقدار false، true یا "auto" مجاز است.`);
  }
  return fallback;
}

/**
 * Validate and normalize config object for safe CSS interpolation and storage.
 */
function normalizeConfig(input = {}, { strict = false } = {}) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    uiFont: sanitizeFontValue(source.uiFont, DEFAULT_CONFIG.uiFont, strict),
    uiFontWeight: normalizeFontWeight(source.uiFontWeight, DEFAULT_CONFIG.uiFontWeight, strict),
    codeFont: sanitizeFontValue(source.codeFont, DEFAULT_CONFIG.codeFont, strict),
    uiFontSize: normalizeFontSize(source.uiFontSize, DEFAULT_CONFIG.uiFontSize, strict),
    chatLineHeight: normalizeLineHeight(source.chatLineHeight, DEFAULT_CONFIG.chatLineHeight, strict),
    chatRtl: normalizeRtlMode(source.chatRtl, DEFAULT_CONFIG.chatRtl, strict),
    chatInputRtl: normalizeRtlMode(source.chatInputRtl, DEFAULT_CONFIG.chatInputRtl, strict),
  };
}

function loadConfig(asarPath) {
  if (!asarPath) return { ...DEFAULT_CONFIG };
  const { configPath } = getPaths(asarPath);
  if (!fs.existsSync(configPath)) return { ...DEFAULT_CONFIG };

  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return normalizeConfig(parsed, { strict: false });
  } catch (e) {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(asarPath, rawConfig) {
  if (!asarPath) throw new Error('مسیر app.asar آنتی‌گراویتی پیدا نشد.');
  const { configPath } = getPaths(asarPath);
  const current = loadConfig(asarPath);
  const merged = {
    uiFont: rawConfig.uiFont !== undefined ? rawConfig.uiFont : current.uiFont,
    uiFontWeight: rawConfig.uiFontWeight !== undefined ? rawConfig.uiFontWeight : current.uiFontWeight,
    codeFont: rawConfig.codeFont !== undefined ? rawConfig.codeFont : current.codeFont,
    uiFontSize: rawConfig.uiFontSize !== undefined ? rawConfig.uiFontSize : current.uiFontSize,
    chatLineHeight: rawConfig.chatLineHeight !== undefined ? rawConfig.chatLineHeight : current.chatLineHeight,
    chatRtl: rawConfig.chatRtl !== undefined ? normalizeRtlMode(rawConfig.chatRtl, current.chatRtl, true) : current.chatRtl,
    chatInputRtl: rawConfig.chatInputRtl !== undefined ? normalizeRtlMode(rawConfig.chatInputRtl, current.chatInputRtl, true) : current.chatInputRtl,
  };
  const normalized = normalizeConfig(merged, { strict: true });
  fs.writeFileSync(configPath, JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
}

/**
 * Pure @font-face CSS generator shared by Node GUI and Electron runtime injection.
 * Must stay self-contained so .toString() can be embedded into main.js.
 */
function buildFontFaceRules(entries, urlPrefix, extraFontName) {
  if (!entries || entries.length === 0) return '';

  const prefix = urlPrefix || 'font://local/';
  function escapeCssString(value) {
    return String(value || '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/[\r\n]/g, ' ')
      .replace(/</g, '\\3c ');
  }
  function encodeRelPath(relPath) {
    return String(relPath).split('/').map(encodeURIComponent).join('/');
  }
  function formatRule(family, file, format, weight) {
    return "@font-face {\n" +
      "  font-family: '" + escapeCssString(family) + "';\n" +
      "  src: url('" + prefix + encodeRelPath(file) + "') format('" + escapeCssString(format) + "');\n" +
      "  font-weight: " + weight + ";\n" +
      "  font-style: normal;\n" +
      "  font-display: swap;\n" +
      "}";
  }

  const rules = entries.map(function(entry) {
    return formatRule(entry.family, entry.file, entry.format, entry.weight);
  });

  // Backwards-compatibility: if config references an individual file stem (e.g. "Sahel-Bold")
  if (extraFontName) {
    const lowerExtra = extraFontName.toLowerCase();
    const hasFamily = entries.some(function(e) { return e.family.toLowerCase() === lowerExtra; });
    if (!hasFamily) {
      const exact = entries.find(function(e) { return e.name.toLowerCase() === lowerExtra; });
      if (exact) {
        rules.push(formatRule(exact.name, exact.file, exact.format, 'normal'));
      }
    }
  }

  return rules.join('\n\n');
}

/**
 * Build @font-face CSS rules from scanned font entries.
 */
function buildFontFaceCSS(entries, urlPrefix = '/fonts/', extraFontName = null) {
  return buildFontFaceRules(entries, urlPrefix, extraFontName);
}

/**
 * Pure CSS builder shared by Node verification and the Electron runtime injection.
 * Applies uiFont globally across the entire UI, while restricting uiFontSize to the conversation window.
 * Must stay self-contained so buildCssFromSpec.toString() can be embedded into main.js.
 */
function buildCssFromSpec(entries, rawConfig, options) {
  const cfg = rawConfig || {};
  const opts = options || {};
  const uiFont = typeof cfg.uiFont === 'string' && cfg.uiFont.trim() ? cfg.uiFont.trim() : 'Vazirmatn';
  const rawWeight = Number(cfg.uiFontWeight);
  const uiFontWeight = Number.isFinite(rawWeight) && rawWeight >= 100 && rawWeight <= 900 ? rawWeight : 400;
  const codeFont = typeof cfg.codeFont === 'string' && cfg.codeFont.trim()
    ? cfg.codeFont.trim()
    : 'JetBrains Mono, Consolas, monospace';
  const uiFontSize = typeof cfg.uiFontSize === 'string' && cfg.uiFontSize.trim() ? cfg.uiFontSize.trim() : '15px';
  const rawLineHeight = Number(cfg.chatLineHeight);
  const chatLineHeight = Number.isFinite(rawLineHeight) && rawLineHeight >= 1.2 && rawLineHeight <= 2.4
    ? Math.round(rawLineHeight * 100) / 100
    : 1.65;
  const chatRtlMode = cfg.chatRtl === 'auto' ? 'auto' : Boolean(cfg.chatRtl);
  const chatInputRtlMode = cfg.chatInputRtl === 'auto' ? 'auto' : Boolean(cfg.chatInputRtl);

  const chatSelectors = [
    '[data-ag-chat-pane="1"]',
    '[data-testid="agent-input-box"]',
    '[id="antigravity.agentSidePanelInputBox"]',
    '.surface-composer-card',
    '.interactive-session',
    '.interactive-item-container',
    '.chat-markdown-part',
    '.chat-editor-container',
    '[class*="cascade"]',
    '[class*="chat-widget"]',
    '[class*="chat-container"]',
    '[class*="chat-response"]',
    '[class*="chat-message"]',
    '[class*="conversation-"]',
    '[data-view-id*="chat"]',
    '[data-view-id*="cascade"]',
    '[data-view-id*="agent"]',
  ];

  const fontFaceCSS = buildFontFaceRules(entries, 'font://local/', uiFont);
  const safeUiFont = String(uiFont).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]/g, ' ').replace(/</g, '\\3c ');
  const uiStack = "'" + safeUiFont + "', 'Segoe UI', Tahoma, sans-serif";
  const fontExclusions = ":not(code):not(code *):not(pre):not(pre *):not(kbd):not(samp):not(.monaco-editor):not(.monaco-editor *):not(.xterm):not(.xterm *):not([class*=\"codicon\"]):not([class*=\"codicon\"] *):not([class^=\"icon-\"]):not([class*=\" icon-\"]):not([class$=\"-icon\"]):not([class*=\"-icon \"]):not([class*=\"-icon-\"]):not(.icon):not(.icon *):not([class*=\"material-icon\"]):not([class*=\"octicon\"]):not([class*=\"lucide\"]):not(svg):not(svg *)";
  const sizeExclusions = ":not(h1):not(h1 *):not(h2):not(h2 *):not(h3):not(h3 *):not(h4):not(h4 *):not(h5):not(h5 *):not(h6):not(h6 *):not(button):not(button *):not(nav):not(nav *):not(header):not(header *):not(.window-controls):not(.window-controls *):not([data-testid=\"conversation-list-sidebar\"]):not([data-testid=\"conversation-list-sidebar\"] *)" + fontExclusions;
  const codeList = "code, code *, pre, pre *, kbd, samp, .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line, .monaco-editor .margin, .monaco-editor [class*=\"mtk\"]";
  const selStr = chatSelectors.join(', ');

  let sizeRule = "";
  if (opts.forceChatSizeOnDocument) {
    sizeRule =
      "*" + sizeExclusions + " {\n" +
      "  font-size: " + uiFontSize + " !important;\n" +
      "  line-height: " + chatLineHeight + " !important;\n" +
      "}\n";
  } else {
    sizeRule =
      ":is(" + selStr + ")" + sizeExclusions + ",\n" +
      ":is(" + selStr + ") *" + sizeExclusions + " {\n" +
      "  font-size: " + uiFontSize + " !important;\n" +
      "  line-height: " + chatLineHeight + " !important;\n" +
      "}\n";
  }

  function rtlPropsFor(mode) {
    if (mode === 'auto') {
      return "  unicode-bidi: plaintext !important;\n  text-align: start !important;\n";
    }
    return "  direction: rtl !important;\n  text-align: right !important;\n";
  }

  let rtlRule = "";
  const inputBoxStr = "[data-testid=\"agent-input-box\"], [id=\"antigravity.agentSidePanelInputBox\"], .surface-composer-card, .chat-editor-container";
  const inputKeepExclusion = ":not([data-testid=\"agent-input-box\"]):not([data-testid=\"agent-input-box\"] *):not([id=\"antigravity.agentSidePanelInputBox\"]):not([id=\"antigravity.agentSidePanelInputBox\"] *):not(.surface-composer-card):not(.surface-composer-card *):not(.chat-editor-container):not(.chat-editor-container *):not(textarea):not([contenteditable=\"true\"]):not([contenteditable=\"true\"] *):not([role=\"textbox\"]):not([role=\"textbox\"] *)";
  const uiCtrlExclusion = ":not(button):not(button *):not(nav):not(nav *):not(header):not(header *):not(.window-controls):not(.window-controls *):not([data-testid=\"conversation-list-sidebar\"]):not([data-testid=\"conversation-list-sidebar\"] *):not(pre):not(pre *):not(code):not(code *)";
  const ltrKeep = "pre, pre *, code, code *, kbd, samp, .monaco-editor, .monaco-editor *, .xterm, .xterm *";

  if (chatRtlMode) {
    const convTargets = "p, li, ol, ul, blockquote, h1, h2, h3, h4, h5, h6, table, td, th, [class*=\"prose\"], .markdown-body";
    const convExclusions = uiCtrlExclusion + inputKeepExclusion;

    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n:is(" + convTargets + ")" + convExclusions + " {\n" +
        rtlPropsFor(chatRtlMode) +
        "}\n";
    } else {
      rtlRule +=
        "\n:is(" + selStr + ") :is(" + convTargets + ")" + convExclusions + " {\n" +
        rtlPropsFor(chatRtlMode) +
        "}\n";
    }
  }

  if (chatInputRtlMode) {
    const inputInner = "textarea, [contenteditable=\"true\"], [role=\"textbox\"], input[type=\"text\"], p, div[data-slate-node]";
    const inputDirect =
      ":is(" + inputBoxStr + ") :is(" + inputInner + ")" + uiCtrlExclusion + ",\n" +
      ":is(" + inputBoxStr + "):is(textarea, [contenteditable=\"true\"], [role=\"textbox\"]),\n" +
      ":is(" + selStr + ") :is(textarea, [contenteditable=\"true\"], [role=\"textbox\"])" + uiCtrlExclusion;

    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n" + inputDirect + ",\n" +
        ":is(textarea, [contenteditable=\"true\"], [role=\"textbox\"])" + uiCtrlExclusion + " {\n" +
        rtlPropsFor(chatInputRtlMode) +
        "}\n";
    } else {
      rtlRule +=
        "\n" + inputDirect + " {\n" +
        rtlPropsFor(chatInputRtlMode) +
        "}\n";
    }
  }

  if (chatRtlMode || chatInputRtlMode) {
    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n" + ltrKeep + " {\n" +
        "  direction: ltr !important;\n" +
        "  text-align: left !important;\n" +
        "}\n\n" +
        "code, kbd, samp {\n" +
        "  unicode-bidi: isolate !important;\n" +
        "}\n";
    } else {
      rtlRule +=
        "\n:is(" + selStr + ") :is(" + ltrKeep + ") {\n" +
        "  direction: ltr !important;\n" +
        "  text-align: left !important;\n" +
        "}\n\n" +
        ":is(" + selStr + ") :is(code, kbd, samp) {\n" +
        "  unicode-bidi: isolate !important;\n" +
        "}\n";
    }
  }

  let weightRule = "";
  if (uiFontWeight !== 400) {
    const boldKeep = uiFontWeight < 700
      ? ":not(strong):not(strong *):not(b):not(b *):not(h1):not(h1 *):not(h2):not(h2 *):not(h3):not(h3 *):not(h4):not(h4 *):not(h5):not(h5 *):not(h6):not(h6 *)"
      : "";
    weightRule =
      "\n*" + fontExclusions + boldKeep + " {\n" +
      "  font-weight: " + uiFontWeight + " !important;\n" +
      "}\n";
  }

  return fontFaceCSS + "\n\n" +
    "*" + fontExclusions + " {\n" +
    "  font-family: " + uiStack + " !important;\n" +
    "}\n\n" +
    codeList + " {\n" +
    "  font-family: " + codeFont + " !important;\n" +
    "}\n" +
    weightRule + "\n" +
    sizeRule +
    rtlRule;
}

/**
 * Self-contained DOM helper executed inside Electron webContents.
 * Automatically locates and tags the conversation pane (above agent-input-box)
 * without needing manual selectors, and syncs open Shadow DOM roots.
 */
function setupConversationDomFn(css, domOpts) {
  try {
    const dirFlags = domOpts || {};

    function markConversationPanes() {
      const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]');
      const anchors = document.querySelectorAll(
        '[data-testid="agent-input-box"], [id="antigravity.agentSidePanelInputBox"], .interactive-session, .chat-editor-container'
      );

      for (let i = 0; i < anchors.length; i += 1) {
        const anchor = anchors[i];
        const ar = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { width: 0, height: 0 };
        let bestPane = null;
        let cur = anchor.parentElement;

        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (sidebar && cur.contains(sidebar)) break;
          if (cur.querySelector('.window-controls, .monaco-workbench > .part.editor, .part.titlebar, .part.statusbar')) break;

          const r = cur.getBoundingClientRect ? cur.getBoundingClientRect() : { width: 0, height: 0 };
          if (ar.width > 0 && r.width > ar.width * 1.15) break;

          if (r.height > ar.height + 100 && (ar.width === 0 || r.width >= ar.width * 0.8)) {
            bestPane = cur;
          }
          cur = cur.parentElement;
        }

        if (bestPane && bestPane.getAttribute('data-ag-chat-pane') !== '1') {
          bestPane.setAttribute('data-ag-chat-pane', '1');
        }
      }
    }

    function isShadowRootAttached(sr) {
      if (!sr) return false;
      const host = sr.host;
      if (!host || typeof host.isConnected !== 'boolean') return true;
      return host.isConnected;
    }

    function getShadowRootRegistry() {
      const registry = Array.isArray(window.__agFontShadowRoots__) ? window.__agFontShadowRoots__ : (window.__agFontShadowRoots__ = []);
      for (let i = registry.length - 1; i >= 0; i -= 1) {
        if (!isShadowRootAttached(registry[i])) registry.splice(i, 1);
      }
      return registry;
    }

    function collectShadowRoots(node, out) {
      if (!node || node.nodeType !== 1) return;
      if (node.shadowRoot && out.indexOf(node.shadowRoot) === -1) out.push(node.shadowRoot);
      if (typeof node.querySelectorAll === 'function') {
        const descendants = node.querySelectorAll('*');
        for (let i = 0; i < descendants.length; i += 1) {
          const sr = descendants[i].shadowRoot;
          if (sr && out.indexOf(sr) === -1) out.push(sr);
        }
      }
    }

    function applyStyleToShadowRoot(sr, activeCss) {
      if (!sr) return;
      let st = typeof sr.getElementById === 'function' ? sr.getElementById('__ag_font_patch__') : null;
      if (!st) {
        st = document.createElement('style');
        st.id = '__ag_font_patch__';
        sr.appendChild(st);
      }
      if (st.textContent !== activeCss) st.textContent = activeCss;
    }

    function applyShadowCss(activeCss, scopeNodes) {
      const registry = getShadowRootRegistry();
      const targets = [];
      const addTarget = sr => {
        if (!isShadowRootAttached(sr)) return;
        if (registry.indexOf(sr) === -1) registry.push(sr);
        if (targets.indexOf(sr) === -1) targets.push(sr);
      };
      const cssChanged = window.__agAppliedFontCss__ !== activeCss;

      if (Array.isArray(scopeNodes)) {
        for (let i = 0; i < scopeNodes.length; i += 1) {
          const node = scopeNodes[i];
          if (node && node.nodeType === 1) {
            const found = [];
            collectShadowRoots(node, found);
            for (let j = 0; j < found.length; j += 1) addTarget(found[j]);
          }
        }
        if ((cssChanged || !window.__agShadowCssReady__) && registry.length) {
          for (let i = 0; i < registry.length; i += 1) addTarget(registry[i]);
        }
      } else {
        const found = [];
        if (document.documentElement) collectShadowRoots(document.documentElement, found);
        for (let i = 0; i < found.length; i += 1) addTarget(found[i]);
        for (let i = 0; i < registry.length; i += 1) addTarget(registry[i]);
      }

      for (let i = 0; i < targets.length; i += 1) {
        applyStyleToShadowRoot(targets[i], activeCss);
      }
      window.__agAppliedFontCss__ = activeCss;
      window.__agShadowCssReady__ = true;
    }

    function styleDiscoveredShadowRoot(sr) {
      if (!isShadowRootAttached(sr)) return;
      const registry = getShadowRootRegistry();
      if (registry.indexOf(sr) === -1) registry.push(sr);
      if (window.__agLatestFontCss__) applyStyleToShadowRoot(sr, window.__agLatestFontCss__);
    }

    function installShadowRootHook() {
      try {
        const ElementCtor = window.Element;
        if (!ElementCtor || !ElementCtor.prototype || typeof ElementCtor.prototype.attachShadow !== 'function') return;
        if (window.__agAttachShadowHooked__) return;
        const originalAttachShadow = ElementCtor.prototype.attachShadow;
        ElementCtor.prototype.attachShadow = function() {
          const sr = originalAttachShadow.apply(this, arguments);
          try {
            if (sr) {
              styleDiscoveredShadowRoot(sr);
              // Re-apply after the caller has populated (or replaced) the new shadow root's content.
              setTimeout(function() {
                try {
                  if (sr) styleDiscoveredShadowRoot(sr);
                } catch (e) {}
              }, 0);
            }
          } catch (e) {}
          return sr;
        };
        window.__agAttachShadowHooked__ = true;
      } catch (e) {}
    }

    function syncAutoDirections() {
      if (typeof document.querySelectorAll !== 'function') return;
      if (window.__agDirFlags__ && window.__agDirFlags__.autoConv) {
        const blocks = document.querySelectorAll('[data-ag-chat-pane="1"] p, [data-ag-chat-pane="1"] li, [data-ag-chat-pane="1"] blockquote, .chat-markdown-part p, .markdown-body p');
        for (let i = 0; i < blocks.length; i += 1) {
          const el = blocks[i];
          if (el.closest && el.closest('pre, code, .monaco-editor, [data-testid="agent-input-box"]')) continue;
          if (el.getAttribute('dir') !== 'auto') el.setAttribute('dir', 'auto');
        }
      }
      if (window.__agDirFlags__ && window.__agDirFlags__.autoInput) {
        const inputs = document.querySelectorAll('[data-testid="agent-input-box"] textarea, [data-testid="agent-input-box"] [contenteditable="true"], [data-testid="agent-input-box"] p, .surface-composer-card textarea, .surface-composer-card [contenteditable="true"], .chat-editor-container [contenteditable="true"]');
        for (let i = 0; i < inputs.length; i += 1) {
          if (inputs[i].getAttribute('dir') !== 'auto') inputs[i].setAttribute('dir', 'auto');
        }
      }
    }

    window.__agLatestFontCss__ = css;
    window.__agDirFlags__ = dirFlags;
    installShadowRootHook();
    markConversationPanes();
    syncAutoDirections();
    applyShadowCss(css);

    if (!window.__agFontObserver__ && document.body && typeof MutationObserver === 'function') {
      let timer = null;
      const pendingNodes = [];
      const obs = new MutationObserver(function(mutations) {
        if (Array.isArray(mutations)) {
          for (let i = 0; i < mutations.length; i += 1) {
            const added = mutations[i] && mutations[i].addedNodes;
            if (!added) continue;
            for (let j = 0; j < added.length; j += 1) pendingNodes.push(added[j]);
          }
        }
        if (timer) return;
        timer = setTimeout(function() {
          timer = null;
          const nodes = pendingNodes.splice(0, pendingNodes.length);
          markConversationPanes();
          syncAutoDirections();
          if (window.__agLatestFontCss__) applyShadowCss(window.__agLatestFontCss__, nodes);
        }, 250);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      window.__agFontObserver__ = obs;
    }
  } catch (e) {}
}

/**
 * Generate the Electron main.js injection code.
 * Reads font-config.json dynamically on dom-ready, applies font globally,
 * and scopes font-size automatically to the conversation window.
 */
function buildInjectionCode(entries, defaultConfig) {
  const safeDefault = normalizeConfig(defaultConfig, { strict: false });
  const minimalEntries = entries.map(({ file, name, format, family, weight }) => ({
    file,
    name,
    format,
    family,
    weight,
  }));

  return `
${INJECTION_MARKER}
(function() {
  try {
    const { app, protocol, net } = require('electron');
    const fs = require('fs');
    const path = require('path');
    const { pathToFileURL } = require('url');

    const EMBEDDED_CONFIG = ${JSON.stringify(safeDefault)};
    const EMBEDDED_FONTS = ${JSON.stringify(minimalEntries)};
    const WEIGHT_ENTRIES = ${JSON.stringify(WEIGHT_ENTRIES)};
    const detectFontWeight = ${detectFontWeight.toString()};
    const detectFamilyAndWeight = ${detectFamilyAndWeight.toString()};
    const buildFontFaceRules = ${buildFontFaceRules.toString()};
    const buildCssFromSpec = ${buildCssFromSpec.toString()};
    const setupConversationDomFn = ${setupConversationDomFn.toString()};

    function getFontsDir() {
      return path.join(process.resourcesPath, 'antigravity-fonts');
    }

    function getRuntimeFontEntries() {
      try {
        const fontsDir = getFontsDir();
        if (!fs.existsSync(fontsDir)) return EMBEDDED_FONTS;
        const entries = [];
        const items = fs.readdirSync(fontsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        const pushFont = (relFile, categoryFolder) => {
          const ext = path.extname(relFile).toLowerCase();
          if (ext !== '.ttf' && ext !== '.otf') return;
          const name = path.parse(path.basename(relFile)).name;
          const format = ext === '.ttf' ? 'truetype' : 'opentype';
          const detected = detectFamilyAndWeight(name);
          const family = categoryFolder || detected.family;
          const weight = detected.weight;
          entries.push({ file: relFile.replace(/\\\\/g, '/'), name, ext: ext.slice(1), format, family, weight });
        };
        for (const item of items) {
          if (item.isDirectory()) {
            const subDir = path.join(fontsDir, item.name);
            const subFiles = fs.readdirSync(subDir, { withFileTypes: true })
              .filter(sub => sub.isFile())
              .sort((a, b) => a.name.localeCompare(b.name));
            for (const sub of subFiles) pushFont(path.posix.join(item.name, sub.name), item.name);
          } else if (item.isFile()) {
            pushFont(item.name, null);
          }
        }
        return entries.length > 0 ? entries : EMBEDDED_FONTS;
      } catch (e) {
        return EMBEDDED_FONTS;
      }
    }

    function sanitizeRuntimeFont(val, fallback) {
      if (typeof val !== 'string') return fallback;
      const trimmed = val.trim();
      if (!trimmed || /[{};:<>\\r\\n\\\\"']/.test(trimmed)) return fallback;
      return trimmed;
    }

    function sanitizeRuntimeSize(val, fallback) {
      if (val === undefined || val === null) return fallback;
      const m = String(val).trim().match(/^(\\d+(?:\\.\\d+)?)\\s*(?:px)?$/i);
      if (!m) return fallback;
      const n = Number(m[1]);
      if (!Number.isFinite(n) || n < ${MIN_FONT_SIZE} || n > ${MAX_FONT_SIZE}) return fallback;
      return n + 'px';
    }

    function sanitizeRuntimeWeight(val, fallback) {
      if (val === undefined || val === null || val === '') return fallback;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        const namedMap = {
          thin: 100,
          extralight: 200,
          light: 300,
          normal: 400,
          regular: 400,
          medium: 500,
          semibold: 600,
          bold: 700,
          extrabold: 800,
          black: 900,
        };
        if (namedMap[lower] !== undefined) return namedMap[lower];
      }
      const n = Number(val);
      if (!Number.isFinite(n) || n < 100 || n > 900) return fallback;
      return Math.round(n / 100) * 100 || fallback;
    }

    function sanitizeRuntimeLineHeight(val, fallback) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < ${MIN_LINE_HEIGHT} || n > ${MAX_LINE_HEIGHT}) return fallback;
      return Math.round(n * 100) / 100;
    }

    function sanitizeRuntimeRtl(val, fallback) {
      if (val === undefined || val === null || val === '') return fallback;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        if (lower === 'auto' || lower === 'smart') return 'auto';
        if (lower === 'true' || lower === 'rtl' || lower === 'on' || lower === '1') return true;
        if (lower === 'false' || lower === 'off' || lower === 'ltr' || lower === '0') return false;
        return fallback;
      }
      return Boolean(val);
    }

    function readRuntimeConfig() {
      try {
        const cfgPath = path.join(process.resourcesPath, 'font-config.json');
        if (fs.existsSync(cfgPath)) {
          const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            return {
              uiFont: sanitizeRuntimeFont(parsed.uiFont, EMBEDDED_CONFIG.uiFont),
              uiFontWeight: sanitizeRuntimeWeight(parsed.uiFontWeight, EMBEDDED_CONFIG.uiFontWeight),
              codeFont: sanitizeRuntimeFont(parsed.codeFont, EMBEDDED_CONFIG.codeFont),
              uiFontSize: sanitizeRuntimeSize(parsed.uiFontSize, EMBEDDED_CONFIG.uiFontSize),
              chatLineHeight: sanitizeRuntimeLineHeight(parsed.chatLineHeight, EMBEDDED_CONFIG.chatLineHeight),
              chatRtl: sanitizeRuntimeRtl(parsed.chatRtl, EMBEDDED_CONFIG.chatRtl),
              chatInputRtl: sanitizeRuntimeRtl(parsed.chatInputRtl, EMBEDDED_CONFIG.chatInputRtl),
            };
          }
        }
      } catch (e) {}
      return EMBEDDED_CONFIG;
    }

    function isIsolatedChatWebContents(contents) {
      const type = typeof contents.getType === 'function' ? String(contents.getType() || '') : '';
      const url = typeof contents.getURL === 'function' ? String(contents.getURL() || '') : '';
      const title = typeof contents.getTitle === 'function' ? String(contents.getTitle() || '') : '';
      return type === 'webview' && /(chat|cascade|agent|conversation)/i.test(title + ' ' + url);
    }

    function resolveFontFile(requestUrl) {
      try {
        const parsed = new URL(requestUrl);
        let relPath = decodeURIComponent(parsed.pathname || '').replace(/^\\/+/, '');
        if (!relPath && parsed.hostname && parsed.hostname !== 'local') {
          relPath = decodeURIComponent(parsed.hostname);
        }
        if (!relPath) return null;
        const root = path.resolve(getFontsDir());
        const fullPath = path.resolve(root, relPath);
        if (!fullPath.startsWith(root + path.sep)) return null;
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) return fullPath;
      } catch (e) {}
      return null;
    }

    if (protocol && protocol.registerSchemesAsPrivileged && !app.isReady()) {
      protocol.registerSchemesAsPrivileged([{
        scheme: 'font',
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          bypassCSP: true,
        },
      }]);
    }

    app.whenReady().then(() => {
      if (typeof protocol.handle === 'function' && net && typeof net.fetch === 'function') {
        protocol.handle('font', (request) => {
          const filePath = resolveFontFile(request.url);
          if (!filePath) return new Response('Font not found', { status: 404 });
          return net.fetch(pathToFileURL(filePath).toString());
        });
      } else if (typeof protocol.registerFileProtocol === 'function') {
        protocol.registerFileProtocol('font', (request, callback) => {
          const filePath = resolveFontFile(request.url);
          if (!filePath) return callback({ error: -6 });
          callback({ path: filePath });
        });
      }
    });

    app.on('web-contents-created', (event, contents) => {
      let insertedCssKey = null;

      async function applyFontsToContents() {
        const cfg = readRuntimeConfig();
        const forceChatSizeOnDocument = isIsolatedChatWebContents(contents);
        const runtimeFonts = getRuntimeFontEntries();
        const css = buildCssFromSpec(runtimeFonts, cfg, { forceChatSizeOnDocument });

        try {
          if (insertedCssKey && typeof contents.removeInsertedCSS === 'function') {
            await contents.removeInsertedCSS(insertedCssKey).catch(() => {});
          }
          if (typeof contents.insertCSS === 'function') {
            insertedCssKey = await contents.insertCSS(css);
          } else {
            const js = "(function(){" +
              "const id='__ag_font_patch__';" +
              "let el=document.getElementById(id);" +
              "if(!el){el=document.createElement('style');el.id=id;document.head.appendChild(el);}" +
              "el.textContent=" + JSON.stringify(css) + ";" +
            "})();";
            await contents.executeJavaScript(js).catch(() => {});
          }
        } catch (e) {}

        const domOpts = { autoConv: cfg.chatRtl === 'auto', autoInput: cfg.chatInputRtl === 'auto' };
        const domJs = '(' + setupConversationDomFn.toString() + ')(' + JSON.stringify(css) + ', ' + JSON.stringify(domOpts) + ');';
        contents.executeJavaScript(domJs).catch(() => {});
        setTimeout(() => {
          if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
          contents.executeJavaScript(domJs).catch(() => {});
        }, 1800);
      }

      contents.on('dom-ready', () => applyFontsToContents());
    });
  } catch (e) {}
})();
${INJECTION_MARKER}
`;
}

/**
 * Copy categorized project fonts into Antigravity's resources/antigravity-fonts directory.
 */
function syncFontsToResources(targetFontsDir, fontsDir = PROJECT_FONTS_DIR) {
  const entries = scanLocalFonts(fontsDir);
  if (entries.length === 0) return 0;

  fs.rmSync(targetFontsDir, { recursive: true, force: true });
  fs.mkdirSync(targetFontsDir, { recursive: true });

  for (const entry of entries) {
    const src = path.join(fontsDir, entry.file);
    const dest = path.join(targetFontsDir, entry.file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  return entries.length;
}

function findNpxCliPath(options = {}) {
  const execPath = options.execPath || process.execPath;
  const env = options.env || process.env;
  const existsFn = options.existsSync || fs.existsSync;
  const nodeDir = path.dirname(execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ];
  for (const entry of String(env.PATH || '').split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/s, '$1').trim();
    if (!dir) continue;
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'));
    candidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'));
    candidates.push(path.join(dir, '..', 'node_modules', 'npm', 'bin', 'npx-cli.js'));
  }
  return candidates.find(p => {
    try { return existsFn(p); } catch (e) { return false; }
  }) || null;
}

function findNpmCliPath() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

/**
 * Inspect whether @electron/asar is locally installed in node_modules or npx is available.
 */
function getAsarBackendStatus(options = {}) {
  const resolveFn = options.resolve || ((pkg) => require.resolve(pkg, { paths: [__dirname] }));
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

/**
 * Install @electron/asar locally via npm inside the project directory after explicit user consent.
 */
async function installAsarPackage({ cwd = __dirname, stdio = 'pipe' } = {}) {
  const npmCli = findNpmCliPath();
  if (npmCli) {
    await spawnAsync(process.execPath, [npmCli, 'install', '--omit=dev', '--no-audit', '--no-fund'], { stdio, cwd });
    return { installed: true, via: 'npm-cli' };
  }

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  await spawnAsync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], { stdio, cwd, shell: process.platform === 'win32' });
  return { installed: true, via: 'npm' };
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

function findMainJs(workDir) {
  const candidates = [
    path.join(workDir, 'dist', 'main.js'),
    path.join(workDir, 'main.js'),
  ];
  const direct = candidates.find(p => fs.existsSync(p));
  if (direct) return direct;

  const files = fs.readdirSync(workDir);
  const found = files.find(f => f.endsWith('.js') && f.includes('main'));
  return found ? path.join(workDir, found) : null;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * Cached SHA-256 helper keyed by absolute path, size, and modification time.
 * Prevents re-hashing large app.asar files on every GUI status refresh while
 * still detecting any file replacement or modification.
 */
function sha256FileCached(filePath) {
  const resolved = path.resolve(filePath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (e) {
    return sha256File(resolved);
  }
  const cachePath = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const key = `${cachePath}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}`;
  if (HASH_CACHE.has(key)) {
    const cached = HASH_CACHE.get(key);
    HASH_CACHE.delete(key);
    HASH_CACHE.set(key, cached);
    return cached;
  }
  const digest = sha256File(resolved);
  HASH_CACHE.set(key, digest);
  while (HASH_CACHE.size > HASH_CACHE_LIMIT) {
    const oldest = HASH_CACHE.keys().next().value;
    HASH_CACHE.delete(oldest);
  }
  return digest;
}

/**
 * Return all candidate main entry paths inside an ASAR archive, mirroring findMainJs()
 * ordering (dist/main.js, main.js, then top-level `*main*.js` files).
 */
function listAsarMainCandidates(asarPath) {
  const candidates = [];
  const add = candidate => {
    if (candidate && candidates.indexOf(candidate) === -1) candidates.push(candidate);
  };
  add('dist/main.js');
  add('main.js');
  try {
    const header = readAsarHeader(asarPath);
    const files = header && header.files && typeof header.files === 'object' ? header.files : null;
    if (files) {
      Object.keys(files)
        .filter(name => name.endsWith('.js') && name.includes('main'))
        .sort()
        .forEach(add);
    }
  } catch (e) {}
  return candidates;
}

function isAsarPatched(asarPath) {
  for (const candidate of listAsarMainCandidates(asarPath)) {
    const buf = readAsarEntry(asarPath, candidate);
    if (buf && buf.toString('utf8').includes(INJECTION_MARKER)) return true;
  }
  return false;
}

function isValidUnpatchedAsarBackup(backupPath) {
  const header = readAsarHeader(backupPath);
  if (!header) return { valid: false, reason: 'corrupt' };

  const candidates = listAsarMainCandidates(backupPath);
  let foundMain = false;
  for (const candidate of candidates) {
    const buf = readAsarEntry(backupPath, candidate);
    if (!buf) continue;
    foundMain = true;
    if (buf.toString('utf8').includes(INJECTION_MARKER)) {
      return { valid: false, reason: 'already_patched' };
    }
  }
  if (!foundMain) {
    return { valid: false, reason: 'missing_main' };
  }

  return { valid: true, reason: null };
}

function writeFileAtomically(targetFile, content, encoding = 'utf8') {
  const tmpFile = `${targetFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(tmpFile, content, encoding);
    replaceFileSafely(tmpFile, targetFile);
  } catch (err) {
    try { fs.rmSync(tmpFile, { force: true }); } catch (e) {}
    throw err;
  }
}

function replaceFileSafely(sourceTemp, targetFile, options = {}) {
  const renameFn = options.renameSync || fs.renameSync;
  const copyFn = options.copyFileSync || fs.copyFileSync;
  const rmFn = options.rmSync || fs.rmSync;
  const existsFn = options.existsSync || fs.existsSync;
  const statFn = options.statSync || fs.statSync;

  if (!existsFn(sourceTemp) || statFn(sourceTemp).size === 0) {
    throw new Error('بستهٔ تولیدشده وجود ندارد یا خالی است.');
  }

  if (!existsFn(targetFile)) {
    try {
      renameFn(sourceTemp, targetFile);
    } catch (e) {
      copyFn(sourceTemp, targetFile);
      try { rmFn(sourceTemp, { force: true }); } catch (rmErr) {}
    }
    return;
  }

  if (statFn(targetFile).isDirectory()) {
    throw new Error(`مسیر مقصد یک پوشه است و قابل جایگزینی با فایل نیست: ${targetFile}`);
  }

  try {
    renameFn(sourceTemp, targetFile);
    return;
  } catch (directError) {
    const prevFile = `${targetFile}.prev-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    renameFn(targetFile, prevFile);
    try {
      try {
        renameFn(sourceTemp, targetFile);
      } catch (e) {
        copyFn(sourceTemp, targetFile);
        try { rmFn(sourceTemp, { force: true }); } catch (rmErr) {}
      }
      try { rmFn(prevFile, { force: true }); } catch (e) {}
    } catch (replaceError) {
      try {
        if (existsFn(prevFile) && !existsFn(targetFile)) {
          renameFn(prevFile, targetFile);
        }
      } catch (rollbackError) {}
      throw replaceError;
    }
  }
}

/**
 * Inspect patch status for a given app.asar path (or auto-detected path).
 */
function getPatchStatus(asarPath, fontsDir = PROJECT_FONTS_DIR, preScannedEntries = null, options = {}) {
  const fontEntries = Array.isArray(preScannedEntries) ? preScannedEntries : scanLocalFonts(fontsDir);
  const families = getFontFamiliesFromEntries(fontEntries);
  const fontWeights = getFontWeightsByFamilyFromEntries(fontEntries);
  const asarPkg = getAsarBackendStatus();
  if (!asarPath) {
    return {
      appVersion: APP_VERSION,
      schemaVersion: PATCH_SCHEMA_VERSION,
      asarFound: false,
      asarPath: null,
      hasBackup: false,
      patched: false,
      legacyPatched: false,
      asarUpdated: false,
      patchedAppVersion: null,
      patcherVersion: null,
      patchVersion: null,
      antigravityRunning: false,
      antigravityPids: [],
      asarPackageInstalled: asarPkg.installed,
      asarBackend: asarPkg.mode,
      config: { ...DEFAULT_CONFIG },
      fonts: families,
      fontWeights,
    };
  }

  const paths = getPaths(asarPath);
  const runCheck = (options.checkRunningFn || checkAntigravityRunning)(paths.asarPath);
  const asarExists = fs.existsSync(paths.asarPath);
  const hasBackup = fs.existsSync(paths.backupPath);
  let meta = null;

  if (fs.existsSync(paths.metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(paths.metaPath, 'utf8'));
    } catch (e) {}
  }

  const currentAsarSize = asarExists ? fs.statSync(paths.asarPath).size : null;
  const schemaVer = meta && (meta.schemaVersion || meta.version)
    ? Number(meta.schemaVersion || meta.version)
    : null;
  const patchedToolVersion = meta && (typeof meta.patcherVersion === 'string' ? meta.patcherVersion : (typeof meta.appVersion === 'string' ? meta.appVersion : null));
  // Legacy field name kept for API compatibility; it has always stored the patcher tool version.
  const patchedAppVersion = patchedToolVersion;
  let asarUpdated = Boolean(
    meta &&
    meta.patchedAsarSize &&
    currentAsarSize !== null &&
    currentAsarSize !== Number(meta.patchedAsarSize)
  );
  if (!asarUpdated && meta && meta.patchedAsarHash && asarExists) {
    try {
      asarUpdated = sha256FileCached(paths.asarPath) !== meta.patchedAsarHash;
    } catch (e) {}
  }
  const isCurrent = Boolean(schemaVer && schemaVer >= PATCH_SCHEMA_VERSION && !asarUpdated);
  const isOutdated = Boolean(
    asarUpdated ||
    (hasBackup && !meta) ||
    (schemaVer && schemaVer < PATCH_SCHEMA_VERSION)
  );

  return {
    appVersion: APP_VERSION,
    schemaVersion: PATCH_SCHEMA_VERSION,
    asarFound: asarExists,
    asarPath: paths.asarPath,
    hasBackup,
    patched: isCurrent,
    legacyPatched: isOutdated,
    asarUpdated,
    patchedAppVersion,
    patcherVersion: patchedToolVersion,
    patchVersion: schemaVer,
    antigravityRunning: runCheck.running,
    antigravityPids: runCheck.pids,
    asarPackageInstalled: asarPkg.installed,
    asarBackend: asarPkg.mode,
    config: loadConfig(paths.asarPath),
    fonts: families,
    fontWeights,
  };
}

/**
 * Patch app.asar, sync fonts into resources/antigravity-fonts, and persist font-config.json.
 */
async function applyPatch({ asarPath, config, fontsDir = PROJECT_FONTS_DIR, stdio = 'pipe', onLog = () => {}, allowWhileRunning = false } = {}) {
  if (!asarPath || !fs.existsSync(asarPath)) {
    throw new Error('فایل app.asar پیدا نشد.');
  }

  if (!allowWhileRunning && checkAntigravityRunning(asarPath).running) {
    throw new Error('Antigravity در حال اجراست. لطفاً ابتدا برنامه را کاملاً ببندید و دوباره تلاش کنید.');
  }

  const fontEntries = scanLocalFonts(fontsDir);
  if (fontEntries.length === 0) {
    throw new Error('هیچ فایل فونتی (.ttf یا .otf) در پوشهٔ fonts پیدا نشد.');
  }

  const paths = getPaths(asarPath);
  const releaseLock = acquireFileLock(`${paths.asarPath}.agylock`);
  try {
    const currentConfig = loadConfig(paths.asarPath);
    const rawCfg = config && typeof config === 'object' ? config : currentConfig;
    const normalizedConfig = normalizeConfig({
      uiFont: rawCfg.uiFont !== undefined ? rawCfg.uiFont : currentConfig.uiFont,
      uiFontWeight: rawCfg.uiFontWeight !== undefined ? rawCfg.uiFontWeight : currentConfig.uiFontWeight,
      codeFont: rawCfg.codeFont !== undefined ? rawCfg.codeFont : currentConfig.codeFont,
      uiFontSize: rawCfg.uiFontSize !== undefined ? rawCfg.uiFontSize : currentConfig.uiFontSize,
      chatLineHeight: rawCfg.chatLineHeight !== undefined ? rawCfg.chatLineHeight : currentConfig.chatLineHeight,
      chatRtl: rawCfg.chatRtl !== undefined ? normalizeRtlMode(rawCfg.chatRtl, currentConfig.chatRtl, true) : currentConfig.chatRtl,
      chatInputRtl: rawCfg.chatInputRtl !== undefined ? normalizeRtlMode(rawCfg.chatInputRtl, currentConfig.chatInputRtl, true) : currentConfig.chatInputRtl,
    }, { strict: true });

    if (fs.existsSync(paths.workDir)) {
      fs.rmSync(paths.workDir, { recursive: true, force: true });
    }
    if (fs.existsSync(paths.tempAsarPath)) {
      fs.rmSync(paths.tempAsarPath, { force: true });
    }

    let backupRollbackFile = null;
    let backupCreated = false;
    let stagedFontsDir = null;
    let asarReplaced = false;
    try {
      // Extract, locate main.js, inject, and pack before mutating config, backup, or fonts
      onLog('📦 Extracting app.asar...');
      await runAsarExtract(paths.asarPath, paths.workDir, stdio);

      const mainJsPath = findMainJs(paths.workDir);
      if (!mainJsPath) {
        throw new Error('فایل main.js در بستهٔ app.asar پیدا نشد.');
      }

      onLog(`📝 Injecting code into: ${mainJsPath}`);
      const originalContent = fs.readFileSync(mainJsPath, 'utf8');
      const currentIsPatched = originalContent.includes(INJECTION_MARKER) || isAsarPatched(paths.asarPath);
      const markerRegex = /\/\* === ANTIGRAVITY FONT PATCHER === \*\/[\s\S]*?\/\* === ANTIGRAVITY FONT PATCHER === \*\//g;
      const content = originalContent.replace(markerRegex, '').trimEnd();

      const injectionCode = buildInjectionCode(fontEntries, normalizedConfig);
      fs.writeFileSync(mainJsPath, `${content}\n${injectionCode}`, 'utf8');

      onLog('📦 Repacking app.asar...');
      await runAsarPack(paths.workDir, paths.tempAsarPath, stdio);

      let meta = null;
      if (fs.existsSync(paths.metaPath)) {
        try { meta = JSON.parse(fs.readFileSync(paths.metaPath, 'utf8')); } catch (e) {}
      }
      const currentAsarSize = fs.statSync(paths.asarPath).size;
      let asarUpdated = Boolean(meta && meta.patchedAsarSize && currentAsarSize !== Number(meta.patchedAsarSize));
      if (!asarUpdated && meta && meta.patchedAsarHash) {
        try { asarUpdated = sha256FileCached(paths.asarPath) !== meta.patchedAsarHash; } catch (e) {}
      }

      const backupExists = fs.existsSync(paths.backupPath);
      const backupCheck = backupExists ? isValidUnpatchedAsarBackup(paths.backupPath) : null;
      const backupIsUsable = Boolean(backupCheck && backupCheck.valid);
      // Refresh the backup whenever the current app.asar is unpatched (including updated
      // versions whose metadata is missing), so a stale older backup can never survive.
      const shouldRefreshBackup = !backupExists || !backupIsUsable || !currentIsPatched || Boolean(asarUpdated);

      if (shouldRefreshBackup) {
        if (currentIsPatched) {
          if (backupIsUsable) {
            onLog('ℹ️ Current app.asar is already patched; keeping existing valid backup.');
          } else {
            onLog('⚠️ Current app.asar is already patched; skipped creating a new backup to avoid saving a patched archive.');
          }
        } else {
          if (backupExists) {
            backupRollbackFile = `${paths.backupPath}.prev-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            fs.copyFileSync(paths.backupPath, backupRollbackFile);
          } else {
            backupCreated = true;
          }
          const tmpBackup = `${paths.backupPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          try {
            fs.copyFileSync(paths.asarPath, tmpBackup);
            replaceFileSafely(tmpBackup, paths.backupPath);
          } catch (backupErr) {
            try { fs.rmSync(tmpBackup, { force: true }); } catch (e) {}
            throw backupErr;
          }
          onLog(`✅ Original file backed up: ${paths.backupPath}`);
        }
      } else {
        onLog('ℹ️ Backup file already exists.');
      }

      stagedFontsDir = `${paths.targetFontsDir}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const copiedCount = syncFontsToResources(stagedFontsDir, fontsDir);
      onLog(`📁 Staged ${copiedCount} font files for Antigravity resources.`);

      replaceFileSafely(paths.tempAsarPath, paths.asarPath);
      asarReplaced = true;

      if (fs.existsSync(paths.targetFontsDir)) {
        const prevFontsDir = `${paths.targetFontsDir}.prev-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        fs.renameSync(paths.targetFontsDir, prevFontsDir);
        try {
          fs.renameSync(stagedFontsDir, paths.targetFontsDir);
          stagedFontsDir = null;
          try { fs.rmSync(prevFontsDir, { recursive: true, force: true }); } catch (e) {}
        } catch (swapErr) {
          try {
            if (fs.existsSync(prevFontsDir) && !fs.existsSync(paths.targetFontsDir)) {
              fs.renameSync(prevFontsDir, paths.targetFontsDir);
            }
          } catch (rbErr) {
            onLog(`⚠️ Could not restore previous fonts directory; preserved at: ${prevFontsDir}`);
          }
          throw swapErr;
        }
      } else {
        fs.renameSync(stagedFontsDir, paths.targetFontsDir);
        stagedFontsDir = null;
      }
      onLog(`📁 Synced ${copiedCount} font files to Antigravity resources.`);

      writeFileAtomically(paths.configPath, JSON.stringify(normalizedConfig, null, 2), 'utf8');

      const patchedAsarSize = fs.statSync(paths.asarPath).size;
      const patchedAsarHash = sha256File(paths.asarPath);
      const backupAsarSize = fs.existsSync(paths.backupPath) ? fs.statSync(paths.backupPath).size : null;
      const backupAsarHash = fs.existsSync(paths.backupPath) ? sha256File(paths.backupPath) : null;
      writeFileAtomically(
        paths.metaPath,
        JSON.stringify(
          {
            appVersion: APP_VERSION,
            patcherVersion: APP_VERSION,
            schemaVersion: PATCH_SCHEMA_VERSION,
            version: PATCH_SCHEMA_VERSION,
            patchedAsarSize,
            patchedAsarHash,
            backupAsarSize,
            backupAsarHash,
            patchedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf8'
      );

      if (backupRollbackFile) {
        try { fs.rmSync(backupRollbackFile, { force: true }); } catch (e) {}
        backupRollbackFile = null;
      }
    } catch (patchError) {
      if (!asarReplaced) {
        if (backupRollbackFile && fs.existsSync(backupRollbackFile)) {
          try { replaceFileSafely(backupRollbackFile, paths.backupPath); } catch (e) {}
        } else if (backupCreated) {
          try { fs.rmSync(paths.backupPath, { force: true }); } catch (e) {}
        }
      }
      throw patchError;
    } finally {
      if (backupRollbackFile) {
        try { fs.rmSync(backupRollbackFile, { force: true }); } catch (e) {}
      }
      if (stagedFontsDir) {
        try { fs.rmSync(stagedFontsDir, { recursive: true, force: true }); } catch (e) {}
      }
      fs.rmSync(paths.workDir, { recursive: true, force: true });
      fs.rmSync(paths.tempAsarPath, { force: true });
    }

    return {
      success: true,
      appVersion: APP_VERSION,
      schemaVersion: PATCH_SCHEMA_VERSION,
      asarPath: paths.asarPath,
      config: normalizedConfig,
      fontsCount: fontEntries.length,
    };
  } finally {
    releaseLock();
  }
}

/**
 * Restore app.asar from app.asar.backup and clean up the backup, patch metadata, and copied font resources.
 */
function restorePatch({ asarPath, onLog = () => {}, allowWhileRunning = false } = {}) {
  if (!asarPath || !fs.existsSync(asarPath)) {
    throw new Error('فایل app.asar پیدا نشد.');
  }

  if (!allowWhileRunning && checkAntigravityRunning(asarPath).running) {
    throw new Error('Antigravity در حال اجراست. لطفاً ابتدا برنامه را کاملاً ببندید و دوباره تلاش کنید.');
  }

  const paths = getPaths(asarPath);
  const releaseLock = acquireFileLock(`${paths.asarPath}.agylock`);
  try {
    if (!fs.existsSync(paths.backupPath)) {
      throw new Error('فایل پشتیبان (app.asar.backup) پیدا نشد.');
    }

    let meta = null;
    if (fs.existsSync(paths.metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(paths.metaPath, 'utf8'));
        if (parsed && typeof parsed === 'object') meta = parsed;
      } catch (e) {}
    }

    const currentAsarSize = fs.statSync(paths.asarPath).size;
    let asarUpdated = Boolean(meta && meta.patchedAsarSize && currentAsarSize !== Number(meta.patchedAsarSize));
    if (!asarUpdated && meta && meta.patchedAsarHash) {
      try {
        asarUpdated = sha256FileCached(paths.asarPath) !== meta.patchedAsarHash;
      } catch (e) {}
    }
    if (asarUpdated) {
      throw new Error('نسخهٔ Antigravity به‌روزرسانی شده و فایل پشتیبان متعلق به نسخهٔ قبلی است؛ برای جلوگیری از بازگشت به نسخهٔ قدیمی، بازگردانی متوقف شد.');
    }
    if (!isAsarPatched(paths.asarPath)) {
      throw new Error('فایل فعلی app.asar نشانهٔ پچ فعال را ندارد؛ برای جلوگیری از بازگردانی نادرست یا بازگشت به نسخهٔ قدیمی، عملیات متوقف شد.');
    }

    const backupCheck = isValidUnpatchedAsarBackup(paths.backupPath);
    if (!backupCheck.valid) {
      if (backupCheck.reason === 'already_patched') {
        throw new Error('فایل پشتیبان (app.asar.backup) خودِ نسخهٔ پچ‌شده است؛ برای جلوگیری از تداوم پچ یا خراب شدن فایل، بازگردانی متوقف شد.');
      }
      throw new Error('فایل پشتیبان (app.asar.backup) سالم نیست یا ساختار ASAR معتبری ندارد؛ بازگردانی متوقف شد.');
    }

    if (meta && typeof meta.backupAsarHash === 'string' && meta.backupAsarHash.trim()) {
      const expectedBackupHash = meta.backupAsarHash.trim().toLowerCase();
      const actualBackupHash = sha256FileCached(paths.backupPath).toLowerCase();
      if (actualBackupHash !== expectedBackupHash) {
        throw new Error('فایل پشتیبان با نسخهٔ ثبت‌شده در متادیتا تطبیق ندارد؛ بازگردانی متوقف شد.');
      }
    }

    try {
      fs.copyFileSync(paths.backupPath, paths.tempAsarPath);
      replaceFileSafely(paths.tempAsarPath, paths.asarPath);
      fs.rmSync(paths.backupPath, { force: true });
      fs.rmSync(paths.targetFontsDir, { recursive: true, force: true });
      fs.rmSync(paths.metaPath, { force: true });
      fs.rmSync(paths.inspectPath, { force: true });
      onLog('✅ app.asar restored successfully.');
    } finally {
      fs.rmSync(paths.tempAsarPath, { force: true });
    }

    return { success: true, asarPath: paths.asarPath };
  } finally {
    releaseLock();
  }
}

function getRepositorySlug() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    const url = pkg && pkg.repository && (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository.url);
    if (typeof url === 'string') {
      const m = url.match(/github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/i);
      if (m) return m[1];
    }
  } catch (e) {}
  return 'RahmanTabeshan/Antigravity-Patcher';
}

function fetchHttpsJson(url, timeoutMs = 5000, options = {}) {
  const httpGet = options.httpGet || https.get;
  const maxRedirects = options.maxRedirects !== undefined ? options.maxRedirects : 3;

  function requestUrl(targetUrl, remainingRedirects, visited) {
    return new Promise((resolve, reject) => {
      let parsedTarget;
      try {
        parsedTarget = new URL(targetUrl);
      } catch (err) {
        reject(err);
        return;
      }
      if (parsedTarget.protocol !== 'https:') {
        reject(new Error(`Only HTTPS URLs are allowed: ${targetUrl}`));
        return;
      }
      if (visited.has(parsedTarget.href)) {
        reject(new Error('Redirect loop detected'));
        return;
      }
      visited.add(parsedTarget.href);

      const req = httpGet(
        parsedTarget.href,
        {
          timeout: timeoutMs,
          headers: {
            'User-Agent': `antigravity-patcher/${APP_VERSION}`,
            Accept: 'application/vnd.github+json',
          },
        },
        (res) => {
          const statusCode = res.statusCode || 0;
          const location = res.headers && res.headers.location;
          if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
            if (typeof res.resume === 'function') res.resume();
            if (remainingRedirects <= 0) {
              reject(new Error('Too many redirects'));
              return;
            }
            let nextUrl;
            try {
              nextUrl = new URL(location, parsedTarget).href;
            } catch (err) {
              reject(new Error(`Invalid redirect URL: ${location}`));
              return;
            }
            requestUrl(nextUrl, remainingRedirects - 1, visited).then(resolve, reject);
            return;
          }

          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch (e) {}
            resolve({ statusCode, json });
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('Request timed out')));
      req.on('error', reject);
    });
  }

  return requestUrl(url, maxRedirects, new Set());
}

/**
 * Check GitHub Releases (with tag fallback) for a newer tool version.
 */
async function checkToolUpdate(options = {}) {
  const repo = options.repo || getRepositorySlug();
  const currentVersion = options.currentVersion || APP_VERSION;
  const fetchJson = options.fetchJson || fetchHttpsJson;
  const fallbackReleaseUrl = `https://github.com/${repo}/releases`;

  try {
    const relRes = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
    if (relRes && relRes.statusCode >= 200 && relRes.statusCode < 300 && relRes.json && relRes.json.tag_name) {
      const latestVersion = String(relRes.json.tag_name).trim().replace(/^v/i, '');
      const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
      return {
        currentVersion,
        latestVersion,
        updateAvailable,
        status: updateAvailable ? 'update_available' : 'up_to_date',
        releaseUrl: relRes.json.html_url || fallbackReleaseUrl,
      };
    }

    if (relRes && relRes.statusCode === 404) {
      const tagRes = await fetchJson(`https://api.github.com/repos/${repo}/tags?per_page=20`);
      if (tagRes && tagRes.statusCode >= 200 && tagRes.statusCode < 300 && Array.isArray(tagRes.json) && tagRes.json.length > 0) {
        const semverTags = tagRes.json
          .filter(t => t && t.name && parseSemver(String(t.name)))
          .sort((a, b) => compareSemver(String(b.name), String(a.name)));
        const bestTag = semverTags[0] || tagRes.json.find(t => t && t.name);
        if (bestTag && bestTag.name) {
          const latestVersion = String(bestTag.name).trim().replace(/^v/i, '');
          const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
          return {
            currentVersion,
            latestVersion,
            updateAvailable,
            status: updateAvailable ? 'update_available' : 'up_to_date',
            releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(bestTag.name)}`,
          };
        }
      }
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: 'unpublished',
        releaseUrl: fallbackReleaseUrl,
      };
    }

    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: 'error',
      error: `GitHub API returned status ${relRes ? relRes.statusCode : 'unknown'}`,
      releaseUrl: fallbackReleaseUrl,
    };
  } catch (err) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: 'error',
      error: err.message,
      releaseUrl: fallbackReleaseUrl,
    };
  }
}

module.exports = {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  PROJECT_FONTS_DIR,
  DEFAULT_CONFIG,
  CHAT_SIZE_SELECTORS,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  parseSemver,
  compareSemver,
  detectFontWeight,
  detectFamilyAndWeight,
  scanLocalFonts,
  getFontFamilies,
  getFontFamiliesFromEntries,
  getFontWeightsByFamily,
  getFontWeightsByFamilyFromEntries,
  checkAntigravityRunning,
  resolveAsarCandidate,
  findAsarPath,
  getPaths,
  parseTasklistPids,
  sha256File,
  sha256FileCached,
  isValidUnpatchedAsarBackup,
  replaceFileSafely,
  findNpxCliPath,
  runAsarCommand,
  normalizeFontWeight,
  normalizeLineHeight,
  normalizeRtlMode,
  normalizeConfig,
  loadConfig,
  saveConfig,
  buildFontFaceCSS,
  buildCssFromSpec,
  buildInjectionCode,
  setupConversationDomFn,
  syncFontsToResources,
  getPatchStatus,
  getAsarBackendStatus,
  installAsarPackage,
  applyPatch,
  restorePatch,
  getRepositorySlug,
  fetchHttpsJson,
  checkToolUpdate,
};
