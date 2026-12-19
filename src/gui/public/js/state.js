let allFonts = [];
let fontWeightsMap = {};
let selectedFont = 'Vazirmatn';
let selectedWeight = 400;
let selectedLineHeight = 1.65;
let selectedChatRtl = false;
let selectedInputRtl = false;
let savedSnapshot = { uiFont: 'Vazirmatn', uiFontWeight: 400, uiFontSize: '15px', chatLineHeight: 1.65, chatRtl: false, chatInputRtl: false };
let currentStatus = null;
let regionStatus = null;
let pendingAction = null;
let pendingRegionAction = null;
let isOperating = false;
let toastTimer = null;

const appBounds = {
  minFontSize: 8,
  maxFontSize: 72,
  minLineHeight: 1.2,
  maxLineHeight: 2.4,
};

const WEIGHT_LABELS = {
  100: 'نازک',
  200: 'خیلی نازک',
  300: 'سبک',
  400: 'عادی',
  500: 'متوسط',
  600: 'نیمه‌ضخیم',
  700: 'ضخیم',
  800: 'خیلی ضخیم',
  900: 'سنگین',
};

const fontGrid = document.getElementById('fontGrid');
const weightOptionsEl = document.getElementById('weightOptions');
const fontSearch = document.getElementById('fontSearch');
const fontCountEl = document.getElementById('fontCount');
const sizeSlider = document.getElementById('sizeSlider');
const sizeInput = document.getElementById('fontSize');
const sizeLabel = document.getElementById('sizeLabel');
const previewUser = document.getElementById('previewUser');
const previewModel = document.getElementById('previewModel');
const previewInput = document.getElementById('previewInput');
const previewMeta = document.getElementById('previewMeta');
const dirtyBar = document.getElementById('dirtyBar');

function applyAppMeta(status) {
  if (!status) return;
  if (typeof status.appVersion === 'string' && status.appVersion) {
    document.title = 'Antigravity Patcher v' + status.appVersion;
    const pill = document.getElementById('appVersionPill');
    if (pill) pill.textContent = 'v' + status.appVersion;
  }
  const b = status.bounds;
  if (b) {
    if (Number.isFinite(Number(b.minFontSize))) appBounds.minFontSize = Number(b.minFontSize);
    if (Number.isFinite(Number(b.maxFontSize))) appBounds.maxFontSize = Number(b.maxFontSize);
    if (Number.isFinite(Number(b.minLineHeight))) appBounds.minLineHeight = Number(b.minLineHeight);
    if (Number.isFinite(Number(b.maxLineHeight))) appBounds.maxLineHeight = Number(b.maxLineHeight);
    if (sizeSlider) {
      sizeSlider.min = String(appBounds.minFontSize);
      sizeSlider.max = String(appBounds.maxFontSize);
    }
    if (sizeInput) {
      sizeInput.min = String(appBounds.minFontSize);
      sizeInput.max = String(appBounds.maxFontSize);
    }
  }
}

function escapeCssFontName(name) {
  return String(name || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]/g, ' ');
}

function clampSize(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return 15;
  return Math.min(appBounds.maxFontSize, Math.max(appBounds.minFontSize, n));
}

function normalizeRtlClient(val) {
  if (val === 'auto' || val === true || val === 'true') return val === 'auto' ? 'auto' : true;
  return false;
}

function normalizeLineHeightClient(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < appBounds.minLineHeight || n > appBounds.maxLineHeight) return 1.65;
  return Math.round(n * 100) / 100;
}

function isFormDirty() {
  const curSize = clampSize(sizeInput.value) + 'px';
  return (
    selectedFont !== savedSnapshot.uiFont ||
    Number(selectedWeight) !== Number(savedSnapshot.uiFontWeight || 400) ||
    curSize !== savedSnapshot.uiFontSize ||
    Number(selectedLineHeight) !== Number(savedSnapshot.chatLineHeight || 1.65) ||
    selectedChatRtl !== normalizeRtlClient(savedSnapshot.chatRtl) ||
    selectedInputRtl !== normalizeRtlClient(savedSnapshot.chatInputRtl)
  );
}

function updateDirtyState() {
  dirtyBar.classList.toggle('visible', isFormDirty());
}

function captureFormState() {
  return {
    font: selectedFont,
    weight: selectedWeight,
    size: clampSize(sizeInput.value),
    lineHeight: selectedLineHeight,
    chatRtl: selectedChatRtl,
    inputRtl: selectedInputRtl,
  };
}

function restoreFormState(state) {
  if (!state) return;
  if (state.font && allFonts.includes(state.font)) selectedFont = state.font;
  selectedWeight = resolveWeightForFont(selectedFont, state.weight);
  sizeInput.value = String(clampSize(state.size));
  selectedLineHeight = normalizeLineHeightClient(state.lineHeight);
  selectedChatRtl = normalizeRtlClient(state.chatRtl);
  selectedInputRtl = normalizeRtlClient(state.inputRtl);
}

function showToast(msg, type) {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  const el = document.getElementById('toast');
  document.getElementById('toastText').textContent = msg;
  el.className = 'toast visible ' + type;
  if (type === 'success' || type === 'error') {
    toastTimer = setTimeout(() => {
      hideToast();
    }, 5000);
  }
}

function hideToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  document.getElementById('toast').className = 'toast';
}

function clearMessagesOnEdit() {
  cancelConfirm();
  if (!isOperating) hideToast();
}
