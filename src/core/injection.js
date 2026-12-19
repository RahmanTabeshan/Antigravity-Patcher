const {
  INJECTION_MARKER,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  WEIGHT_ENTRIES,
} = require('./constants');
const { detectFontWeight, detectFamilyAndWeight, buildFontFaceRules } = require('./fonts');
const { normalizeConfig } = require('./config');

/**
 * Pure CSS builder shared by Node verification and the Electron runtime injection.
 * Applies uiFont globally across the entire UI, while restricting uiFontSize to the conversation window.
 * Must stay self-contained so buildCssFromSpec.toString() can be embedded into main.js.
 */
function buildCssFromSpec(entries, rawConfig, options) {
  const cfg = rawConfig || {};
  const opts = options || {};
  const uiFont = typeof cfg.uiFont === 'string' && cfg.uiFont.trim() ? cfg.uiFont.trim() : 'Vazirmatn';
  const rawWeight = Number(cfg.uiFontWeight);
  const uiFontWeight = Number.isFinite(rawWeight) && rawWeight >= 100 && rawWeight <= 900 ? rawWeight : 400;
  const codeFont = typeof cfg.codeFont === 'string' && cfg.codeFont.trim()
    ? cfg.codeFont.trim()
    : 'JetBrains Mono, Consolas, monospace';
  const uiFontSize = typeof cfg.uiFontSize === 'string' && cfg.uiFontSize.trim() ? cfg.uiFontSize.trim() : '15px';
  const rawLineHeight = Number(cfg.chatLineHeight);
  const chatLineHeight = Number.isFinite(rawLineHeight) && rawLineHeight >= 1.2 && rawLineHeight <= 2.4
    ? Math.round(rawLineHeight * 100) / 100
    : 1.65;
  const chatRtlMode = cfg.chatRtl === 'auto' ? 'auto' : Boolean(cfg.chatRtl);
  const chatInputRtlMode = cfg.chatInputRtl === 'auto' ? 'auto' : Boolean(cfg.chatInputRtl);

  const chatSelectors = [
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
  ];

  const fontFaceCSS = buildFontFaceRules(entries, 'font://local/', uiFont);
  const safeUiFont = String(uiFont).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]/g, ' ').replace(/</g, '\\3c ');
  const uiStack = "'" + safeUiFont + "', 'Segoe UI', Tahoma, sans-serif";
  const fontExclusions = ":not(code):not(code *):not(pre):not(pre *):not(kbd):not(samp):not(.monaco-editor):not(.monaco-editor *):not(.xterm):not(.xterm *):not([class*=\"codicon\"]):not([class*=\"codicon\"] *):not([class^=\"icon-\"]):not([class*=\" icon-\"]):not([class$=\"-icon\"]):not([class*=\"-icon \"]):not([class*=\"-icon-\"]):not(.icon):not(.icon *):not([class*=\"material-icon\"]):not([class*=\"octicon\"]):not([class*=\"lucide\"]):not(svg):not(svg *)";
  const sizeExclusions = ":not(h1):not(h1 *):not(h2):not(h2 *):not(h3):not(h3 *):not(h4):not(h4 *):not(h5):not(h5 *):not(h6):not(h6 *):not(button):not(button *):not(nav):not(nav *):not(header):not(header *):not(.window-controls):not(.window-controls *):not([data-testid=\"conversation-list-sidebar\"]):not([data-testid=\"conversation-list-sidebar\"] *)" + fontExclusions;
  const codeList = "code, code *, pre, pre *, kbd, samp, .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line, .monaco-editor .margin, .monaco-editor [class*=\"mtk\"]";
  const selStr = chatSelectors.join(', ');

  let sizeRule = "";
  if (opts.forceChatSizeOnDocument) {
    sizeRule =
      "*" + sizeExclusions + " {\n" +
      "  font-size: " + uiFontSize + " !important;\n" +
      "  line-height: " + chatLineHeight + " !important;\n" +
      "}\n";
  } else {
    sizeRule =
      ":is(" + selStr + ")" + sizeExclusions + ",\n" +
      ":is(" + selStr + ") *" + sizeExclusions + " {\n" +
      "  font-size: " + uiFontSize + " !important;\n" +
      "  line-height: " + chatLineHeight + " !important;\n" +
      "}\n";
  }

  function rtlPropsFor(mode) {
    if (mode === 'auto') {
      return "  unicode-bidi: plaintext !important;\n  text-align: start !important;\n";
    }
    return "  direction: rtl !important;\n  text-align: right !important;\n";
  }

  let rtlRule = "";
  const inputBoxStr = "[data-testid=\"agent-input-box\"], [id=\"antigravity.agentSidePanelInputBox\"], .surface-composer-card, .chat-editor-container";
  const inputKeepExclusion = ":not([data-testid=\"agent-input-box\"]):not([data-testid=\"agent-input-box\"] *):not([id=\"antigravity.agentSidePanelInputBox\"]):not([id=\"antigravity.agentSidePanelInputBox\"] *):not(.surface-composer-card):not(.surface-composer-card *):not(.chat-editor-container):not(.chat-editor-container *):not(textarea):not([contenteditable=\"true\"]):not([contenteditable=\"true\"] *):not([role=\"textbox\"]):not([role=\"textbox\"] *)";
  const uiCtrlExclusion = ":not(button):not(button *):not(nav):not(nav *):not(header):not(header *):not(.window-controls):not(.window-controls *):not([data-testid=\"conversation-list-sidebar\"]):not([data-testid=\"conversation-list-sidebar\"] *):not(pre):not(pre *):not(code):not(code *)";
  const ltrKeep = "pre, pre *, code, code *, kbd, samp, .monaco-editor, .monaco-editor *, .xterm, .xterm *";

  if (chatRtlMode) {
    const convTargets = "p, li, ol, ul, blockquote, h1, h2, h3, h4, h5, h6, table, td, th, [class*=\"prose\"], .markdown-body";
    const convExclusions = uiCtrlExclusion + inputKeepExclusion;

    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n:is(" + convTargets + ")" + convExclusions + " {\n" +
        rtlPropsFor(chatRtlMode) +
        "}\n";
    } else {
      rtlRule +=
        "\n:is(" + selStr + ") :is(" + convTargets + ")" + convExclusions + " {\n" +
        rtlPropsFor(chatRtlMode) +
        "}\n";
    }
  }

  if (chatInputRtlMode) {
    const inputInner = "textarea, [contenteditable=\"true\"], [role=\"textbox\"], input[type=\"text\"], p, div[data-slate-node]";
    const inputDirect =
      ":is(" + inputBoxStr + ") :is(" + inputInner + ")" + uiCtrlExclusion + ",\n" +
      ":is(" + inputBoxStr + "):is(textarea, [contenteditable=\"true\"], [role=\"textbox\"]),\n" +
      ":is(" + selStr + ") :is(textarea, [contenteditable=\"true\"], [role=\"textbox\"])" + uiCtrlExclusion;

    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n" + inputDirect + ",\n" +
        ":is(textarea, [contenteditable=\"true\"], [role=\"textbox\"])" + uiCtrlExclusion + " {\n" +
        rtlPropsFor(chatInputRtlMode) +
        "}\n";
    } else {
      rtlRule +=
        "\n" + inputDirect + " {\n" +
        rtlPropsFor(chatInputRtlMode) +
        "}\n";
    }
  }

  if (chatRtlMode || chatInputRtlMode) {
    if (opts.forceChatSizeOnDocument) {
      rtlRule +=
        "\n" + ltrKeep + " {\n" +
        "  direction: ltr !important;\n" +
        "  text-align: left !important;\n" +
        "}\n\n" +
        "code, kbd, samp {\n" +
        "  unicode-bidi: isolate !important;\n" +
        "}\n";
    } else {
      rtlRule +=
        "\n:is(" + selStr + ") :is(" + ltrKeep + ") {\n" +
        "  direction: ltr !important;\n" +
        "  text-align: left !important;\n" +
        "}\n\n" +
        ":is(" + selStr + ") :is(code, kbd, samp) {\n" +
        "  unicode-bidi: isolate !important;\n" +
        "}\n";
    }
  }

  let weightRule = "";
  if (uiFontWeight !== 400) {
    const boldKeep = uiFontWeight < 700
      ? ":not(strong):not(strong *):not(b):not(b *):not(h1):not(h1 *):not(h2):not(h2 *):not(h3):not(h3 *):not(h4):not(h4 *):not(h5):not(h5 *):not(h6):not(h6 *)"
      : "";
    weightRule =
      "\n*" + fontExclusions + boldKeep + " {\n" +
      "  font-weight: " + uiFontWeight + " !important;\n" +
      "}\n";
  }

  return fontFaceCSS + "\n\n" +
    "*" + fontExclusions + " {\n" +
    "  font-family: " + uiStack + " !important;\n" +
    "}\n\n" +
    codeList + " {\n" +
    "  font-family: " + codeFont + " !important;\n" +
    "}\n" +
    weightRule + "\n" +
    sizeRule +
    rtlRule;
}

