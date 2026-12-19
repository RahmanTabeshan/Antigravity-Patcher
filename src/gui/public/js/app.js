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
