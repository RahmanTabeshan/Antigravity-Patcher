#!/usr/bin/env node
/**
 * Antigravity Patcher CLI (Synchronized with font-gui.js via font-core.js)
 * Font applies across the entire UI; font-size applies only to the conversation window.
 */

const readline = require('readline');
const {
  APP_VERSION,
  PATCH_SCHEMA_VERSION,
  PROJECT_FONTS_DIR,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  scanLocalFonts,
  getFontFamilies,
  getFontWeightsByFamily,
  checkAntigravityRunning,
  findAsarPath,
  getPaths,
  loadConfig,
  saveConfig,
  syncFontsToResources,
  normalizeFontWeight,
  normalizeLineHeight,
  normalizeRtlMode,
  normalizeConfig,
  getPatchStatus,
  getAsarBackendStatus,
  installAsarPackage,
  applyPatch,
  restorePatch,
} = require('./font-core');
const {
  findManagerBinary,
  resolveManagerPath,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
} = require('./region-patcher');

function parseArgs(argv) {
  const result = {
    restore: false,
    list: false,
    status: false,
    saveOnly: false,
    yes: false,
    useNpx: false,
    version: false,
    help: false,
    regionStatus: false,
    regionPatch: false,
    regionRestore: false,
    regionPath: null,
    font: null,
    weight: null,
    size: null,
    lineHeight: null,
    rtl: null,
    inputRtl: null,
    asar: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--restore') result.restore = true;
    else if (arg === '--list') result.list = true;
    else if (arg === '--status') result.status = true;
    else if (arg === '--save-only') result.saveOnly = true;
    else if (arg === '--yes' || arg === '-y') result.yes = true;
    else if (arg === '--use-npx') result.useNpx = true;
    else if (arg === '--region-status') result.regionStatus = true;
    else if (arg === '--region-patch') result.regionPatch = true;
    else if (arg === '--region-restore') result.regionRestore = true;
    else if (arg.startsWith('--region-path=')) result.regionPath = arg.slice('--region-path='.length);
    else if (arg === '--region-path' && i + 1 < argv.length) result.regionPath = argv[++i];
    else if (arg.startsWith('--rtl=')) result.rtl = arg.slice('--rtl='.length);
    else if (arg === '--rtl-auto') result.rtl = 'auto';
    else if (arg === '--rtl') result.rtl = true;
    else if (arg === '--no-rtl') result.rtl = false;
    else if (arg.startsWith('--input-rtl=')) result.inputRtl = arg.slice('--input-rtl='.length);
    else if (arg === '--input-rtl-auto') result.inputRtl = 'auto';
    else if (arg === '--input-rtl') result.inputRtl = true;
    else if (arg === '--no-input-rtl') result.inputRtl = false;
    else if (arg === '--version' || arg === '-v') result.version = true;
    else if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg.startsWith('--font=')) result.font = arg.slice('--font='.length);
    else if (arg === '--font' && i + 1 < argv.length) result.font = argv[++i];
    else if (arg.startsWith('--weight=')) result.weight = arg.slice('--weight='.length);
    else if (arg === '--weight' && i + 1 < argv.length) result.weight = argv[++i];
    else if (arg.startsWith('--size=')) result.size = arg.slice('--size='.length);
    else if (arg === '--size' && i + 1 < argv.length) result.size = argv[++i];
    else if (arg.startsWith('--line-height=')) result.lineHeight = arg.slice('--line-height='.length);
    else if (arg === '--line-height' && i + 1 < argv.length) result.lineHeight = argv[++i];
    else if (arg.startsWith('--asar=')) result.asar = arg.slice('--asar='.length);
    else if (arg === '--asar' && i + 1 < argv.length) result.asar = argv[++i];
    else {
      throw new Error(`Invalid option: ${arg}`);
    }
  }

  return result;
}

