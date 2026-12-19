function toggleRegionPathEditor() {
  const box = document.getElementById('regionPathOverrideBox');
  if (!box) return;
  box.classList.toggle('visible');
  if (box.classList.contains('visible')) {
    const input = document.getElementById('customRegionInput');
    if (regionStatus && regionStatus.managerPath && !input.value) {
      input.value = regionStatus.managerPath;
    }
    input.focus();
  }
}

async function setCustomRegionPath() {
  const input = document.getElementById('customRegionInput');
  const pathVal = input ? input.value.trim() : '';
  if (!pathVal) {
    showToast('❌ لطفاً مسیر Antigravity یا language_server.exe را وارد کنید.', 'error');
    return;
  }
  try {
    const r = await fetch('/api/region/path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ managerPath: pathVal }),
    });
    const res = await r.json();
    if (res.success && res.status) {
      renderRegionStatus(res.status);
      if (res.asarSynced && res.patchStatus) applyLoadedData(res.patchStatus);
      else if (res.patchStatus) syncStatusAndFonts(res.patchStatus);
      else if (res.asarSynced) await refreshStatus();
      document.getElementById('regionPathOverrideBox').classList.remove('visible');
      showToast('✅ مسیر فایل Antigravity ثبت شد.', 'success');
    } else {
      showToast('❌ ' + (res.error || 'مسیر معتبر نیست.'), 'error');
    }
  } catch (e) {
    showToast('❌ خطا در ارتباط با سرور.', 'error');
  }
}

function renderRegionStatus(status) {
  cancelRegionConfirm();
  regionStatus = status;
  const badge = document.getElementById('regionBadge');
  const stateText = document.getElementById('regionStateText');
  const applyButton = document.getElementById('regionApplyButton');
  const restoreButton = document.getElementById('regionRestoreButton');
  const isBusyProcess = Boolean(status.antigravityRunning || status.managerRunning);
  const versionLabel = status.version ? ('Antigravity ' + status.version) : 'Antigravity';
  const runningLabel = status.antigravityRunning
    ? 'Antigravity در حال اجراست'
    : 'پروسس language_server.exe در حال اجراست';

  if (!status.found) {
    badge.className = 'badge badge-warn';
    badge.textContent = 'نصب پیدا نشد';
    stateText.textContent = 'Antigravity پیدا نشد؛ نصب برنامه یا مسیر دستی را بررسی کنید.';
  } else if (status.state === 'patched') {
    badge.className = 'badge badge-ok';
    badge.textContent = 'پچ فعال است';
    stateText.textContent = isBusyProcess
      ? (versionLabel + '؛ ' + runningLabel + '؛ برای بازگردانی ابتدا آن را ببندید.')
      : (versionLabel + '؛ تغییر فعال است.');
  } else if (status.state === 'partial') {
    badge.className = 'badge badge-warn';
    badge.textContent = 'پچ ناقص';
    stateText.textContent = isBusyProcess
      ? (versionLabel + '؛ ' + runningLabel + '؛ برای تکمیل پچ ابتدا آن را ببندید.')
      : (versionLabel + '؛ بخشی از تغییرات اعمال شده؛ برای تکمیل دوباره «اعمال تغییر» را بزنید.');
  } else if (status.state === 'unpatched') {
    badge.className = 'badge badge-info';
    badge.textContent = 'آمادهٔ پچ';
    stateText.textContent = isBusyProcess
      ? (versionLabel + '؛ ' + runningLabel + '؛ قبل از اعمال تغییر آن را ببندید.')
      : (versionLabel + ' آمادهٔ اعمال تغییر است.');
  } else if (status.state === 'unsupported') {
    badge.className = 'badge badge-err';
    badge.textContent = 'معماری پشتیبانی‌نشده';
    stateText.textContent = versionLabel + '؛ فقط نسخهٔ ویندوز x64 پشتیبانی می‌شود.';
  } else {
    badge.className = 'badge badge-err';
    badge.textContent = status.version ? 'ساختار ناشناخته' : 'نسخهٔ ناشناخته';
    stateText.textContent = status.version
      ? ('نسخهٔ ' + status.version + ' شناسایی شد، اما ساختار language_server.exe شناخته نیست؛ اعمال تغییر غیرفعال است.')
      : 'نسخه و ساختار language_server.exe شناسایی نشد؛ اعمال تغییر غیرفعال است.';
  }

  applyButton.disabled = !status.found || (status.state !== 'unpatched' && status.state !== 'partial') || isBusyProcess;
  restoreButton.disabled = !status.found || (status.state !== 'patched' && status.state !== 'partial') || !status.backupExists || isBusyProcess;
}

async function refreshRegionStatus(notify = false, forceRefresh = false) {
  try {
    const r = await fetch('/api/region/status' + (forceRefresh ? '?refresh=1' : ''));
    const status = await r.json();
    if (!r.ok) throw new Error(status.error || 'خطا در بررسی فایل');
    renderRegionStatus(status);
    if (notify) showToast(status.found ? 'وضعیت Antigravity به‌روزرسانی شد.' : 'Antigravity پیدا نشد؛ نصب برنامه را بررسی کنید.', status.found ? 'success' : 'info');
  } catch (e) {
    if (notify) showToast('❌ ' + (e.message || 'بررسی وضعیت انجام نشد؛ دوباره تلاش کنید.'), 'error');
  }
}

function cancelRegionConfirm() {
  pendingRegionAction = null;
  const bar = document.getElementById('regionConfirmBar');
  if (bar) bar.classList.remove('visible');
}

function confirmRegionAction(action) {
  if (!regionStatus || !regionStatus.found) { showToast('ابتدا Antigravity را پیدا کنید.', 'error'); return; }
  if (regionStatus.antigravityRunning || regionStatus.managerRunning) { showToast('ابتدا Antigravity و پروسس‌های آن را ببندید.', 'error'); return; }
  const bar = document.getElementById('regionConfirmBar');
  const text = document.getElementById('regionConfirmText');
  if (!bar || !text) {
    executeRegionAction(action);
    return;
  }
  pendingRegionAction = action;
  text.textContent = action === 'patch'
    ? 'تغییر Region در Antigravity اعمال شود؟ پیش از ادامه مطمئن شوید برنامه کاملاً بسته است.'
    : 'تغییرات قبلی بازگردانی شوند؟ پیش از ادامه مطمئن شوید برنامه کاملاً بسته است.';
  bar.classList.add('visible');
}

async function runRegionConfirm() {
  const action = pendingRegionAction;
  cancelRegionConfirm();
  if (action) await executeRegionAction(action);
}

async function executeRegionAction(action) {
  const buttons = [document.getElementById('regionApplyButton'), document.getElementById('regionRestoreButton')];
  buttons.forEach(button => { button.disabled = true; });
  showToast(action === 'patch' ? 'در حال اعمال پچ…' : 'در حال بازگردانی…', 'info');
  let gotStatus = false;
  try {
    const r = await fetch('/api/region/' + action, { method: 'POST' });
    const result = await r.json();
    if (result.status) {
      gotStatus = true;
      renderRegionStatus(result.status);
    }
    if (!r.ok || !result.success) throw new Error(result.error || 'عملیات انجام نشد.');
    showToast(action === 'patch' ? 'تغییر اعمال شد؛ Antigravity را دوباره باز کنید.' : 'تغییرات بازگردانی شدند.', 'success');
  } catch (e) {
    showToast('❌ ' + (e.message || 'عملیات انجام نشد؛ وضعیت Antigravity را بررسی و دوباره تلاش کنید.'), 'error');
  } finally {
    if (!gotStatus) await refreshRegionStatus();
  }
}
