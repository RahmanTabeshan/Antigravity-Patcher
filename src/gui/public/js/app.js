function switchPage(name) {
  const fonts = name === 'fonts';
  document.getElementById('fontsPage').classList.toggle('hidden', !fonts);
  document.getElementById('regionPage').classList.toggle('hidden', fonts);
  document.getElementById('fontTab').classList.toggle('active', fonts);
  document.getElementById('regionTab').classList.toggle('active', !fonts);
  if (!fonts) refreshRegionStatus();
  else cancelRegionConfirm();
}

fontSearch.addEventListener('input', e => renderFontGrid(e.target.value));
sizeSlider.addEventListener('input', e => setFontSize(e.target.value));
sizeInput.addEventListener('change', () => {
  clearMessagesOnEdit();
  updatePreview();
});
document.getElementById('customAsarInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') setCustomAsar();
});
const customRegionInputEl = document.getElementById('customRegionInput');
if (customRegionInputEl) {
  customRegionInputEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') setCustomRegionPath();
  });
}

refreshStatus().catch(() => {
  showToast('❌ خطا در دریافت وضعیت اولیه از سرور.', 'error');
});
refreshRegionStatus();

(function initTabLifecycle() {
  const tabId = (window.crypto && typeof window.crypto.randomUUID === 'function')
    ? window.crypto.randomUUID()
    : (Date.now() + '-' + Math.random().toString(36).slice(2));
  const payload = JSON.stringify({ tabId });

  function sendHeartbeat() {
    fetch('/api/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }).catch(() => {});
  }

  let byeSent = false;
  function sendBye() {
    if (byeSent) return;
    byeSent = true;
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/bye', new Blob([payload], { type: 'application/json' }));
        return;
      }
    } catch (_) {}
    fetch('/api/bye', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }

  sendHeartbeat();
  setInterval(sendHeartbeat, 7000);
  window.addEventListener('pagehide', sendBye);
})();
