const readline = require('readline');
const {
  PROJECT_FONTS_DIR,
  scanLocalFonts,
  getFontFamilies,
  getFontWeightsByFamily,
  findAsarPath,
  getPaths,
  loadConfig,
  saveConfig,
  syncFontsToResources,
  normalizeFontWeight,
  normalizeRtlMode,
  normalizeConfig,
  getPatchStatus,
  getAsarBackendStatus,
  installAsarPackage,
  applyPatch,
  restorePatch,
} = require('../core');
const {
  findManagerBinary,
  resolveManagerPath,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
  acquireFileLock,
} = require('../core/region-patcher');

const fmtRtl = (v) => (v === 'auto' ? 'Auto' : (v ? 'Enabled' : 'Disabled'));

function resolveMatchingFont(requestedFont, entries) {
  const lower = requestedFont.trim().toLowerCase();
  const familyMatch = entries.find(e => e.family.toLowerCase() === lower);
  if (familyMatch) return familyMatch.family;

  const stemMatch = entries.find(e => e.name.toLowerCase() === lower);
  if (stemMatch) return stemMatch.name;

  return null;
}

function handleRegionCommand(cliArgs) {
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
    if (status.gates) {
      const gateText = Object.entries(status.gates)
        .map(([id, gate]) => `${id}=${gate ? gate.state : 'missing'}`)
        .join(', ');
      console.log(`   Gates: ${gateText}`);
    }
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
  }
}

function printFontList(families, fontWeights) {
  console.log(`📁 Available fonts in ${PROJECT_FONTS_DIR}:`);
  if (families.length === 0) {
    console.log('   (No fonts found)');
    return;
  }
  families.forEach(family => {
    const marker = family === 'Vazirmatn' ? '⭐' : '• ';
    const weights = (fontWeights[family] || [400]).join(', ');
    console.log(`   ${marker} ${family} [${weights}]`);
  });
}

function printPatchStatus(asarPath) {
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
  console.log(`🔤 Global UI font: ${status.config.uiFont} (weight ${status.config.uiFontWeight || 400})`);
  console.log(`📏 Conversation font size: ${status.config.uiFontSize} (line-height ${status.config.chatLineHeight || 1.65})`);
  console.log(`↔️ Conversation direction (RTL): ${fmtRtl(status.config.chatRtl)}`);
  console.log(`⌨️  Chat input direction (Input RTL): ${fmtRtl(status.config.chatInputRtl)}`);
  console.log(`⚙️  Antigravity status: ${status.antigravityRunning ? `Running (PID ${status.antigravityPids.join(', ')}) - close it before patching` : 'Stopped (ready to patch)'}`);
  console.log(`🧰 @electron/asar package: ${status.asarPackageInstalled ? 'Installed (local)' : `Not installed (${status.asarBackend})`}`);
}

async function ensureAsarBackendInteractive(cliArgs) {
  if (cliArgs.useNpx) return;
  const backend = getAsarBackendStatus();
  if (backend.installed) return;

  if (cliArgs.yes) {
    console.log('📦 Installing @electron/asar via npm...');
    await installAsarPackage({ stdio: 'inherit' });
    return;
  }
  if (!process.stdin.isTTY) return;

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

async function handleFontCommand(cliArgs) {
  const families = getFontFamilies(PROJECT_FONTS_DIR);
  const fontWeights = getFontWeightsByFamily(PROJECT_FONTS_DIR);
  const entries = scanLocalFonts(PROJECT_FONTS_DIR);

  if (cliArgs.list) {
    printFontList(families, fontWeights);
    return;
  }

  const asarPath = findAsarPath(cliArgs.asar);
  if (!asarPath) {
    console.error('❌ Error: app.asar not found.');
    console.error('   You can specify the path with --asar="<path>".');
    process.exit(1);
  }

  if (cliArgs.status) {
    printPatchStatus(asarPath);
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

  console.log(`🔍 app.asar path:\n   ${asarPath}\n`);
  console.log(`🔤 Global UI font: ${nextConfig.uiFont} (weight ${nextConfig.uiFontWeight})`);
  console.log(`📏 Conversation font size: ${nextConfig.uiFontSize} (line-height ${nextConfig.chatLineHeight})`);
  console.log(`↔️ Conversation direction (RTL): ${fmtRtl(nextConfig.chatRtl)}`);
  console.log(`⌨️  Chat input direction (Input RTL): ${fmtRtl(nextConfig.chatInputRtl)}\n`);

  if (cliArgs.saveOnly) {
    const releaseLock = acquireFileLock(`${asarPath}.agylock`);
    try {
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
    } finally {
      releaseLock();
    }
    return;
  }

  await ensureAsarBackendInteractive(cliArgs);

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

module.exports = {
  handleRegionCommand,
  handleFontCommand,
};