/**
 * Self-contained DOM helper executed inside Electron webContents.
 * Automatically locates and tags the conversation pane (above agent-input-box)
 * without needing manual selectors, and syncs open Shadow DOM roots.
 */
function setupConversationDomFn(css, domOpts) {
  try {
    const dirFlags = domOpts || {};

    function markConversationPanes() {
      const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]');
      const anchors = document.querySelectorAll(
        '[data-testid="agent-input-box"], [id="antigravity.agentSidePanelInputBox"], .interactive-session, .chat-editor-container'
      );

      for (let i = 0; i < anchors.length; i += 1) {
        const anchor = anchors[i];
        const ar = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { width: 0, height: 0 };
        let bestPane = null;
        let cur = anchor.parentElement;

        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (sidebar && cur.contains(sidebar)) break;
          if (cur.querySelector('.window-controls, .monaco-workbench > .part.editor, .part.titlebar, .part.statusbar')) break;

          const r = cur.getBoundingClientRect ? cur.getBoundingClientRect() : { width: 0, height: 0 };
          if (ar.width > 0 && r.width > ar.width * 1.15) break;

          if (r.height > ar.height + 100 && (ar.width === 0 || r.width >= ar.width * 0.8)) {
            bestPane = cur;
          }
          cur = cur.parentElement;
        }

        if (bestPane && bestPane.getAttribute('data-ag-chat-pane') !== '1') {
          bestPane.setAttribute('data-ag-chat-pane', '1');
        }
      }
    }

    function isShadowRootAttached(sr) {
      if (!sr) return false;
      const host = sr.host;
      if (!host || typeof host.isConnected !== 'boolean') return true;
      return host.isConnected;
    }

    function getShadowRootRegistry() {
      const registry = Array.isArray(window.__agFontShadowRoots__) ? window.__agFontShadowRoots__ : (window.__agFontShadowRoots__ = []);
      for (let i = registry.length - 1; i >= 0; i -= 1) {
        if (!isShadowRootAttached(registry[i])) registry.splice(i, 1);
      }
      return registry;
    }

    function collectShadowRoots(node, out) {
      if (!node || node.nodeType !== 1) return;
      if (node.shadowRoot && out.indexOf(node.shadowRoot) === -1) out.push(node.shadowRoot);
      if (typeof node.querySelectorAll === 'function') {
        const descendants = node.querySelectorAll('*');
        for (let i = 0; i < descendants.length; i += 1) {
          const sr = descendants[i].shadowRoot;
          if (sr && out.indexOf(sr) === -1) out.push(sr);
        }
      }
    }

    function applyStyleToShadowRoot(sr, activeCss) {
      if (!sr) return;
      let st = typeof sr.getElementById === 'function' ? sr.getElementById('__ag_font_patch__') : null;
      if (!st) {
        st = document.createElement('style');
        st.id = '__ag_font_patch__';
        sr.appendChild(st);
      }
      if (st.textContent !== activeCss) st.textContent = activeCss;
    }

    function applyShadowCss(activeCss, scopeNodes) {
      const registry = getShadowRootRegistry();
      const targets = [];
      const addTarget = sr => {
        if (!isShadowRootAttached(sr)) return;
        if (registry.indexOf(sr) === -1) registry.push(sr);
        if (targets.indexOf(sr) === -1) targets.push(sr);
      };
      const cssChanged = window.__agAppliedFontCss__ !== activeCss;

      if (Array.isArray(scopeNodes)) {
        for (let i = 0; i < scopeNodes.length; i += 1) {
          const node = scopeNodes[i];
          if (node && node.nodeType === 1) {
            const found = [];
            collectShadowRoots(node, found);
            for (let j = 0; j < found.length; j += 1) addTarget(found[j]);
          }
        }
        if ((cssChanged || !window.__agShadowCssReady__) && registry.length) {
          for (let i = 0; i < registry.length; i += 1) addTarget(registry[i]);
        }
      } else {
        const found = [];
        if (document.documentElement) collectShadowRoots(document.documentElement, found);
        for (let i = 0; i < found.length; i += 1) addTarget(found[i]);
        for (let i = 0; i < registry.length; i += 1) addTarget(registry[i]);
      }

      for (let i = 0; i < targets.length; i += 1) {
        applyStyleToShadowRoot(targets[i], activeCss);
      }
      window.__agAppliedFontCss__ = activeCss;
      window.__agShadowCssReady__ = true;
    }

    function styleDiscoveredShadowRoot(sr) {
      if (!isShadowRootAttached(sr)) return;
      const registry = getShadowRootRegistry();
      if (registry.indexOf(sr) === -1) registry.push(sr);
      if (window.__agLatestFontCss__) applyStyleToShadowRoot(sr, window.__agLatestFontCss__);
    }

    function installShadowRootHook() {
      try {
        const ElementCtor = window.Element;
        if (!ElementCtor || !ElementCtor.prototype || typeof ElementCtor.prototype.attachShadow !== 'function') return;
        if (window.__agAttachShadowHooked__) return;
        const originalAttachShadow = ElementCtor.prototype.attachShadow;
        ElementCtor.prototype.attachShadow = function() {
          const sr = originalAttachShadow.apply(this, arguments);
          try {
            if (sr) {
              styleDiscoveredShadowRoot(sr);
              // Re-apply after the caller has populated (or replaced) the new shadow root's content.
              setTimeout(function() {
                try {
                  if (sr) styleDiscoveredShadowRoot(sr);
                } catch (e) {}
              }, 0);
            }
          } catch (e) {}
          return sr;
        };
        window.__agAttachShadowHooked__ = true;
      } catch (e) {}
    }

    function syncAutoDirections() {
      if (typeof document.querySelectorAll !== 'function') return;
      if (window.__agDirFlags__ && window.__agDirFlags__.autoConv) {
        const blocks = document.querySelectorAll('[data-ag-chat-pane="1"] p, [data-ag-chat-pane="1"] li, [data-ag-chat-pane="1"] blockquote, .chat-markdown-part p, .markdown-body p');
        for (let i = 0; i < blocks.length; i += 1) {
          const el = blocks[i];
          if (el.closest && el.closest('pre, code, .monaco-editor, [data-testid="agent-input-box"]')) continue;
          if (el.getAttribute('dir') !== 'auto') el.setAttribute('dir', 'auto');
        }
      }
      if (window.__agDirFlags__ && window.__agDirFlags__.autoInput) {
        const inputs = document.querySelectorAll('[data-testid="agent-input-box"] textarea, [data-testid="agent-input-box"] [contenteditable="true"], [data-testid="agent-input-box"] p, .surface-composer-card textarea, .surface-composer-card [contenteditable="true"], .chat-editor-container [contenteditable="true"]');
        for (let i = 0; i < inputs.length; i += 1) {
          if (inputs[i].getAttribute('dir') !== 'auto') inputs[i].setAttribute('dir', 'auto');
        }
      }
    }

    window.__agLatestFontCss__ = css;
    window.__agDirFlags__ = dirFlags;
    installShadowRootHook();
    markConversationPanes();
    syncAutoDirections();
    applyShadowCss(css);

    if (!window.__agFontObserver__ && document.body && typeof MutationObserver === 'function') {
      let timer = null;
      const pendingNodes = [];
      const obs = new MutationObserver(function(mutations) {
        if (Array.isArray(mutations)) {
          for (let i = 0; i < mutations.length; i += 1) {
            const added = mutations[i] && mutations[i].addedNodes;
            if (!added) continue;
            for (let j = 0; j < added.length; j += 1) pendingNodes.push(added[j]);
          }
        }
        if (timer) return;
        timer = setTimeout(function() {
          timer = null;
          const nodes = pendingNodes.splice(0, pendingNodes.length);
          markConversationPanes();
          syncAutoDirections();
          if (window.__agLatestFontCss__) applyShadowCss(window.__agLatestFontCss__, nodes);
        }, 250);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      window.__agFontObserver__ = obs;
    }
  } catch (e) {}
}

