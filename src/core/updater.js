const fs = require('fs');
const https = require('https');
const path = require('path');
const { PROJECT_ROOT, APP_VERSION, parseSemver, compareSemver } = require('./constants');

function getRepositorySlug() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    const url = pkg && pkg.repository && (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository.url);
    if (typeof url === 'string') {
      const m = url.match(/github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/i);
      if (m) return m[1];
    }
  } catch (e) {}
  return 'RahmanTabeshan/Antigravity-Patcher';
}

function fetchHttpsJson(url, timeoutMs = 5000, options = {}) {
  const httpGet = options.httpGet || https.get;
  const maxRedirects = options.maxRedirects !== undefined ? options.maxRedirects : 3;

  function requestUrl(targetUrl, remainingRedirects, visited) {
    return new Promise((resolve, reject) => {
      let parsedTarget;
      try {
        parsedTarget = new URL(targetUrl);
      } catch (err) {
        reject(err);
        return;
      }
      if (parsedTarget.protocol !== 'https:') {
        reject(new Error(`Only HTTPS URLs are allowed: ${targetUrl}`));
        return;
      }
      if (visited.has(parsedTarget.href)) {
        reject(new Error('Redirect loop detected'));
        return;
      }
      visited.add(parsedTarget.href);

      const req = httpGet(
        parsedTarget.href,
        {
          timeout: timeoutMs,
          headers: {
            'User-Agent': `antigravity-patcher/${APP_VERSION}`,
            Accept: 'application/vnd.github+json',
          },
        },
        (res) => {
          const statusCode = res.statusCode || 0;
          const location = res.headers && res.headers.location;
          if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
            if (typeof res.resume === 'function') res.resume();
            if (remainingRedirects <= 0) {
              reject(new Error('Too many redirects'));
              return;
            }
            let nextUrl;
            try {
              nextUrl = new URL(location, parsedTarget).href;
            } catch (err) {
              reject(new Error(`Invalid redirect URL: ${location}`));
              return;
            }
            requestUrl(nextUrl, remainingRedirects - 1, visited).then(resolve, reject);
            return;
          }

          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch (e) {}
            resolve({ statusCode, json });
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('Request timed out')));
      req.on('error', reject);
    });
  }

  return requestUrl(url, maxRedirects, new Set());
}

/**
 * Check GitHub Releases (with tag fallback) for a newer tool version.
 */
async function checkToolUpdate(options = {}) {
  const repo = options.repo || getRepositorySlug();
  const currentVersion = options.currentVersion || APP_VERSION;
  const fetchJson = options.fetchJson || fetchHttpsJson;
  const fallbackReleaseUrl = `https://github.com/${repo}/releases`;

  try {
    const relRes = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
    if (relRes && relRes.statusCode >= 200 && relRes.statusCode < 300 && relRes.json && relRes.json.tag_name) {
      const latestVersion = String(relRes.json.tag_name).trim().replace(/^v/i, '');
      const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
      return {
        currentVersion,
        latestVersion,
        updateAvailable,
        status: updateAvailable ? 'update_available' : 'up_to_date',
        releaseUrl: relRes.json.html_url || fallbackReleaseUrl,
      };
    }

    if (relRes && relRes.statusCode === 404) {
      const tagRes = await fetchJson(`https://api.github.com/repos/${repo}/tags?per_page=20`);
      if (tagRes && tagRes.statusCode >= 200 && tagRes.statusCode < 300 && Array.isArray(tagRes.json) && tagRes.json.length > 0) {
        const semverTags = tagRes.json
          .filter(t => t && t.name && parseSemver(String(t.name)))
          .sort((a, b) => compareSemver(String(b.name), String(a.name)));
        const bestTag = semverTags[0] || tagRes.json.find(t => t && t.name);
        if (bestTag && bestTag.name) {
          const latestVersion = String(bestTag.name).trim().replace(/^v/i, '');
          const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
          return {
            currentVersion,
            latestVersion,
            updateAvailable,
            status: updateAvailable ? 'update_available' : 'up_to_date',
            releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(bestTag.name)}`,
          };
        }
      }
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: 'unpublished',
        releaseUrl: fallbackReleaseUrl,
      };
    }

    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: 'error',
      error: `GitHub API returned status ${relRes ? relRes.statusCode : 'unknown'}`,
      releaseUrl: fallbackReleaseUrl,
    };
  } catch (err) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: 'error',
      error: err.message,
      releaseUrl: fallbackReleaseUrl,
    };
  }
}

module.exports = {
  getRepositorySlug,
  fetchHttpsJson,
  checkToolUpdate,
};
