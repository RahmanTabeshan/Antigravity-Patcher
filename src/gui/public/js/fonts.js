function togglePathEditor() {
  const box = document.getElementById('asarOverrideBox');
  box.classList.toggle('visible');
  if (box.classList.contains('visible')) {
    const customInput = document.getElementById('customAsarInput');
    if (currentStatus && currentStatus.asarPath && !customInput.value) {
      customInput.value = currentStatus.asarPath;
    }
    customInput.focus();
  }
}

function updateActionButtons(status) {
  const btnPrimary = document.getElementById('btnPrimary');
  const btnSecondary = document.getElementById('btnSecondary');
  const btnRestore = document.getElementById('btnRestore');

  if (!status.asarFound || isOperating) {
    btnPrimary.disabled = true;
    btnSecondary.disabled = true;
    btnRestore.disabled = true;
    return;
  }

  btnPrimary.disabled = false;
  btnSecondary.disabled = false;
  btnRestore.disabled = !status.hasBackup || Boolean(status.asarUpdated);
  btnRestore.title = status.asarUpdated
    ? 'Antigravity آپدیت شده است و فایل پشتیبان متعلق به نسخهٔ قبلی است.'
    : '';

  if (status.patched) {
    btnPrimary.textContent = 'ذخیره تنظیمات';
    btnSecondary.textContent = 'به‌روزرسانی پچ';
  } else {
    btnPrimary.textContent = status.legacyPatched || status.asarUpdated ? 'آپدیت پچ و ذخیره' : 'اعمال پچ و ذخیره';
    btnSecondary.textContent = 'فقط ذخیره';
  }
}

function renderStatusPanel(status) {
  currentStatus = status;
  const asarBadge = document.getElementById('asarBadge');
  const patchBadge = document.getElementById('patchBadge');
  const asarPathText = document.getElementById('asarPathText');
  const overrideBox = document.getElementById('asarOverrideBox');

  if (status.asarFound) {
    if (status.antigravityRunning) {
      asarBadge.className = 'badge badge-warn';
      asarBadge.textContent = 'Antigravity باز است';
      asarBadge.title = 'برای اعمال پچ ابتدا Antigravity را ببندید';
    } else {
      asarBadge.className = 'badge badge-ok';
      asarBadge.textContent = 'Antigravity بسته';
      asarBadge.title = '';
    }
    asarPathText.textContent = status.asarPath;
    asarPathText.title = status.asarPath;
    overrideBox.classList.remove('visible');
  } else {
    asarBadge.className = 'badge badge-err';
    asarBadge.textContent = 'مسیر پیدا نشد';
    asarBadge.title = '';
    asarPathText.textContent = 'مسیر app.asar را دستی وارد کنید.';
    overrideBox.classList.add('visible');
  }

  if (status.patched) {
    patchBadge.className = 'badge badge-ok';
    const toolVersion = status.patcherVersion || status.patchedAppVersion;
    const verLabel = toolVersion ? ('ابزار v' + toolVersion) : ('schema v' + status.patchVersion);
    patchBadge.textContent = 'پچ فعال (' + verLabel + ')';
  } else if (status.asarUpdated) {
    patchBadge.className = 'badge badge-warn';
    patchBadge.textContent = 'برنامه آپدیت شده';
  } else if (status.legacyPatched) {
    patchBadge.className = 'badge badge-warn';
    patchBadge.textContent = 'پچ قدیمی';
  } else {
    patchBadge.className = 'badge badge-warn';
    patchBadge.textContent = 'پچ نشده';
  }

  updateActionButtons(status);

  const pkgMissingBar = document.getElementById('pkgMissingBar');
  if (pkgMissingBar) {
    pkgMissingBar.classList.toggle('visible', status.asarPackageInstalled === false);
  }
}

function updateGuiFontFaces(cssText) {
  const styleEl = document.getElementById('guiFontFaces');
  if (styleEl && typeof cssText === 'string') {
    styleEl.textContent = cssText;
    const initialLink = document.getElementById('initialFontsCss');
    if (initialLink) initialLink.remove();
  }
}

