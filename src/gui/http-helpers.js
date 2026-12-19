const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { resolveResourcesDir } = require('../core/region-patcher');

const DEFAULT_PORT = 4545;
const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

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

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('حجم درخواست بیش از حد مجاز است.');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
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

function serveFileFromRoot(res, rootDir, relativePath, cacheControl = null) {
  const root = path.resolve(rootDir);
  const fullPath = path.resolve(root, relativePath);
  if (!fullPath.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const headers = { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' };
  if (cacheControl) headers['Cache-Control'] = cacheControl;
  res.writeHead(200, headers);
  fs.createReadStream(fullPath).pipe(res);
}

module.exports = {
  DEFAULT_PORT,
  parseGuiArgs,
  sendJson,
  readJsonBody,
  openBrowserUrl,
  isValidLocalPostRequest,
  resolveResourcesDir,
  serveFileFromRoot,
};
