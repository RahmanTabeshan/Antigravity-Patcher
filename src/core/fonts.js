const fs = require('fs');
const path = require('path');
const { PROJECT_FONTS_DIR, WEIGHT_ENTRIES } = require('./constants');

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

module.exports = {
  detectFontWeight,
  detectFamilyAndWeight,
  scanLocalFonts,
  getFontFamiliesFromEntries,
  getFontFamilies,
  getFontWeightsByFamilyFromEntries,
  getFontWeightsByFamily,
  buildFontFaceRules,
  buildFontFaceCSS,
  syncFontsToResources,
};