function printHelp() {
  console.log(`Antigravity Patcher CLI v${APP_VERSION} (schema v${PATCH_SCHEMA_VERSION})

Font applies to the entire Antigravity UI; font size applies only to the conversation window.

Usage:
  node font-patcher.js [options]

Options:
  --font=<name>     Select UI font family (default: saved config or Vazirmatn)
  --weight=<val>    Select font weight (e.g. 400, 500, 600, 700, medium, bold)
  --size=<px>          Conversation window font size between ${MIN_FONT_SIZE} and ${MAX_FONT_SIZE} (default: saved config or 15)
  --line-height=<num>  Conversation line-height between ${MIN_LINE_HEIGHT} and ${MAX_LINE_HEIGHT} (default: 1.65)
  --rtl / --rtl=auto   Conversation direction: RTL, auto (bidirectional), or --no-rtl
  --input-rtl / --input-rtl=auto  Chat input composer direction: RTL, auto, or --no-input-rtl
  --asar=<path>     Custom path to Antigravity app.asar
  --save-only       Update font-config.json only (without repacking app.asar); syncs fonts when patched
  --yes, -y         Auto-confirm installing @electron/asar locally if missing
  --use-npx         Run @electron/asar via npx without installing locally
  --restore         Restore original app.asar from app.asar.backup
  --region-status   Show Region Fix status for language_server.exe (Windows x64)
  --region-patch    Apply local Region Fix to language_server.exe
  --region-restore  Restore language_server.exe from .agybak backup
  --region-path=<p> Custom path to Antigravity folder or language_server.exe
  --list            List available font families in ./fonts
  --status          Show Antigravity path, patch status, and current config
  --version, -v     Show CLI & patch schema version
  --help, -h        Show this help message`);
}

function resolveMatchingFont(requestedFont, entries) {
  const lower = requestedFont.trim().toLowerCase();
  const familyMatch = entries.find(e => e.family.toLowerCase() === lower);
  if (familyMatch) return familyMatch.family;

  const stemMatch = entries.find(e => e.name.toLowerCase() === lower);
  if (stemMatch) return stemMatch.name;

  return null;
}

