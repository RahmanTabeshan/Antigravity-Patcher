const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  PROJECT_FONTS_DIR,
  DEFAULT_CONFIG,
  INJECTION_MARKER,
  getPaths,
} = require('./constants');
const {
  scanLocalFonts,
  getFontFamiliesFromEntries,
  getFontWeightsByFamilyFromEntries,
  syncFontsToResources,
} = require('./fonts');
const { normalizeRtlMode, normalizeConfig, loadConfig } = require('./config');
const { checkAntigravityRunning, getAsarBackendStatus, runAsarExtract, runAsarPack } = require('./env');
const { buildInjectionCode } = require('./injection');
const { replaceFileSafely, writeFileAtomically } = require('./fs-utils');
const { readAsarEntry, readAsarHeader, acquireFileLock } = require('./region-patcher');

const HASH_CACHE_LIMIT = 64;
const HASH_CACHE = new Map();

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

module.exports = {
  sha256File,
  sha256FileCached,
  isValidUnpatchedAsarBackup,
  replaceFileSafely,
  getPatchStatus,
  applyPatch,
  restorePatch,
};