function applyLoadedData(status) {
  applyAppMeta(status);
  if (typeof status.fontFaces === 'string') updateGuiFontFaces(status.fontFaces);
  if (Array.isArray(status.fonts) && status.fonts.length > 0) {
    allFonts = status.fonts;
    fontWeightsMap = status.fontWeights || {};
    fontCountEl.textContent = allFonts.length + ' فونت';
    fontSearch.classList.toggle('visible', allFonts.length > 8);
  } else {
    allFonts = [];
    fontWeightsMap = {};
    fontCountEl.textContent = 'فونتی یافت نشد';
    fontSearch.classList.remove('visible');
  }

  if (status.config) {
    savedSnapshot = {
      uiFont: status.config.uiFont || 'Vazirmatn',
      uiFontWeight: Number(status.config.uiFontWeight) || 400,
      uiFontSize: status.config.uiFontSize || '15px',
      chatLineHeight: normalizeLineHeightClient(status.config.chatLineHeight),
      chatRtl: normalizeRtlClient(status.config.chatRtl),
      chatInputRtl: normalizeRtlClient(status.config.chatInputRtl),
    };
    selectedFont = savedSnapshot.uiFont;
    if (allFonts.length > 0 && !allFonts.includes(selectedFont)) {
      selectedFont = allFonts.includes('Vazirmatn') ? 'Vazirmatn' : allFonts[0];
    }
    selectedWeight = resolveWeightForFont(selectedFont, savedSnapshot.uiFontWeight);
    sizeInput.value = String(savedSnapshot.uiFontSize).replace('px', '');
    selectedLineHeight = savedSnapshot.chatLineHeight;
    selectedChatRtl = savedSnapshot.chatRtl;
    selectedInputRtl = savedSnapshot.chatInputRtl;
  }

  renderStatusPanel(status);
  renderFontGrid(fontSearch.value);
  renderWeightOptions();
  updatePreview();
}

function syncStatusAndFonts(status) {
  if (!status) return;
  applyAppMeta(status);
  if (typeof status.fontFaces === 'string') updateGuiFontFaces(status.fontFaces);
  if (Array.isArray(status.fonts)) {
    allFonts = status.fonts;
    fontWeightsMap = status.fontWeights || {};
    fontCountEl.textContent = allFonts.length > 0 ? (allFonts.length + ' فونت') : 'فونتی یافت نشد';
    fontSearch.classList.toggle('visible', allFonts.length > 8);
    renderFontGrid(fontSearch.value);
    renderWeightOptions();
  }
  renderStatusPanel(status);
}

async function refreshStatus(notify = false) {
  const preserveEdits = isFormDirty() ? captureFormState() : null;
  const res = await fetch('/api/status');
  const status = await res.json();
  applyLoadedData(status);
  if (preserveEdits) {
    restoreFormState(preserveEdits);
    renderFontGrid(fontSearch.value);
    renderWeightOptions();
    updatePreview();
  }
  if (notify) {
    showToast('✅ لیست فونت‌ها و وضعیت برنامه به‌روزرسانی شد (' + (status.fonts ? status.fonts.length : 0) + ' فونت).', 'success');
  }
}

async function openFontsFolder() {
  try {
    const r = await fetch('/api/open-fonts', { method: 'POST' });
    const res = await r.json();
    if (res.success) {
      showToast('📁 پوشه فونت‌ها باز شد. پس از افزودن فونت روی «به‌روزرسانی» کلیک کنید.', 'info');
    } else {
      showToast('❌ ' + res.error, 'error');
    }
  } catch (e) {
    showToast('❌ خطا در باز کردن پوشه فونت‌ها.', 'error');
  }
}

async function checkAppUpdate() {
  const badge = document.getElementById('updateBadge');
  const btn = document.getElementById('btnCheckUpdate');
  if (!badge || !btn) return;
  btn.disabled = true;
  badge.className = 'badge badge-info';
  badge.textContent = 'آپدیت: در حال بررسی...';
  badge.onclick = null;
  badge.style.cursor = 'default';

  try {
    const r = await fetch('/api/check-update');
    const info = await r.json();
    if (info.status === 'update_available' && info.latestVersion) {
      badge.className = 'badge badge-warn';
      badge.textContent = 'نسخه جدید v' + info.latestVersion;
      if (info.releaseUrl) {
        badge.style.cursor = 'pointer';
        badge.title = 'باز کردن صفحه دانلود در GitHub';
        badge.onclick = () => window.open(info.releaseUrl, '_blank', 'noopener');
      }
      showToast('⬆️ نسخه جدید v' + info.latestVersion + ' منتشر شده است (برای باز کردن روی نشانگر کلیک کنید).', 'info');
    } else if (info.status === 'up_to_date') {
      badge.className = 'badge badge-ok';
      badge.textContent = 'برنامه به‌روز است';
      showToast('✅ شما از آخرین نسخه (v' + info.currentVersion + ') استفاده می‌کنید.', 'success');
    } else if (info.status === 'unpublished') {
      badge.className = 'badge badge-neutral';
      badge.textContent = 'نسخه محلی';
      showToast('ℹ️ هنوز انتشاری در GitHub Releases ثبت نشده است.', 'info');
    } else {
      badge.className = 'badge badge-err';
      badge.textContent = 'خطای بررسی آپدیت';
      showToast('❌ امکان بررسی به‌روزرسانی وجود نداشت (اتصال اینترنت یا GitHub را بررسی کنید).', 'error');
    }
  } catch (e) {
    badge.className = 'badge badge-err';
    badge.textContent = 'خطای بررسی آپدیت';
    showToast('❌ خطا در ارتباط با سرور هنگام بررسی آپدیت.', 'error');
  } finally {
    btn.disabled = false;
  }
}