async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));

  if (cliArgs.version) {
    console.log(`antigravity-patcher v${APP_VERSION} (patch schema v${PATCH_SCHEMA_VERSION})`);
    return;
  }

  if (cliArgs.help) {
    printHelp();
    return;
  }

  if (cliArgs.regionStatus || cliArgs.regionPatch || cliArgs.regionRestore) {
    const targetManager = cliArgs.regionPath
      ? resolveManagerPath(cliArgs.regionPath)
      : findManagerBinary();

    if (cliArgs.regionStatus) {
      const status = getRegionStatus(targetManager || cliArgs.regionPath);
      if (!status.found) {
        console.error('❌ Error: language_server.exe not found.');
        process.exit(1);
      }
      const running = checkManagerRunning(status.managerPath);
      console.log(`🔍 language_server.exe path: ${status.managerPath}`);
      console.log(`📦 Antigravity version: ${status.version || 'Unknown'}`);
      console.log(`🧩 Region status: ${status.state} (${status.architecture || 'unknown'})`);
      console.log(`💾 Backup (.agybak): ${status.backupExists ? 'Present' : 'Missing'}`);
      console.log(`⚙️  Process status: ${running.running ? `Running (PID ${running.pids.join(', ')})` : 'Stopped'}`);
      return;
    }

    if (!targetManager) {
      console.error('❌ Error: language_server.exe not found.');
      console.error('   You can specify the path with --region-path="<path>".');
      process.exit(1);
    }

    if (cliArgs.regionPatch) {
      const res = applyRegionPatch(targetManager);
      console.log(res.alreadyPatched
        ? `ℹ️ Region patch is already active: ${res.status.managerPath}`
        : `✅ Region patch applied successfully: ${res.status.managerPath}`);
      return;
    }

    if (cliArgs.regionRestore) {
      const res = restoreRegionPatch(targetManager);
      console.log(`✅ language_server.exe restored successfully: ${res.status.managerPath}`);
      return;
    }
  }

  const families = getFontFamilies(PROJECT_FONTS_DIR);
  const fontWeights = getFontWeightsByFamily(PROJECT_FONTS_DIR);
  const entries = scanLocalFonts(PROJECT_FONTS_DIR);

  if (cliArgs.list) {
    console.log(`📁 Available fonts in ${PROJECT_FONTS_DIR}:`);
    if (families.length === 0) {
      console.log('   (No fonts found)');
    } else {
      families.forEach(family => {
        const marker = family === 'Vazirmatn' ? '⭐' : '• ';
        const weights = (fontWeights[family] || [400]).join(', ');
        console.log(`   ${marker} ${family} [${weights}]`);
      });
    }
    return;
  }

  const asarPath = findAsarPath(cliArgs.asar);
  if (!asarPath) {
    console.error('❌ Error: app.asar not found.');
    console.error('   You can specify the path with --asar="<path>".');
    process.exit(1);
  }

  if (cliArgs.status) {
    const status = getPatchStatus(asarPath, PROJECT_FONTS_DIR);
    console.log(`📦 Tool version: v${status.appVersion} (schema v${status.schemaVersion})`);
    console.log(`🔍 app.asar path: ${status.asarPath}`);
    console.log(`💾 Backup: ${status.hasBackup ? 'Present' : 'Missing'}`);
    console.log(
      `🧩 Patch status: ${
        status.patched
          ? `Active (tool v${status.patcherVersion || status.patchedAppVersion || status.appVersion}, schema v${status.patchVersion})`
          : status.asarUpdated
            ? 'Antigravity updated (re-patch required)'
            : status.legacyPatched
              ? `Outdated patch (schema v${status.patchVersion || '?'} - update required)`
              : 'Not patched'
      }`
    );
    const fmtRtl = (v) => (v === 'auto' ? 'Auto' : (v ? 'Enabled' : 'Disabled'));
    console.log(`🔤 Global UI font: ${status.config.uiFont} (weight ${status.config.uiFontWeight || 400})`);
    console.log(`📏 Conversation font size: ${status.config.uiFontSize} (line-height ${status.config.chatLineHeight || 1.65})`);
    console.log(`↔️ Conversation direction (RTL): ${fmtRtl(status.config.chatRtl)}`);
    console.log(`⌨️  Chat input direction (Input RTL): ${fmtRtl(status.config.chatInputRtl)}`);
    console.log(`⚙️  Antigravity status: ${status.antigravityRunning ? `Running (PID ${status.antigravityPids.join(', ')}) - close it before patching` : 'Stopped (ready to patch)'}`);
    console.log(`🧰 @electron/asar package: ${status.asarPackageInstalled ? 'Installed (local)' : `Not installed (${status.asarBackend})`}`);
    return;
  }

  if (cliArgs.restore) {
    console.log(`🔍 app.asar path:\n   ${asarPath}\n`);
    restorePatch({ asarPath, onLog: console.log });
    console.log('👉 Please reopen Antigravity.');
    return;
  }

  if (entries.length === 0) {
    console.error(`❌ Error: No font files (.ttf/.otf) found in "${PROJECT_FONTS_DIR}".`);
    process.exit(1);
  }

  const currentConfig = loadConfig(asarPath);
  let targetFont = currentConfig.uiFont;

  if (cliArgs.font !== null) {
    const matched = resolveMatchingFont(cliArgs.font, entries);
    if (!matched) {
      console.error(`❌ Error: Font "${cliArgs.font}" was not found in the fonts folder.`);
      console.error(`   Available fonts: ${families.join(', ')}`);
      process.exit(1);
    }
    targetFont = matched;
  } else if (!resolveMatchingFont(targetFont, entries)) {
    targetFont = families[0] || 'Vazirmatn';
  }

  const nextConfig = normalizeConfig(
    {
      uiFont: targetFont,
      uiFontWeight: cliArgs.weight !== null ? normalizeFontWeight(cliArgs.weight, currentConfig.uiFontWeight, true) : currentConfig.uiFontWeight,
      codeFont: currentConfig.codeFont,
      uiFontSize: cliArgs.size !== null ? cliArgs.size : currentConfig.uiFontSize,
      chatLineHeight: cliArgs.lineHeight !== null ? cliArgs.lineHeight : currentConfig.chatLineHeight,
      chatRtl: cliArgs.rtl !== null ? normalizeRtlMode(cliArgs.rtl, currentConfig.chatRtl, true) : currentConfig.chatRtl,
      chatInputRtl: cliArgs.inputRtl !== null ? normalizeRtlMode(cliArgs.inputRtl, currentConfig.chatInputRtl, true) : currentConfig.chatInputRtl,
    },
    { strict: true }
  );

  const fmtRtl = (v) => (v === 'auto' ? 'Auto' : (v ? 'Enabled' : 'Disabled'));
  console.log(`🔍 app.asar path:\n   ${asarPath}\n`);
  console.log(`🔤 Global UI font: ${nextConfig.uiFont} (weight ${nextConfig.uiFontWeight})`);
  console.log(`📏 Conversation font size: ${nextConfig.uiFontSize} (line-height ${nextConfig.chatLineHeight})`);
  console.log(`↔️ Conversation direction (RTL): ${fmtRtl(nextConfig.chatRtl)}`);
  console.log(`⌨️  Chat input direction (Input RTL): ${fmtRtl(nextConfig.chatInputRtl)}\n`);

  if (cliArgs.saveOnly) {
    const saved = saveConfig(asarPath, nextConfig);
    console.log(`✅ Settings saved to font-config.json (${saved.uiFont}, ${saved.uiFontSize}).`);
    const status = getPatchStatus(asarPath, PROJECT_FONTS_DIR);
    if (!status.patched) {
      console.log('ℹ️ Note: app.asar has not been patched with the latest schema yet. Run without --save-only to apply.');
    } else if (status.antigravityRunning) {
      console.log('⚠️ Antigravity is currently running; settings were saved, but font files were not overwritten.');
      console.log('👉 Close Antigravity and run again to sync font files.');
    } else {
      const copiedCount = syncFontsToResources(getPaths(asarPath).targetFontsDir, PROJECT_FONTS_DIR);
      console.log(`📁 Synced ${copiedCount} font files to Antigravity resources.`);
      console.log('👉 Restart Antigravity to apply the new settings.');
    }
    return;
  }

  if (!cliArgs.useNpx) {
    const backend = getAsarBackendStatus();
    if (!backend.installed) {
      if (cliArgs.yes) {
        console.log('📦 Installing @electron/asar via npm...');
        await installAsarPackage({ stdio: 'inherit' });
      } else if (process.stdin.isTTY) {
        const answer = await new Promise((resolve) => {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          rl.question('❓ @electron/asar is not installed. Allow installing it with "npm install"? [Y/n]: ', (ans) => {
            rl.close();
            resolve(ans.trim().toLowerCase());
          });
        });
        if (answer === '' || answer === 'y' || answer === 'yes') {
          console.log('📦 Installing @electron/asar via npm...');
          await installAsarPackage({ stdio: 'inherit' });
        } else {
          console.log('ℹ️ Installation canceled. Run with --use-npx or run "npm install" to install locally.');
          process.exit(0);
        }
      }
    }
  }

  await applyPatch({
    asarPath,
    config: nextConfig,
    fontsDir: PROJECT_FONTS_DIR,
    stdio: 'inherit',
    onLog: console.log,
  });

  console.log('\n✅ Font patch applied successfully!');
  console.log('👉 Please open Antigravity to see the result.');
}

main().catch(err => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