/**
 * Generate the Electron main.js injection code.
 * Reads font-config.json dynamically on dom-ready, applies font globally,
 * and scopes font-size automatically to the conversation window.
 */
function buildInjectionCode(entries, defaultConfig) {
  const safeDefault = normalizeConfig(defaultConfig, { strict: false });
  const minimalEntries = entries.map(({ file, name, format, family, weight }) => ({
    file,
    name,
    format,
    family,
    weight,
  }));

  return `
${INJECTION_MARKER}
(function() {
  try {
    const { app, protocol, net } = require('electron');
    const fs = require('fs');
    const path = require('path');
    const { pathToFileURL } = require('url');

    const EMBEDDED_CONFIG = ${JSON.stringify(safeDefault)};
    const EMBEDDED_FONTS = ${JSON.stringify(minimalEntries)};
    const WEIGHT_ENTRIES = ${JSON.stringify(WEIGHT_ENTRIES)};
    const detectFontWeight = ${detectFontWeight.toString()};
    const detectFamilyAndWeight = ${detectFamilyAndWeight.toString()};
    const buildFontFaceRules = ${buildFontFaceRules.toString()};
    const buildCssFromSpec = ${buildCssFromSpec.toString()};
    const setupConversationDomFn = ${setupConversationDomFn.toString()};

    function getFontsDir() {
      return path.join(process.resourcesPath, 'antigravity-fonts');
    }

    function getRuntimeFontEntries() {
      try {
        const fontsDir = getFontsDir();
        if (!fs.existsSync(fontsDir)) return EMBEDDED_FONTS;
        const entries = [];
        const items = fs.readdirSync(fontsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        const pushFont = (relFile, categoryFolder) => {
          const ext = path.extname(relFile).toLowerCase();
          if (ext !== '.ttf' && ext !== '.otf') return;
          const name = path.parse(path.basename(relFile)).name;
          const format = ext === '.ttf' ? 'truetype' : 'opentype';
          const detected = detectFamilyAndWeight(name);
          const family = categoryFolder || detected.family;
          const weight = detected.weight;
          entries.push({ file: relFile.replace(/\\\\/g, '/'), name, ext: ext.slice(1), format, family, weight });
        };
        for (const item of items) {
          if (item.isDirectory()) {
            const subDir = path.join(fontsDir, item.name);
            const subFiles = fs.readdirSync(subDir, { withFileTypes: true })
              .filter(sub => sub.isFile())
              .sort((a, b) => a.name.localeCompare(b.name));
            for (const sub of subFiles) pushFont(path.posix.join(item.name, sub.name), item.name);
          } else if (item.isFile()) {
            pushFont(item.name, null);
          }
        }
        return entries.length > 0 ? entries : EMBEDDED_FONTS;
      } catch (e) {
        return EMBEDDED_FONTS;
      }
    }

    function sanitizeRuntimeFont(val, fallback) {
      if (typeof val !== 'string') return fallback;
      const trimmed = val.trim();
      if (!trimmed || /[{};:<>\\r\\n\\\\"']/.test(trimmed)) return fallback;
      return trimmed;
    }

    function sanitizeRuntimeSize(val, fallback) {
      if (val === undefined || val === null) return fallback;
      const m = String(val).trim().match(/^(\\d+(?:\\.\\d+)?)\\s*(?:px)?$/i);
      if (!m) return fallback;
      const n = Number(m[1]);
      if (!Number.isFinite(n) || n < ${MIN_FONT_SIZE} || n > ${MAX_FONT_SIZE}) return fallback;
      return n + 'px';
    }

    function sanitizeRuntimeWeight(val, fallback) {
      if (val === undefined || val === null || val === '') return fallback;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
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
      const n = Number(val);
      if (!Number.isFinite(n) || n < 100 || n > 900) return fallback;
      return Math.round(n / 100) * 100 || fallback;
    }

    function sanitizeRuntimeLineHeight(val, fallback) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < ${MIN_LINE_HEIGHT} || n > ${MAX_LINE_HEIGHT}) return fallback;
      return Math.round(n * 100) / 100;
    }

    function sanitizeRuntimeRtl(val, fallback) {
      if (val === undefined || val === null || val === '') return fallback;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        if (lower === 'auto' || lower === 'smart') return 'auto';
        if (lower === 'true' || lower === 'rtl' || lower === 'on' || lower === '1') return true;
        if (lower === 'false' || lower === 'off' || lower === 'ltr' || lower === '0') return false;
        return fallback;
      }
      return fallback;
    }

    function readRuntimeConfig() {
      try {
        const cfgPath = path.join(process.resourcesPath, 'font-config.json');
        if (fs.existsSync(cfgPath)) {
          const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            return {
              uiFont: sanitizeRuntimeFont(parsed.uiFont, EMBEDDED_CONFIG.uiFont),
              uiFontWeight: sanitizeRuntimeWeight(parsed.uiFontWeight, EMBEDDED_CONFIG.uiFontWeight),
              codeFont: sanitizeRuntimeFont(parsed.codeFont, EMBEDDED_CONFIG.codeFont),
              uiFontSize: sanitizeRuntimeSize(parsed.uiFontSize, EMBEDDED_CONFIG.uiFontSize),
              chatLineHeight: sanitizeRuntimeLineHeight(parsed.chatLineHeight, EMBEDDED_CONFIG.chatLineHeight),
              chatRtl: sanitizeRuntimeRtl(parsed.chatRtl, EMBEDDED_CONFIG.chatRtl),
              chatInputRtl: sanitizeRuntimeRtl(parsed.chatInputRtl, EMBEDDED_CONFIG.chatInputRtl),
            };
          }
        }
      } catch (e) {}
      return EMBEDDED_CONFIG;
    }

    function isIsolatedChatWebContents(contents) {
      const type = typeof contents.getType === 'function' ? String(contents.getType() || '') : '';
      const url = typeof contents.getURL === 'function' ? String(contents.getURL() || '') : '';
      const title = typeof contents.getTitle === 'function' ? String(contents.getTitle() || '') : '';
      return type === 'webview' && /(chat|cascade|agent|conversation)/i.test(title + ' ' + url);
    }

    function resolveFontFile(requestUrl) {
      try {
        const parsed = new URL(requestUrl);
        let relPath = decodeURIComponent(parsed.pathname || '').replace(/^\\/+/, '');
        if (!relPath && parsed.hostname && parsed.hostname !== 'local') {
          relPath = decodeURIComponent(parsed.hostname);
        }
        if (!relPath) return null;
        const root = path.resolve(getFontsDir());
        const fullPath = path.resolve(root, relPath);
        if (!fullPath.startsWith(root + path.sep)) return null;
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) return fullPath;
      } catch (e) {}
      return null;
    }

    if (protocol && protocol.registerSchemesAsPrivileged && !app.isReady()) {
      protocol.registerSchemesAsPrivileged([{
        scheme: 'font',
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          bypassCSP: true,
        },
      }]);
    }

    app.whenReady().then(() => {
      if (typeof protocol.handle === 'function' && net && typeof net.fetch === 'function') {
        protocol.handle('font', (request) => {
          const filePath = resolveFontFile(request.url);
          if (!filePath) return new Response('Font not found', { status: 404 });
          return net.fetch(pathToFileURL(filePath).toString());
        });
      } else if (typeof protocol.registerFileProtocol === 'function') {
        protocol.registerFileProtocol('font', (request, callback) => {
          const filePath = resolveFontFile(request.url);
          if (!filePath) return callback({ error: -6 });
          callback({ path: filePath });
        });
      }
    });

    app.on('web-contents-created', (event, contents) => {
      let insertedCssKey = null;

      async function applyFontsToContents() {
        const cfg = readRuntimeConfig();
        const forceChatSizeOnDocument = isIsolatedChatWebContents(contents);
        const runtimeFonts = getRuntimeFontEntries();
        const css = buildCssFromSpec(runtimeFonts, cfg, { forceChatSizeOnDocument });

        try {
          if (insertedCssKey && typeof contents.removeInsertedCSS === 'function') {
            await contents.removeInsertedCSS(insertedCssKey).catch(() => {});
          }
          if (typeof contents.insertCSS === 'function') {
            insertedCssKey = await contents.insertCSS(css);
          } else {
            const js = "(function(){" +
              "const id='__ag_font_patch__';" +
              "let el=document.getElementById(id);" +
              "if(!el){el=document.createElement('style');el.id=id;document.head.appendChild(el);}" +
              "el.textContent=" + JSON.stringify(css) + ";" +
            "})();";
            await contents.executeJavaScript(js).catch(() => {});
          }
        } catch (e) {}

        const domOpts = { autoConv: cfg.chatRtl === 'auto', autoInput: cfg.chatInputRtl === 'auto' };
        const domJs = '(' + setupConversationDomFn.toString() + ')(' + JSON.stringify(css) + ', ' + JSON.stringify(domOpts) + ');';
        contents.executeJavaScript(domJs).catch(() => {});
        setTimeout(() => {
          if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
          contents.executeJavaScript(domJs).catch(() => {});
        }, 1800);
      }

      contents.on('dom-ready', () => applyFontsToContents());
    });
  } catch (e) {}
})();
${INJECTION_MARKER}
`;
}

module.exports = {
  buildCssFromSpec,
  setupConversationDomFn,
  buildInjectionCode,
};
