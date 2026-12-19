#!/usr/bin/env node
/**
 * Antigravity Patcher GUI (Synchronized with font-patcher.js via font-core.js)
 * Usage: node font-gui.js [--port=4545] [--asar=<path>] [--no-open]
 */

const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  PROJECT_FONTS_DIR,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  scanLocalFonts,
  getFontFamiliesFromEntries,
  getFontWeightsByFamilyFromEntries,
  checkAntigravityRunning,
  findAsarPath,
  getPaths,
  loadConfig,
  saveConfig,
  buildFontFaceCSS,
  syncFontsToResources,
  getPatchStatus,
  installAsarPackage,
  applyPatch,
  restorePatch,
  checkToolUpdate,
} = require('./font-core');
const {
  findManagerBinary,
  resolveManagerPath,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
} = require('./region-patcher');

const DEFAULT_PORT = 4545;
const MAX_BODY_BYTES = 64 * 1024;

function parseGuiArgs(argv) {
  const result = {
    port: Number(process.env.PORT) || DEFAULT_PORT,
    asar: null,
    openBrowser: true,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-open') result.openBrowser = false;
    else if (arg.startsWith('--port=')) result.port = Number(arg.slice('--port='.length)) || DEFAULT_PORT;
    else if (arg === '--port' && i + 1 < argv.length) result.port = Number(argv[++i]) || DEFAULT_PORT;
    else if (arg.startsWith('--asar=')) result.asar = arg.slice('--asar='.length);
    else if (arg === '--asar' && i + 1 < argv.length) result.asar = argv[++i];
  }
  return result;
}