function getFormPayload() {
  return {
    uiFont: selectedFont || 'Vazirmatn',
    uiFontWeight: resolveWeightForFont(selectedFont || 'Vazirmatn', selectedWeight),
    uiFontSize: clampSize(sizeInput.value) + 'px',
    chatLineHeight: normalizeLineHeightClient(selectedLineHeight),
    chatRtl: selectedChatRtl,
    chatInputRtl: selectedInputRtl,
  };
}

function askConfirm(action) {
  pendingAction = action;
  const bar = document.getElementById('confirmBar');
  const text = document.getElementById('confirmText');
  const needsAsarInstall = currentStatus && currentStatus.asarPackageInstalled === false;
  const runningPrefix = currentStatus && currentStatus.antigravityRunning
    ? '⚠️ برنامه Antigravity هم‌اکنون باز است! ابتدا آن را کاملاً ببندید. '
    : '';
  if (action === 'install') {
    text.textContent = 'پکیج @electron/asar روی سیستم محلی نیست. اجازه می‌دهید با "npm install" در پوشه ابزار نصب شود؟';
  } else if (action === 'patch') {
    if (needsAsarInstall) {
      pendingAction = 'install_and_patch';
      text.textContent = runningPrefix + 'پکیج مورد نیاز (@electron/asar) هنوز نصب نیست. اجازه می‌دهید ابتدا با npm نصب شود و سپس پچ اعمال گردد؟';
    } else {
      text.textContent = runningPrefix + 'پیش از اعمال پچ، مطمئن شوید Antigravity کاملاً بسته است. ادامه می‌دهید؟';
    }
  } else {
    text.textContent = runningPrefix + 'نسخه اصلی Antigravity از پشتیبان بازگردانی شود؟ (ابتدا برنامه را ببندید)';
  }
  bar.classList.add('visible');
}

function cancelConfirm() {
  pendingAction = null;
  document.getElementById('confirmBar').classList.remove('visible');
}

async function installAsarPackageClient() {
  isOperating = true;
  updateActionButtons(currentStatus || {});
  showToast('⏳ در حال نصب پکیج @electron/asar با npm... لطفاً صبر کنید.', 'info');
  try {
    const r = await fetch('/api/install-asar', { method: 'POST' });
    const res = await r.json();
    if (res.success) {
      if (res.status) syncStatusAndFonts(res.status);
      showToast('✅ پکیج @electron/asar با موفقیت نصب شد.', 'success');
      return true;
    }
    showToast('❌ خطا در نصب پکیج: ' + res.error, 'error');
    return false;
  } catch (e) {
    showToast('❌ خطا در ارتباط با سرور هنگام نصب پکیج.', 'error');
    return false;
  } finally {
    isOperating = false;
    if (currentStatus) renderStatusPanel(currentStatus);
  }
}

async function runConfirmedAction() {
  const action = pendingAction;
  cancelConfirm();
  if (action === 'install') {
    await installAsarPackageClient();
  } else if (action === 'install_and_patch') {
    const ok = await installAsarPackageClient();
    if (ok) await applyPatch();
  } else if (action === 'patch') {
    await applyPatch();
  } else if (action === 'restore') {
    await restorePatch();
  }
}

function handlePrimaryAction() {
  if (currentStatus && currentStatus.patched) saveConfig();
  else askConfirm('patch');
}

function handleSecondaryAction() {
  if (currentStatus && currentStatus.patched) askConfirm('patch');
  else saveConfig();
}

