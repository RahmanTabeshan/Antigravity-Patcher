'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const jsFiles = [
  'src/core/index.js',
  'src/core/constants.js',
  'src/core/fs-utils.js',
  'src/core/fonts.js',
  'src/core/config.js',
  'src/core/env.js',
  'src/core/injection.js',
  'src/core/patcher.js',
  'src/core/updater.js',
  'src/core/region-patcher.js',
  'src/cli/index.js',
  'src/cli/args.js',
  'src/cli/commands.js',
  'src/gui/server.js',
  'src/gui/http-helpers.js',
  'src/gui/public/js/state.js',
  'src/gui/public/js/preview.js',
  'src/gui/public/js/fonts.js',
  'src/gui/public/js/region.js',
  'src/gui/public/js/app.js',
];

for (const rel of jsFiles) {
  const res = spawnSync(process.execPath, ['--check', path.join(projectRoot, rel)], { stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status || 1);
}

const suitePath = path.join(projectRoot, 'test', 'run-tests.js');
if (!fs.existsSync(suitePath)) {
  console.log('Syntax checks passed. Local test/run-tests.js is not present (gitignored); skipping isolated suite.');
  process.exit(0);
}

const suiteRes = spawnSync(process.execPath, [suitePath], { stdio: 'inherit', cwd: projectRoot });
process.exit(suiteRes.status === null ? 1 : suiteRes.status);