function buildHtmlPage(fontsDir = PROJECT_FONTS_DIR) {
  const entries = scanLocalFonts(fontsDir);
  const guiFontFaces = buildFontFaceCSS(entries, '/fonts/').replace(/<\/style/gi, '<\\/style');

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Antigravity Patcher v${APP_VERSION}</title>
  <style id="guiFontFaces">
${guiFontFaces}
  </style>
  <style>
    :root {
      --bg: #0e1015;
      --card: #161922;
      --surface: #1e222d;
      --surface-hover: #252a38;
      --border: #2c3242;
      --text: #eef2f7;
      --muted: #94a0b8;
      --accent: #38bdf8;
      --accent-strong: #0284c7;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --ok-bg: rgba(34, 197, 94, 0.16);
      --ok-fg: #4ade80;
      --warn-bg: rgba(245, 158, 11, 0.16);
      --warn-fg: #fbbf24;
      --err-bg: rgba(239, 68, 68, 0.16);
      --err-fg: #f87171;
    }

    * { box-sizing: border-box; }

    body {
      font-family: 'Vazirmatn', 'Segoe UI', Tahoma, sans-serif;
      background: radial-gradient(circle at top, #171c28 0%, var(--bg) 62%);
      color: var(--text);
      margin: 0;
      min-height: 100vh;
      display: flex;
      justify-content: center;
      align-items: center;
      padding: 14px 16px;
    }

    .card {
      width: min(1024px, 100%);
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px 22px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }

    .top-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      padding-bottom: 13px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }

    .page-tabs {
      display: flex;
      gap: 6px;
      width: fit-content;
      max-width: 100%;
      padding: 4px;
      margin: 0 0 14px;
      border: 1px solid var(--border);
      border-radius: 11px;
      background: var(--surface);
    }

    .page-tab {
      width: auto;
      margin: 0;
      padding: 8px 14px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 12px;
      white-space: nowrap;
    }

    .page-tab.active {
      background: var(--accent-soft);
      border-color: rgba(56, 189, 248, 0.28);
      color: var(--accent);
    }

    .page-view.hidden { display: none; }

    .region-layout { display: grid; gap: 13px; }
    .region-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .region-card-head, .region-actions, .region-state-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .region-card-head { margin-bottom: 12px; }
    .region-title { font-size: 14px; font-weight: 700; }
    .region-subtitle { margin-top: 3px; font-size: 11px; color: var(--muted); line-height: 1.7; }
    .region-actions button { width: auto; margin: 0; padding: 9px 15px; }
    .region-state-row { justify-content: flex-start; margin-top: 12px; }
    .region-warning {
      padding: 11px 13px;
      border: 1px solid rgba(245, 158, 11, 0.28);
      border-radius: 9px;
      background: var(--warn-bg);
      color: var(--warn-fg);
      font-size: 11px;
      line-height: 1.8;
    }
    .region-actions { justify-content: flex-start; }
    .region-actions .btn-region-primary { background: var(--accent-strong); color: #fff; }
    .region-actions .btn-region-restore { border: 1px solid rgba(239, 68, 68, 0.35); color: var(--err-fg); background: rgba(239,68,68,.08); }
    .region-actions button:disabled { opacity: .48; cursor: not-allowed; }

    .title-wrap h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      color: var(--text);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .title-wrap p {
      margin: 2px 0 0;
      font-size: 11.5px;
      color: var(--muted);
    }

    .top-status {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }

    .ver-pill {
      font-size: 11px;
      font-weight: 600;
      color: var(--accent);
      background: var(--accent-soft);
      border: 1px solid rgba(56, 189, 248, 0.25);
      padding: 3px 9px;
      border-radius: 999px;
      white-space: nowrap;
      direction: ltr;
    }

    .status-panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 12px;
      margin-bottom: 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .status-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }

    .status-hint {
      font-size: 11px;
      color: #cbd5e1;
      opacity: 0.88;
      padding-top: 5px;
      border-top: 1px solid rgba(255, 255, 255, 0.05);
      line-height: 1.5;
    }

    .pkg-missing-bar {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--warn-fg);
      background: var(--warn-bg);
      border: 1px solid rgba(245, 158, 11, 0.3);
      border-radius: 8px;
      padding: 6px 10px;
    }

    .pkg-missing-bar.visible { display: flex; }

    .pkg-missing-bar code {
      font-family: Consolas, monospace;
      direction: ltr;
      display: inline-block;
      background: rgba(0, 0, 0, 0.25);
      padding: 1px 5px;
      border-radius: 4px;
    }

    .main-grid {
      display: grid;
      grid-template-columns: 1.18fr 0.82fr;
      gap: 18px;
      align-items: stretch;
    }

    .col-controls,
    .col-preview {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .col-preview {
      justify-content: space-between;
      gap: 10px;
    }

    .badges {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }

    .badge::before {
      content: '';
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
    }

    .badge-ok { background: var(--ok-bg); color: var(--ok-fg); }
    .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
    .badge-err { background: var(--err-bg); color: var(--err-fg); }
    .badge-neutral { background: rgba(148, 160, 184, 0.14); color: var(--muted); }
    .badge-info { background: var(--accent-soft); color: var(--accent); }

    .link-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 4px 10px;
      border-radius: 7px;
      width: auto;
      margin: 0;
      white-space: nowrap;
      flex-shrink: 0;
      transition: border-color 0.15s, background 0.15s, color 0.15s;
    }

    .status-panel .link-btn,
    .preview-chat .link-btn {
      background: rgba(16, 18, 24, 0.72);
    }

    .link-btn:hover {
      color: var(--accent);
      background: var(--accent-soft);
      border-color: rgba(56, 189, 248, 0.45);
    }

    .asar-path {
      color: var(--muted);
      font-size: 11px;
      direction: ltr;
      text-align: left;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
      min-width: 180px;
      opacity: 0.9;
    }

    .asar-override {
      display: none;
      gap: 7px;
    }

    .asar-override.visible { display: flex; }

    .asar-override input {
      flex: 1;
      padding: 7px 10px;
      background: var(--bg);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      font-size: 12px;
      direction: ltr;
      font-family: inherit;
    }

    .asar-override input:focus { outline: none; border-color: var(--accent); }

    .asar-override button {
      width: auto;
      margin: 0;
      padding: 7px 13px;
      font-size: 12px;
    }

    .section-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: nowrap;
      margin: 0 0 7px;
    }

    .section-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .section-meta {
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
    }

    .font-search {
      display: none;
      width: 100%;
      padding: 8px 11px;
      margin-bottom: 8px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      font-family: inherit;
      font-size: 13px;
    }

    .font-search.visible { display: block; }
    .font-search:focus { outline: none; border-color: var(--accent); }

    .font-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      max-height: 245px;
      overflow-y: auto;
      padding: 2px;
    }

    .font-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 9px 11px;
      cursor: pointer;
      transition: border-color 0.15s, background 0.15s, transform 0.1s;
      text-align: right;
      display: flex;
      flex-direction: column;
      gap: 3px;
      width: 100%;
      margin: 0;
      color: var(--text);
    }

    .font-card:hover {
      background: var(--surface-hover);
      border-color: #414a61;
    }

    .font-card.selected {
      background: var(--accent-soft);
      border-color: var(--accent);
      box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.25);
    }

    .font-card-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      width: 100%;
    }

    .font-card-name {
      font-size: 12.5px;
      font-weight: 700;
      color: var(--text);
      direction: ltr;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .font-tag {
      font-size: 10px;
      color: var(--accent);
      background: rgba(56, 189, 248, 0.14);
      padding: 1px 6px;
      border-radius: 999px;
      font-weight: 600;
      flex-shrink: 0;
    }

    .font-card-sample {
      font-size: 12.5px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .size-control {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 11px 13px;
    }

    .size-row {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .size-slider {
      flex: 1;
      accent-color: var(--accent);
      cursor: pointer;
      height: 5px;
    }

    .stepper {
      display: inline-flex;
      align-items: center;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }

    .stepper button {
      width: 30px;
      height: 30px;
      margin: 0;
      padding: 0;
      background: transparent;
      color: var(--text);
      border-radius: 0;
      font-size: 15px;
      font-weight: 700;
    }

    .stepper button:hover:not(:disabled) { background: var(--surface-hover); }

    .stepper input {
      width: 44px;
      border: none;
      background: transparent;
      color: var(--accent);
      text-align: center;
      font-size: 13.5px;
      font-weight: 700;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-variant-numeric: lining-nums;
      direction: ltr;
      padding: 0;
    }

    .latin-num {
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-variant-numeric: lining-nums;
      direction: ltr;
    }

    .rtl-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 12px;
    }

    .toggle-card {
      margin-top: 0;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .toggle-card:hover { border-color: #414a61; }

    .toggle-info {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    .toggle-sub {
      font-size: 11px;
      color: var(--muted);
      line-height: 1.45;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dir-seg {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 3px;
    }

    .dir-btn {
      width: 100%;
      margin: 0;
      padding: 4px 6px;
      font-size: 11px;
      font-weight: 600;
      border-radius: 6px;
      background: transparent;
      color: var(--muted);
    }

    .dir-btn:hover { color: var(--text); background: var(--surface-hover); }
    .dir-btn.active { color: var(--accent); background: var(--accent-soft); }

    .line-height-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
    }

    .stepper input:focus { outline: none; }
    input[type=number]::-webkit-inner-spin-button,
    input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    input[type=number] { -moz-appearance: textfield; }

    .presets {
      display: flex;
      gap: 6px;
      margin-top: 9px;
      flex-wrap: wrap;
      align-items: center;
    }

    .preset-label {
      font-size: 11px;
      color: var(--muted);
      margin-left: 2px;
      white-space: nowrap;
    }

    .preset-chip {
      width: auto;
      margin: 0;
      padding: 3px 9px;
      font-size: 11px;
      font-weight: 600;
      background: var(--bg);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 999px;
      direction: ltr;
    }

    .preset-chip:hover { color: var(--text); border-color: #4a536b; background: var(--surface-hover); }
    .preset-chip.active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }

    .preview-chat {
      margin-top: 0;
      flex: 1;
      background: #11131a;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    .preview-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: nowrap;
      font-size: 11.5px;
      color: var(--muted);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      padding-bottom: 6px;
    }

    .preview-title {
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .preview-head-right {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    #previewMeta {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .weight-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: nowrap;
      padding-bottom: 6px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    }

    .weight-label {
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .weight-options {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      align-items: center;
      justify-content: flex-end;
    }

    .weight-chip {
      width: auto;
      margin: 0;
      padding: 3px 7px;
      font-size: 11px;
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
      transition: border-color 0.15s, background 0.15s, color 0.15s;
    }

    .weight-chip:hover { color: var(--text); border-color: #4a536b; background: var(--surface-hover); }
    .weight-chip.active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }

    .weight-num {
      font-size: 10px;
      opacity: 0.8;
    }

    .preview-user {
      align-self: flex-start;
      background: #232a3b;
      color: #e6ecf5;
      padding: 7px 11px;
      border-radius: 10px;
      max-width: 90%;
      line-height: 1.65;
    }

    .preview-model {
      color: #dfe6f2;
      line-height: 1.75;
    }

    .preview-model code {
      font-family: 'JetBrains Mono', Consolas, monospace !important;
      font-size: 12px !important;
      background: rgba(255, 255, 255, 0.08);
      padding: 1px 5px;
      border-radius: 4px;
      color: #7dd3fc;
      direction: ltr;
      display: inline-block;
    }

    .preview-input {
      margin-top: auto;
      background: #171b26;
      border: 1px dashed var(--border);
      border-radius: 9px;
      padding: 7px 11px;
      color: #cbd5e1;
      line-height: 1.5;
    }

    .dirty-bar {
      display: none;
      margin-top: 0;
      font-size: 11.5px;
      color: var(--warn-fg);
      background: var(--warn-bg);
      border: 1px solid rgba(245, 158, 11, 0.3);
      padding: 6px 10px;
      border-radius: 8px;
      text-align: center;
    }

    .dirty-bar.visible { display: block; }

    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 0;
    }

    .actions button {
      white-space: nowrap;
    }

    button {
      width: 100%;
      padding: 11px 12px;
      border: none;
      border-radius: 10px;
      cursor: pointer;
      font-size: 13.5px;
      font-weight: 700;
      transition: background 0.15s, border-color 0.15s, opacity 0.15s;
      font-family: 'Vazirmatn', sans-serif;
      display: inline-flex;
      justify-content: center;
      align-items: center;
      gap: 6px;
    }

    button:disabled { opacity: 0.45; cursor: not-allowed; }

    .btn-primary {
      background: linear-gradient(135deg, #0ea5e9 0%, #0284c7 100%);
      color: #fff;
    }

    .btn-primary:hover:not(:disabled) { filter: brightness(1.08); }

    .btn-secondary {
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border);
    }

    .btn-secondary:hover:not(:disabled) { background: var(--surface-hover); }

    .btn-restore {
      grid-column: span 2;
      background: transparent;
      color: var(--err-fg);
      border: 1px solid rgba(239, 68, 68, 0.28);
      font-size: 12.5px;
      font-weight: 600;
      padding: 9px 12px;
    }

    .btn-restore:hover:not(:disabled) {
      background: var(--err-bg);
      border-color: rgba(239, 68, 68, 0.5);
    }

    .confirm-bar {
      display: none;
      margin-top: 0;
      background: #1b1f2c;
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 12px;
      line-height: 1.55;
    }

    .confirm-bar.visible { display: block; }

    .confirm-actions {
      display: flex;
      gap: 8px;
      margin-top: 8px;
    }

    .confirm-actions button { padding: 7px 12px; font-size: 12px; }

    .toast {
      position: fixed;
      bottom: 18px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2000;
      min-width: 280px;
      max-width: min(560px, calc(100vw - 28px));
      font-size: 12.5px;
      padding: 10px 14px;
      border-radius: 10px;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
      display: none;
      line-height: 1.6;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }

    .toast.visible { display: flex; }
    .toast.success { background: #143324; color: var(--ok-fg); border: 1px solid rgba(34, 197, 94, 0.45); }
    .toast.error { background: #36191d; color: var(--err-fg); border: 1px solid rgba(239, 68, 68, 0.45); }
    .toast.info { background: #122a3a; color: var(--accent); border: 1px solid rgba(56, 189, 248, 0.45); }

    .toast-close {
      width: auto;
      padding: 2px 7px;
      margin: 0;
      background: transparent;
      color: inherit;
      font-size: 14px;
      opacity: 0.75;
    }

    .toast-close:hover { opacity: 1; }

    @media (max-width: 860px) {
      .main-grid { grid-template-columns: 1fr; }
      .font-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    @media (max-width: 520px) {
      .font-grid { grid-template-columns: 1fr; }
      .rtl-grid { grid-template-columns: 1fr; }
      .actions { grid-template-columns: 1fr; }
      .btn-restore { grid-column: span 1; }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="top-bar">
      <div class="title-wrap">
        <h1>مدیریت Antigravity</h1>
      <p>تنظیم فونت و ظاهر، همراه با ابزار رفع خطای Region برای Antigravity</p>
      </div>
      <div class="top-status">
        <span id="asarBadge" class="badge badge-warn">در حال بررسی...</span>
        <span id="patchBadge" class="badge badge-warn">...</span>
        <span id="updateBadge" class="badge badge-neutral">آپدیت: بررسی‌نشده</span>
        <button type="button" id="btnCheckUpdate" class="link-btn" onclick="checkAppUpdate()">بررسی آپدیت</button>
        <span class="ver-pill latin-num" lang="en">v${APP_VERSION}</span>
      </div>
    </div>

    <nav class="page-tabs" aria-label="بخش‌های برنامه">
      <button type="button" class="page-tab active" id="fontTab" onclick="switchPage('fonts')">فونت و ظاهر</button>
      <button type="button" class="page-tab" id="regionTab" onclick="switchPage('region')">رفع خطای Region</button>
    </nav>

    <section id="fontsPage" class="page-view">
    <div class="status-panel">
      <div class="status-top">
        <div id="asarPathText" class="asar-path"></div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <button type="button" class="link-btn" onclick="refreshStatus()">بررسی</button>
          <button type="button" class="link-btn" onclick="togglePathEditor()">تغییر مسیر</button>
        </div>
      </div>
      <div class="status-hint">⚠️ توجه: پس از هر بار آپدیت برنامه اصلی Antigravity، باید دوباره پچ را اجرا کنید.</div>
      <div id="pkgMissingBar" class="pkg-missing-bar">
        <span>📦 پکیج <code>@electron/asar</code> روی پوشه نصب نیست (نیازمند Node.js است). با اجازه شما همین الان نصب می‌شود.</span>
        <button type="button" class="link-btn" onclick="askConfirm('install')">نصب پکیج</button>
      </div>
      <div id="asarOverrideBox" class="asar-override">
        <input type="text" id="customAsarInput" placeholder="مسیر app.asar یا پوشه نصب Antigravity...">
        <button type="button" class="btn-secondary" onclick="setCustomAsar()">ثبت</button>
      </div>
    </div>

    <div class="main-grid">
      <div class="col-controls">
        <div class="section-head">
          <span class="section-title">انتخاب فونت</span>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span id="fontCount" class="section-meta"></span>
            <button type="button" class="link-btn" onclick="refreshStatus(true)">به‌روزرسانی</button>
            <button type="button" class="link-btn" onclick="openFontsFolder()">پوشه فونت</button>
          </div>
        </div>
        <input type="text" id="fontSearch" class="font-search" placeholder="جستجوی نام فونت...">
        <div id="fontGrid" class="font-grid"></div>

        <div class="section-head" style="margin-top: 12px;">
          <span class="section-title">اندازه فونت گفتگو</span>
          <span id="sizeLabel" class="section-meta latin-num" lang="en">15px</span>
        </div>
        <div class="size-control">
          <div class="size-row">
            <input type="range" id="sizeSlider" class="size-slider" min="${MIN_FONT_SIZE}" max="${MAX_FONT_SIZE}" step="1" value="15">
            <div class="stepper">
              <button type="button" id="btnMinus" onclick="stepSize(-1)" aria-label="کاهش اندازه">-</button>
              <input type="number" id="fontSize" lang="en" dir="ltr" inputmode="numeric" min="${MIN_FONT_SIZE}" max="${MAX_FONT_SIZE}" value="15">
              <button type="button" id="btnPlus" onclick="stepSize(1)" aria-label="افزایش اندازه">+</button>
            </div>
          </div>
          <div class="presets">
            <span class="preset-label">اندازه سریع:</span>
            <button type="button" class="preset-chip latin-num" lang="en" data-size="13" onclick="setFontSize(13)">13px</button>
            <button type="button" class="preset-chip latin-num" lang="en" data-size="14" onclick="setFontSize(14)">14px</button>
            <button type="button" class="preset-chip latin-num" lang="en" data-size="15" onclick="setFontSize(15)">15px</button>
            <button type="button" class="preset-chip latin-num" lang="en" data-size="16" onclick="setFontSize(16)">16px</button>
            <button type="button" class="preset-chip latin-num" lang="en" data-size="18" onclick="setFontSize(18)">18px</button>
          </div>
          <div class="line-height-row">
            <span class="preset-label">فاصله خط:</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
              <button type="button" class="preset-chip lh-chip" data-lh="1.4" onclick="setLineHeight(1.4)">فشرده <span class="latin-num" lang="en">1.4</span></button>
              <button type="button" class="preset-chip lh-chip" data-lh="1.65" onclick="setLineHeight(1.65)">متعادل <span class="latin-num" lang="en">1.65</span></button>
              <button type="button" class="preset-chip lh-chip" data-lh="1.8" onclick="setLineHeight(1.8)">خوانا <span class="latin-num" lang="en">1.8</span></button>
              <button type="button" class="preset-chip lh-chip" data-lh="2" onclick="setLineHeight(2)">باز <span class="latin-num" lang="en">2.0</span></button>
            </div>
          </div>
        </div>

        <div class="rtl-grid">
          <div class="toggle-card" id="chatRtlGroup">
            <div class="toggle-info">
              <span class="section-title">جهت گفتگو</span>
              <span class="toggle-sub">متن مکالمه و پاسخ‌ها</span>
            </div>
            <div class="dir-seg">
              <button type="button" class="dir-btn" data-conv-dir="false" onclick="setChatRtlMode(false)">پیش‌فرض</button>
              <button type="button" class="dir-btn" data-conv-dir="auto" onclick="setChatRtlMode('auto')">خودکار</button>
              <button type="button" class="dir-btn latin-num" lang="en" data-conv-dir="true" onclick="setChatRtlMode(true)">RTL</button>
            </div>
          </div>

          <div class="toggle-card" id="chatInputRtlGroup">
            <div class="toggle-info">
              <span class="section-title">جهت کادر چت</span>
              <span class="toggle-sub">کادر تایپ پیام کاربر</span>
            </div>
            <div class="dir-seg">
              <button type="button" class="dir-btn" data-input-dir="false" onclick="setInputRtlMode(false)">پیش‌فرض</button>
              <button type="button" class="dir-btn" data-input-dir="auto" onclick="setInputRtlMode('auto')">خودکار</button>
              <button type="button" class="dir-btn latin-num" lang="en" data-input-dir="true" onclick="setInputRtlMode(true)">RTL</button>
            </div>
          </div>
        </div>
      </div>

      <div class="col-preview">
        <div class="preview-chat">
          <div class="preview-head">
            <span class="preview-title">پیش‌نمایش گفتگو</span>
            <div class="preview-head-right">
              <span id="previewMeta" class="latin-num" lang="en">Vazirmatn · 400 · 15px · 1.65</span>
              <button type="button" class="link-btn" onclick="resetToDefaults()">پیش‌فرض</button>
            </div>
          </div>
          <div class="weight-bar">
            <span class="weight-label">وزن:</span>
            <div id="weightOptions" class="weight-options"></div>
          </div>
          <div id="previewUser" class="preview-user">سلام! لطفاً وضعیت فایل پیکربندی رو بررسی کن.</div>
          <div id="previewModel" class="preview-model">
            پاسخ مدل: فونت انتخاب‌شده روی متن فارسی و اعداد 1234567890 اعمال می‌شود و کدهایی مثل <code>font-config.json</code> با فونت کد خوانا می‌مانند.
          </div>
          <div id="previewInput" class="preview-input">کادر چت: تایپ پیام جدید برای دستیار...</div>
        </div>

        <div id="dirtyBar" class="dirty-bar">تغییرات ذخیره نشده‌اند.</div>

        <div id="confirmBar" class="confirm-bar">
          <div id="confirmText"></div>
          <div class="confirm-actions">
            <button type="button" id="confirmYes" class="btn-primary" onclick="runConfirmedAction()">تأیید و ادامه</button>
            <button type="button" class="btn-secondary" onclick="cancelConfirm()">انصراف</button>
          </div>
        </div>

        <div class="actions">
          <button type="button" id="btnPrimary" class="btn-primary" onclick="handlePrimaryAction()">اعمال و ذخیره</button>
          <button type="button" id="btnSecondary" class="btn-secondary" onclick="handleSecondaryAction()">به‌روزرسانی پچ</button>
          <button type="button" id="btnRestore" class="btn-restore" onclick="askConfirm('restore')" disabled>بازگردانی نسخه اصلی (Restore)</button>
        </div>
      </div>
    </div>
    </section>

    <section id="regionPage" class="page-view hidden">
      <div class="region-layout">
        <div class="region-card">
          <div class="region-card-head">
            <div>
              <div class="region-title">رفع خطای Region در Antigravity</div>
              <div class="region-subtitle">وضعیت برنامه را بررسی کنید و در صورت نیاز تغییر را اعمال یا بازگردانی کنید.</div>
            </div>
            <span id="regionBadge" class="badge badge-warn">در حال بررسی</span>
          </div>
          <div class="region-actions">
            <button type="button" class="link-btn" onclick="refreshRegionStatus(true, true)">شناسایی خودکار</button>
            <button type="button" class="link-btn" onclick="toggleRegionPathEditor()">تغییر مسیر</button>
          </div>
          <div id="regionPathOverrideBox" class="asar-override" style="margin-top:10px;">
            <input type="text" id="customRegionInput" placeholder="مسیر پوشه Antigravity یا فایل language_server.exe...">
            <button type="button" class="btn-secondary" onclick="setCustomRegionPath()">ثبت</button>
          </div>
          <div class="region-state-row">
            <span id="regionStateText" class="section-meta">در حال بررسی Antigravity…</span>
          </div>
        </div>

        <div class="region-warning">
          پیش از اعمال یا بازگردانی تغییر، Antigravity را ببندید. این ابزار فقط تنظیمات محلی را تغییر می‌دهد و دسترسی حساب شما را تغییر نمی‌دهد.
        </div>

        <div id="regionConfirmBar" class="confirm-bar">
          <div id="regionConfirmText"></div>
          <div class="confirm-actions">
            <button type="button" id="regionConfirmYes" class="btn-primary" onclick="runRegionConfirm()">تأیید و ادامه</button>
            <button type="button" class="btn-secondary" onclick="cancelRegionConfirm()">انصراف</button>
          </div>
        </div>

        <div class="region-actions">
          <button type="button" id="regionApplyButton" class="btn-primary btn-region-primary" onclick="confirmRegionAction('patch')" disabled>اعمال پچ Region</button>
          <button type="button" id="regionRestoreButton" class="btn-region-restore" onclick="confirmRegionAction('restore')" disabled>بازگردانی نسخهٔ اصلی</button>
        </div>
      </div>
    </section>
  </div>

  <div id="toast" class="toast">
    <span id="toastText"></span>
    <button type="button" class="toast-close" onclick="hideToast()" aria-label="بستن">×</button>
  </div>

  <script>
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
    let isOperating = false;
    let toastTimer = null;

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

    function clampSize(val) {
      const n = Math.round(Number(val));
      if (!Number.isFinite(n)) return 15;
      return Math.min(${MAX_FONT_SIZE}, Math.max(${MIN_FONT_SIZE}, n));
    }

    function normalizeRtlClient(val) {
      if (val === 'auto' || val === true || val === 'true') return val === 'auto' ? 'auto' : true;
      return false;
    }

    function normalizeLineHeightClient(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < ${MIN_LINE_HEIGHT} || n > ${MAX_LINE_HEIGHT}) return 1.65;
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

    function getWeightsForFont(font) {
      const list = fontWeightsMap && Array.isArray(fontWeightsMap[font]) && fontWeightsMap[font].length > 0
        ? fontWeightsMap[font]
        : [400, 500, 600, 700];
      return list;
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

    function escapeCssFontName(name) {
      return String(name || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]/g, ' ');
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

    function clearMessagesOnEdit() {
      cancelConfirm();
      if (!isOperating) hideToast();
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
      }
    }

    function applyLoadedData(status) {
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

    function switchPage(name) {
      const fonts = name === 'fonts';
      document.getElementById('fontsPage').classList.toggle('hidden', !fonts);
      document.getElementById('regionPage').classList.toggle('hidden', fonts);
      document.getElementById('fontTab').classList.toggle('active', fonts);
      document.getElementById('regionTab').classList.toggle('active', !fonts);
      if (!fonts) refreshRegionStatus();
      else cancelRegionConfirm();
    }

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

      applyButton.disabled = !status.found || status.state !== 'unpatched' || isBusyProcess;
      restoreButton.disabled = !status.found || status.state !== 'patched' || !status.backupExists || isBusyProcess;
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

    let pendingRegionAction = null;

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

    refreshStatus().catch(() => {
      showToast('❌ خطا در دریافت وضعیت اولیه از سرور.', 'error');
    });
    refreshRegionStatus();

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

    function syncStatusAndFonts(status) {
      if (!status) return;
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
  </script>
</body>
</html>`;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let body = '';

    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('حجم درخواست بیش از حد مجاز است.');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      body += chunk;
    });

    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        const err = new Error('فرمت JSON نامعتبر است.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', reject);
  });
}

function openBrowserUrl(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

function isValidLocalPostRequest(req) {
  const hostHeader = String(req.headers.host || '').trim().toLowerCase();
  if (hostHeader && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(hostHeader)) {
    return false;
  }

  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false;
  }

  const originHeader = String(req.headers.origin || '').trim();
  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      if (originUrl.protocol !== 'http:') return false;
      if (originUrl.hostname !== '127.0.0.1' && originUrl.hostname !== 'localhost') return false;
      if (hostHeader && originUrl.host.toLowerCase() !== hostHeader) return false;
    } catch (_) {
      return false;
    }
  }

  return true;
}

/**
 * Resolve the Antigravity resources directory from a language_server.exe path.
 * Supports <install>/resources/bin/language_server.exe, <install>/bin/language_server.exe,
 * <install>/resources/language_server.exe, and <install>/language_server.exe layouts.
 */
function resolveResourcesDir(managerPath) {
  if (!managerPath) return null;
  const dir = path.dirname(path.resolve(managerPath));
  const base = path.basename(dir).toLowerCase();
  const parent = path.dirname(dir);
  if (base === 'resources') return dir;
  if (base === 'bin') {
    if (path.basename(parent).toLowerCase() === 'resources') return parent;
    const nested = path.join(parent, 'resources');
    return fs.existsSync(path.join(nested, 'app.asar')) ? nested : parent;
  }
  const nested = path.join(dir, 'resources');
  if (fs.existsSync(path.join(nested, 'app.asar'))) return nested;
  return dir;
}

function createAppServer({
  initialAsarPath = null,
  initialManagerPath = null,
  fontsDir = PROJECT_FONTS_DIR,
  checkUpdateFn = checkToolUpdate,
  installAsarFn = installAsarPackage,
  checkAntigravityRunningFn = checkAntigravityRunning,
  openFolderFn = null,
} = {}) {
  let currentAsarPath = findAsarPath(initialAsarPath);
  let currentManagerPath = initialManagerPath
    ? resolveManagerPath(initialManagerPath)
    : (resolveManagerPath(currentAsarPath) || findManagerBinary());
  let isBusy = false;

  function ensureManagerPath(forceRefresh = false) {
    if (forceRefresh) {
      const detected = findManagerBinary();
      if (detected || !resolveManagerPath(currentManagerPath)) {
        currentManagerPath = detected;
      }
      return currentManagerPath;
    }
    if (!currentManagerPath || !resolveManagerPath(currentManagerPath)) {
      currentManagerPath = findManagerBinary();
    }
    return currentManagerPath;
  }

  function getRegionSnapshot(precomputedStatus = null) {
    const snapshot = precomputedStatus || getRegionStatus(currentManagerPath);
    const resourcesDir = snapshot.managerPath ? resolveResourcesDir(snapshot.managerPath) : null;
    const managerAsar = resourcesDir ? path.join(resourcesDir, 'app.asar') : null;
    const runningState = managerAsar && fs.existsSync(managerAsar)
      ? checkAntigravityRunningFn(managerAsar)
      : { running: false, pids: [] };
    const managerState = snapshot.managerPath
      ? checkManagerRunning(snapshot.managerPath)
      : { running: false, pids: [] };
    return {
      ...snapshot,
      antigravityRunning: runningState.running,
      antigravityPids: runningState.pids || [],
      managerRunning: managerState.running,
      managerPids: managerState.pids || [],
    };
  }

  function handleRegionMutation(res, actionFn) {
    if (isBusy) {
      sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست؛ کمی صبر کنید.' });
      return;
    }
    isBusy = true;
    try {
      const targetPath = ensureManagerPath(false);
      if (!targetPath) {
        sendJson(res, 404, { success: false, error: 'Antigravity پیدا نشد.' });
        return;
      }
      const status = getRegionSnapshot();
      if (status.antigravityRunning || status.managerRunning) {
        sendJson(res, 409, {
          success: false,
          error: status.antigravityRunning
            ? 'Antigravity باز است. ابتدا آن را ببندید.'
            : 'پروسس language_server.exe هنوز در حال اجراست. ابتدا آن را ببندید.',
          status,
        });
        return;
      }
      const result = actionFn(targetPath);
      sendJson(res, 200, { ...result, status: getRegionSnapshot(result.status) });
    } catch (e) {
      sendJson(res, 500, { success: false, error: e.message, status: getRegionSnapshot() });
    } finally {
      isBusy = false;
    }
  }

  function buildFontCatalog() {
    const entries = scanLocalFonts(fontsDir);
    return {
      entries,
      fonts: getFontFamiliesFromEntries(entries),
      fontWeights: getFontWeightsByFamilyFromEntries(entries),
      fontFaces: buildFontFaceCSS(entries, '/fonts/'),
    };
  }

  function getPatchStatusPayload() {
    const catalog = buildFontCatalog();
    const status = getPatchStatus(currentAsarPath, fontsDir, catalog.entries, { checkRunningFn: checkAntigravityRunningFn });
    return {
      ...status,
      fontFaces: catalog.fontFaces,
    };
  }

  function rejectIfAntigravityRunning(res) {
    const runningState = checkAntigravityRunningFn(currentAsarPath);
    if (!runningState.running) return false;
    sendJson(res, 409, {
      success: false,
      error: 'برنامه Antigravity هنوز باز است. لطفاً ابتدا آن را کاملاً ببندید و دوباره تلاش کنید.',
      status: getPatchStatusPayload(),
    });
    return true;
  }

  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    let parsedUrl;
    let pathname;
    try {
      parsedUrl = new URL(req.url, 'http://127.0.0.1');
      pathname = parsedUrl.pathname;
    } catch (e) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    if (req.method === 'POST' && !isValidLocalPostRequest(req)) {
      sendJson(res, 403, { success: false, error: 'درخواست غیرمجاز (Cross-Origin) مسدود شد.' });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/fonts/')) {
      let requested;
      try {
        requested = decodeURIComponent(pathname.slice('/fonts/'.length));
      } catch (e) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      const fontsRoot = path.resolve(fontsDir);
      const fontFilePath = path.resolve(fontsRoot, requested);

      if (!fontFilePath.startsWith(fontsRoot + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (fs.existsSync(fontFilePath) && fs.statSync(fontFilePath).isFile()) {
        const ext = path.extname(fontFilePath).toLowerCase();
        const mimeType = ext === '.ttf' ? 'font/ttf' : ext === '.otf' ? 'font/otf' : 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': mimeType,
          'Cache-Control': 'public, max-age=31536000',
        });
        fs.createReadStream(fontFilePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Font not found');
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildHtmlPage(fontsDir));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, getPatchStatusPayload());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      sendJson(res, 200, loadConfig(currentAsarPath));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/fonts') {
      const catalog = buildFontCatalog();
      sendJson(res, 200, {
        fonts: catalog.fonts,
        fontWeights: catalog.fontWeights,
        fontFaces: catalog.fontFaces,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/version') {
      sendJson(res, 200, { appVersion: APP_VERSION, schemaVersion: PATCH_SCHEMA_VERSION });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/region/status') {
      try {
        const forceRefresh = parsedUrl.searchParams.get('refresh') === '1';
        ensureManagerPath(forceRefresh);
        sendJson(res, 200, getRegionSnapshot());
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/path') {
      try {
        const body = await readJsonBody(req);
        const found = resolveManagerPath(body.managerPath);
        if (!found) {
          sendJson(res, 404, { success: false, error: 'فایل language_server.exe در مسیر واردشده پیدا نشد.' });
          return;
        }
        currentManagerPath = found;
        const linkedResources = resolveResourcesDir(found);
        const linkedAsar = linkedResources ? findAsarPath(linkedResources) : null;
        let asarSynced = false;
        if (linkedAsar) {
          currentAsarPath = linkedAsar;
          asarSynced = true;
        }
        sendJson(res, 200, {
          success: true,
          status: getRegionSnapshot(),
          asarSynced,
          patchStatus: currentAsarPath ? getPatchStatusPayload() : null,
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/patch') {
      handleRegionMutation(res, applyRegionPatch);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/region/restore') {
      handleRegionMutation(res, restoreRegionPatch);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/check-update') {
      const info = await checkUpdateFn();
      sendJson(res, 200, info);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/install-asar') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        await installAsarFn();
        sendJson(res, 200, { success: true, status: getPatchStatusPayload() });
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/asar') {
      try {
        const body = await readJsonBody(req);
        const found = findAsarPath(body.asarPath);
        if (!found) {
          sendJson(res, 404, { success: false, error: 'فایل app.asar در مسیر واردشده پیدا نشد.' });
          return;
        }
        currentAsarPath = found;
        const linkedManager = resolveManagerPath(found);
        if (linkedManager) currentManagerPath = linkedManager;
        sendJson(res, 200, { success: true, status: getPatchStatusPayload() });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/save') {
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        const body = await readJsonBody(req);
        const saved = saveConfig(currentAsarPath, body);
        const status = getPatchStatusPayload();
        let fontsSynced = null;
        if (status.patched) {
          if (status.antigravityRunning) {
            fontsSynced = false;
          } else {
            syncFontsToResources(getPaths(currentAsarPath).targetFontsDir, fontsDir);
            fontsSynced = true;
          }
        }
        sendJson(res, 200, { success: true, config: saved, fontsSynced, status });
      } catch (e) {
        sendJson(res, e.statusCode || 400, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/open-fonts') {
      try {
        const fontsRoot = path.resolve(fontsDir);
        fs.mkdirSync(fontsRoot, { recursive: true });
        if (openFolderFn) {
          await openFolderFn(fontsRoot);
        } else if (process.platform === 'win32') {
          const child = spawn('explorer.exe', [fontsRoot], { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
          const child = spawn(cmd, [fontsRoot], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        sendJson(res, 200, { success: true, fontsDir: fontsRoot });
      } catch (e) {
        sendJson(res, 500, { success: false, error: e.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/patch') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        if (rejectIfAntigravityRunning(res)) return;
        const body = await readJsonBody(req);
        const current = loadConfig(currentAsarPath);
        const nextConfig = {
          uiFont: body.uiFont !== undefined ? body.uiFont : current.uiFont,
          uiFontWeight: body.uiFontWeight !== undefined ? body.uiFontWeight : current.uiFontWeight,
          codeFont: body.codeFont !== undefined ? body.codeFont : current.codeFont,
          uiFontSize: body.uiFontSize !== undefined ? body.uiFontSize : current.uiFontSize,
          chatLineHeight: body.chatLineHeight !== undefined ? body.chatLineHeight : current.chatLineHeight,
          chatRtl: body.chatRtl !== undefined ? body.chatRtl : current.chatRtl,
          chatInputRtl: body.chatInputRtl !== undefined ? body.chatInputRtl : current.chatInputRtl,
        };
        const result = await applyPatch({
          asarPath: currentAsarPath,
          config: nextConfig,
          fontsDir,
          stdio: 'pipe',
        });
        sendJson(res, 200, {
          success: true,
          config: result.config,
          status: getPatchStatusPayload(),
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/restore') {
      if (isBusy) {
        sendJson(res, 409, { success: false, error: 'عملیات دیگری در حال اجراست، لطفاً صبر کنید.' });
        return;
      }
      isBusy = true;
      try {
        if (!currentAsarPath) {
          sendJson(res, 400, { success: false, error: 'مسیر app.asar پیدا نشده است.' });
          return;
        }
        if (rejectIfAntigravityRunning(res)) return;
        restorePatch({ asarPath: currentAsarPath });
        sendJson(res, 200, {
          success: true,
          status: getPatchStatusPayload(),
        });
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: e.message });
      } finally {
        isBusy = false;
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });
}

if (require.main === module) {
  const args = parseGuiArgs(process.argv.slice(2));
  const server = createAppServer({ initialAsarPath: args.asar });
  const targetUrl = `http://127.0.0.1:${args.port}`;

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      if (args.openBrowser) openBrowserUrl(targetUrl);
      process.exit(0);
    }
    console.error('❌ Error starting server:', e.message);
    process.exit(1);
  });

  server.listen(args.port, '127.0.0.1', () => {
    console.log('\n✅ GUI server started successfully!');
    console.log('🌐 Address:');
    console.log(`   ${targetUrl}\n`);
    if (args.openBrowser) openBrowserUrl(targetUrl);
  });
}

module.exports = { createAppServer };
