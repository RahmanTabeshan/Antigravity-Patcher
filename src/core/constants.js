const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const PROJECT_FONTS_DIR = path.join(PROJECT_ROOT, 'fonts');
const INJECTION_MARKER = '/* === ANTIGRAVITY FONT PATCHER === */';
const PATCH_SCHEMA_VERSION = 10;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 72;
const MIN_LINE_HEIGHT = 1.2;
const MAX_LINE_HEIGHT = 2.4;
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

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
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && SEMVER_REGEX.test(pkg.version.trim())) {
      return pkg.version.trim();
    }
  } catch (e) {}
  return '1.12.0';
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

module.exports = {
  PROJECT_ROOT,
  PROJECT_FONTS_DIR,
  INJECTION_MARKER,
  PATCH_SCHEMA_VERSION,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  SEMVER_REGEX,
  APP_VERSION,
  CHAT_SIZE_SELECTORS,
  DEFAULT_CONFIG,
  WEIGHT_ENTRIES,
  expandEnvVars,
  parseSemver,
  compareSemver,
  getPaths,
};
