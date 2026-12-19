const fs = require('fs');
const {
  DEFAULT_CONFIG,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  getPaths,
} = require('./constants');
const { writeFileAtomically } = require('./fs-utils');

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
  writeFileAtomically(configPath, JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
}

module.exports = {
  sanitizeFontValue,
  normalizeFontSize,
  normalizeFontWeight,
  normalizeLineHeight,
  normalizeRtlMode,
  normalizeConfig,
  loadConfig,
  saveConfig,
};