async function setCustomAsar() {
  const pathVal = document.getElementById('customAsarInput').value.trim();
  if (!pathVal) {
    showToast('❌ لطفاً مسیر فایل app.asar یا پوشه نصب Antigravity را وارد کنید.', 'error');
    return;
  }
  try {
    const r = await fetch('/api/asar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asarPath: pathVal }),
    });
    const res = await r.json();
    if (res.success) {
      applyLoadedData(res.status);
      showToast('✅ مسیر Antigravity ثبت شد.', 'success');
    } else {
      showToast('❌ ' + res.error, 'error');
    }
  } catch (e) {
    showToast('❌ خطا در ارتباط با سرور.', 'error');
  }
}

async function saveConfig() {
  cancelConfirm();
  try {
    const payload = getFormPayload();
    const r = await fetch('/api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const res = await r.json();
    if (res.success) {
      savedSnapshot = {
        uiFont: res.config.uiFont,
        uiFontWeight: Number(res.config.uiFontWeight) || 400,
        uiFontSize: res.config.uiFontSize,
        chatLineHeight: normalizeLineHeightClient(res.config.chatLineHeight),
        chatRtl: normalizeRtlClient(res.config.chatRtl),
        chatInputRtl: normalizeRtlClient(res.config.chatInputRtl),
      };
      if (res.status) syncStatusAndFonts(res.status);
      updateDirtyState();
      const msg = res.status && res.status.patched
        ? (res.fontsSynced === false
          ? '✅ تنظیمات ذخیره شد. چون Antigravity باز است، انتقال فونت‌ها پس از بستن برنامه انجام می‌شود.'
          : '✅ تنظیمات ذخیره شد. برای اعمال تغییر، Antigravity را ری‌استارت کنید.')
        : '✅ تنظیمات ذخیره شد. برای فعال‌سازی روی برنامه، «اعمال پچ و ذخیره» را بزنید.';
      showToast(msg, 'success');
    } else {
      showToast('❌ خطا: ' + res.error, 'error');
    }
  } catch (e) {
    showToast('❌ خطا در ذخیره تنظیمات.', 'error');
  }
}

async function applyPatch() {
  isOperating = true;
  updateActionButtons(currentStatus || {});
  showToast('⏳ در حال اعمال پچ و انتقال فونت‌ها... لطفاً صبر کنید.', 'info');

  try {
    const r = await fetch('/api/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(getFormPayload()),
    });
    const res = await r.json();
    if (res.success) {
      savedSnapshot = {
        uiFont: res.config.uiFont,
        uiFontWeight: Number(res.config.uiFontWeight) || 400,
        uiFontSize: res.config.uiFontSize,
        chatLineHeight: normalizeLineHeightClient(res.config.chatLineHeight),
        chatRtl: normalizeRtlClient(res.config.chatRtl),
        chatInputRtl: normalizeRtlClient(res.config.chatInputRtl),
      };
      if (res.status) syncStatusAndFonts(res.status);
      updateDirtyState();
      showToast('✅ پچ با موفقیت اعمال شد! حالا می‌توانید Antigravity را باز کنید.', 'success');
    } else {
      if (res.status) syncStatusAndFonts(res.status);
      showToast('❌ خطا در پچ: ' + res.error, 'error');
    }
  } catch (e) {
    showToast('❌ خطا در ارتباط با سرور هنگام پچ.', 'error');
  } finally {
    isOperating = false;
    if (currentStatus) renderStatusPanel(currentStatus);
  }
}

async function restorePatch() {
  isOperating = true;
  updateActionButtons(currentStatus || {});
  showToast('⏳ در حال بازگردانی نسخه اصلی...', 'info');

  try {
    const r = await fetch('/api/restore', { method: 'POST' });
    const res = await r.json();
    if (res.success) {
      if (res.status) syncStatusAndFonts(res.status);
      showToast('✅ نسخه اصلی با موفقیت بازگردانی شد! Antigravity را دوباره باز کنید.', 'success');
    } else {
      if (res.status) syncStatusAndFonts(res.status);
      showToast('❌ خطا در بازگردانی: ' + res.error, 'error');
    }
  } catch (e) {
    showToast('❌ خطا در ارتباط با سرور هنگام بازگردانی.', 'error');
  } finally {
    isOperating = false;
    if (currentStatus) renderStatusPanel(currentStatus);
  }
}
