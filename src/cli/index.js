#!/usr/bin/env node
/**
 * Antigravity Patcher CLI (Synchronized with GUI via src/core)
 * Font applies across the entire UI; font-size applies only to the conversation window.
 */

const { APP_VERSION, PATCH_SCHEMA_VERSION } = require('../core');
const { parseArgs, printHelp } = require('./args');
const { handleRegionCommand, handleFontCommand } = require('./commands');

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
    handleRegionCommand(cliArgs);
    return;
  }

  await handleFontCommand(cliArgs);
}

main().catch(err => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
