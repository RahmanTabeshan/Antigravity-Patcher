function getWeightsForFont(font) {
  return fontWeightsMap && Array.isArray(fontWeightsMap[font]) && fontWeightsMap[font].length > 0
    ? fontWeightsMap[font]
    : [400, 500, 600, 700];
}

function resolveWeightForFont(font, desired) {
  const list = getWeightsForFont(font);
  const target = Number(desired) || 400;
  if (list.includes(target)) return target;
  let best = list[0];
  for (let i = 1; i < list.length; i += 1) {
    const diffCur = Math.abs(list[i] - target);
    const diffBest = Math.abs(best - target);
    if (diffCur < diffBest || (diffCur === diffBest && list[i] === 400)) {
      best = list[i];
    }
  }
  return best;
}

function selectWeight(weight) {
  selectedWeight = resolveWeightForFont(selectedFont, weight);
  clearMessagesOnEdit();
  renderWeightOptions();
  renderFontGrid(fontSearch.value);
  updatePreview();
}

function renderWeightOptions() {
  if (!weightOptionsEl) return;
  const weights = getWeightsForFont(selectedFont);
  selectedWeight = resolveWeightForFont(selectedFont, selectedWeight);
  weightOptionsEl.innerHTML = '';

  weights.forEach(w => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'weight-chip' + (w === selectedWeight ? ' active' : '');
    btn.style.fontFamily = "'" + escapeCssFontName(selectedFont) + "', 'Vazirmatn', sans-serif";
    btn.style.fontWeight = String(w);
    btn.onclick = () => selectWeight(w);

    const label = document.createElement('span');
    label.textContent = WEIGHT_LABELS[w] || String(w);
    const num = document.createElement('span');
    num.className = 'weight-num latin-num';
    num.lang = 'en';
    num.textContent = String(w);

    btn.appendChild(label);
    btn.appendChild(num);
    weightOptionsEl.appendChild(btn);
  });
}

function applyDirectionStyle(el, mode) {
  if (!el) return;
  if (mode === 'auto') {
    el.setAttribute('dir', 'auto');
    el.style.direction = '';
    el.style.unicodeBidi = 'plaintext';
    el.style.textAlign = 'start';
  } else if (mode === true) {
    el.removeAttribute('dir');
    el.style.unicodeBidi = '';
    el.style.direction = 'rtl';
    el.style.textAlign = 'right';
  } else {
    el.removeAttribute('dir');
    el.style.unicodeBidi = '';
    el.style.direction = 'ltr';
    el.style.textAlign = 'left';
  }
}

function updatePreview() {
  const size = clampSize(sizeInput.value);
  const lineHeight = normalizeLineHeightClient(selectedLineHeight);
  selectedWeight = resolveWeightForFont(selectedFont, selectedWeight);
  sizeSlider.value = size;
  sizeInput.value = size;
  sizeLabel.textContent = size + 'px';

  const stack = "'" + escapeCssFontName(selectedFont) + "', 'Vazirmatn', sans-serif";
  previewUser.style.fontFamily = stack;
  previewUser.style.fontWeight = String(selectedWeight);
  previewUser.style.fontSize = size + 'px';
  previewUser.style.lineHeight = String(lineHeight);
  applyDirectionStyle(previewUser, selectedChatRtl);
  previewUser.style.alignSelf = selectedChatRtl === false ? 'flex-end' : 'flex-start';

  previewModel.style.fontFamily = stack;
  previewModel.style.fontWeight = String(selectedWeight);
  previewModel.style.fontSize = size + 'px';
  previewModel.style.lineHeight = String(lineHeight);
  applyDirectionStyle(previewModel, selectedChatRtl);

  if (previewInput) {
    previewInput.style.fontFamily = stack;
    previewInput.style.fontWeight = String(selectedWeight);
    previewInput.style.fontSize = size + 'px';
    previewInput.style.lineHeight = String(lineHeight);
    applyDirectionStyle(previewInput, selectedInputRtl);
  }

  previewMeta.textContent = [selectedFont, String(selectedWeight), size + 'px', String(lineHeight)].join(' · ');

  document.querySelectorAll('.preset-chip[data-size]').forEach(chip => {
    chip.classList.toggle('active', Number(chip.dataset.size) === size);
  });
  document.querySelectorAll('.lh-chip').forEach(chip => {
    chip.classList.toggle('active', Math.abs(Number(chip.dataset.lh) - lineHeight) < 0.01);
  });
  document.querySelectorAll('[data-conv-dir]').forEach(btn => {
    btn.classList.toggle('active', String(selectedChatRtl) === btn.dataset.convDir);
  });
  document.querySelectorAll('[data-input-dir]').forEach(btn => {
    btn.classList.toggle('active', String(selectedInputRtl) === btn.dataset.inputDir);
  });

  updateDirtyState();
}

