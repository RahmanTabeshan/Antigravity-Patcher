const fs = require('fs');

function replaceFileSafely(sourceTemp, targetFile, options = {}) {
  const renameFn = options.renameSync || fs.renameSync;
  const copyFn = options.copyFileSync || fs.copyFileSync;
  const rmFn = options.rmSync || fs.rmSync;
  const existsFn = options.existsSync || fs.existsSync;
  const statFn = options.statSync || fs.statSync;

  if (!existsFn(sourceTemp) || statFn(sourceTemp).size === 0) {
    throw new Error('بستهٔ تولیدشده وجود ندارد یا خالی است.');
  }

  if (!existsFn(targetFile)) {
    try {
      renameFn(sourceTemp, targetFile);
    } catch (e) {
      copyFn(sourceTemp, targetFile);
      try { rmFn(sourceTemp, { force: true }); } catch (rmErr) {}
    }
    return;
  }

  if (statFn(targetFile).isDirectory()) {
    throw new Error(`مسیر مقصد یک پوشه است و قابل جایگزینی با فایل نیست: ${targetFile}`);
  }

  try {
    renameFn(sourceTemp, targetFile);
    return;
  } catch (directError) {
    const prevFile = `${targetFile}.prev-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    renameFn(targetFile, prevFile);
    try {
      try {
        renameFn(sourceTemp, targetFile);
      } catch (e) {
        copyFn(sourceTemp, targetFile);
        try { rmFn(sourceTemp, { force: true }); } catch (rmErr) {}
      }
      try { rmFn(prevFile, { force: true }); } catch (e) {}
    } catch (replaceError) {
      try {
        if (existsFn(prevFile) && !existsFn(targetFile)) {
          renameFn(prevFile, targetFile);
        }
      } catch (rollbackError) {}
      throw replaceError;
    }
  }
}

function writeFileAtomically(targetFile, content, encoding = 'utf8') {
  const tmpFile = `${targetFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(tmpFile, content, encoding);
    replaceFileSafely(tmpFile, targetFile);
  } catch (err) {
    try { fs.rmSync(tmpFile, { force: true }); } catch (e) {}
    throw err;
  }
}

module.exports = {
  replaceFileSafely,
  writeFileAtomically,
};