function setLineHeight(val) {
  selectedLineHeight = normalizeLineHeightClient(val);
  clearMessagesOnEdit();
  updatePreview();
}

function setChatRtlMode(mode) {
  selectedChatRtl = normalizeRtlClient(mode);
  clearMessagesOnEdit();
  updatePreview();
}

function setInputRtlMode(mode) {
  selectedInputRtl = normalizeRtlClient(mode);
  clearMessagesOnEdit();
  updatePreview();
}

function resetToDefaults() {
  selectedFont = allFonts.includes('Vazirmatn') ? 'Vazirmatn' : (allFonts[0] || 'Vazirmatn');
  selectedWeight = resolveWeightForFont(selectedFont, 400);
  sizeInput.value = '15';
  selectedLineHeight = 1.65;
  selectedChatRtl = false;
  selectedInputRtl = false;
  cancelConfirm();
  renderFontGrid(fontSearch.value);
  renderWeightOptions();
  updatePreview();
  showToast('ℹ️ مقادیر به تنظیمات پیش‌فرض برگردانده شد (برای ثبت ذخیره/اعمال کنید).', 'info');
}

function setFontSize(val) {
  sizeInput.value = clampSize(val);
  clearMessagesOnEdit();
  updatePreview();
}

function stepSize(delta) {
  setFontSize(clampSize(sizeInput.value) + delta);
}

function selectFont(font) {
  selectedFont = font;
  selectedWeight = resolveWeightForFont(font, selectedWeight);
  clearMessagesOnEdit();
  renderFontGrid(fontSearch.value);
  renderWeightOptions();
  updatePreview();
}

function renderFontGrid(filterText = '') {
  fontGrid.innerHTML = '';
  const q = (filterText || '').trim().toLowerCase();
  const filtered = q ? allFonts.filter(f => f.toLowerCase().includes(q)) : allFonts;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.style.gridColumn = '1 / -1';
    empty.style.textAlign = 'center';
    empty.style.color = '#94a0b8';
    empty.style.fontSize = '12.5px';
    empty.style.padding = '12px';
    empty.textContent = 'فونتی یافت نشد';
    fontGrid.appendChild(empty);
    return;
  }

  filtered.forEach(font => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'font-card' + (font === selectedFont ? ' selected' : '');
    card.onclick = () => selectFont(font);

    const top = document.createElement('div');
    top.className = 'font-card-top';

    const name = document.createElement('span');
    name.className = 'font-card-name';
    name.textContent = font;
    top.appendChild(name);

    if (font === selectedFont) {
      const tag = document.createElement('span');
      tag.className = 'font-tag';
      tag.textContent = 'انتخاب‌شده';
      top.appendChild(tag);
    } else if (font.toLowerCase() === 'vazirmatn') {
      const tag = document.createElement('span');
      tag.className = 'font-tag';
      tag.textContent = 'پیشنهادی';
      top.appendChild(tag);
    }

    const sample = document.createElement('div');
    sample.className = 'font-card-sample';
    sample.style.fontFamily = "'" + escapeCssFontName(font) + "', sans-serif";
    sample.style.fontWeight = String(resolveWeightForFont(font, selectedWeight));
    sample.textContent = 'نمونه متن فارسی · 123456';

    card.appendChild(top);
    card.appendChild(sample);
    fontGrid.appendChild(card);
  });
}
