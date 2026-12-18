'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BACKUP_SUFFIX = '.agybak';
const VERSION_CACHE = new Map();

const X64_ORIGINAL = Buffer.from([0x80, 0x78, 0x08, 0x00, 0x74, 0x00, 0x48, 0x8b, 0x00, 0x24, 0x00, 0x48, 0x89, 0x00, 0x60]);
const X64_PATCHED = Buffer.from([0xc6, 0x40, 0x08, 0x01, 0x90, 0x90, 0x48, 0x8b, 0x00, 0x24, 0x00, 0x48, 0x89, 0x00, 0x60]);
const X64_MASK = [1, 1, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1];
const X64_FIX = Buffer.from([0xc6, 0x40, 0x08, 0x01, 0x90, 0x90]);

const PE_MACHINE_AMD64 = 0x8664;

/**
 * Resolve a directory or executable path to Antigravity's language_server.exe.
 */
function resolveManagerPath(input) {
  if (!input || !String(input).trim()) return null;
  const rawPath = String(input)
    .trim()
    .replace(/^"|"$/g, '')
    .replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
  const resolved = path.resolve(rawPath);

  try {
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      const base = path.basename(resolved).toLowerCase();
      if (base === 'language_server.exe') return resolved;
      if (base === 'app.asar') {
        const candidate = path.join(path.dirname(resolved), 'bin', 'language_server.exe');
        return fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : null;
      }
      return null;
    }

    if (stat.isDirectory()) {
      const candidates = [
        path.join(resolved, 'resources', 'bin', 'language_server.exe'),
        path.join(resolved, 'bin', 'language_server.exe'),
        path.join(resolved, 'language_server.exe'),
      ];
      return candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile()) || null;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function compareVersionStrings(a, b) {
  const parse = value => String(value || '')
    .replace(/^[vV]/, '')
    .split(/[+-]/, 1)[0]
    .split('.')
    .map(part => /^\d+$/.test(part) ? Number(part) : 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * Read a single file entry from an Electron ASAR archive without external dependencies.
 * Returns a Buffer, or null when the entry is missing, unpacked, or the archive is invalid.
 */
function readAsarEntry(asarPath, entryPath) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const sizeBuf = Buffer.alloc(8);
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) return null;
    const headerSize = sizeBuf.readUInt32LE(4);
    if (headerSize < 8 || headerSize > 256 * 1024 * 1024) return null;

    const headerBuf = Buffer.alloc(headerSize);
    let headerRead = 0;
    while (headerRead < headerSize) {
      const n = fs.readSync(fd, headerBuf, headerRead, headerSize - headerRead, 8 + headerRead);
      if (n <= 0) break;
      headerRead += n;
    }
    if (headerRead !== headerSize) return null;

    const stringSize = headerBuf.readUInt32LE(4);
    if (stringSize <= 0 || 8 + stringSize > headerSize) return null;
    const header = JSON.parse(headerBuf.toString('utf8', 8, 8 + stringSize));

    const parts = String(entryPath || '').split('/').filter(Boolean);
    if (parts.length === 0) return null;
    let node = header;
    for (const part of parts) {
      if (!node || !node.files || !Object.prototype.hasOwnProperty.call(node.files, part)) return null;
      node = node.files[part];
    }
    if (!node || node.unpacked || node.link || typeof node.offset !== 'string' || typeof node.size !== 'number') return null;

    const dataOffset = 8 + headerSize + Number(node.offset);
    if (!Number.isFinite(dataOffset) || dataOffset < 0 || node.size < 0) return null;
    const data = Buffer.alloc(node.size);
    let dataRead = 0;
    while (dataRead < node.size) {
      const n = fs.readSync(fd, data, dataRead, node.size - dataRead, dataOffset + dataRead);
      if (n <= 0) break;
      dataRead += n;
    }
    return dataRead === node.size ? data : null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

/**
 * Read Antigravity's version from its own app package, rather than guessing it
 * from the language server's PE version fields (which are often empty).
 */
function readAntigravityVersion(managerPath) {
  if (!managerPath) return null;
  const installOrResourcesDir = path.resolve(path.dirname(managerPath), '..');
  const resourcesDirs = [installOrResourcesDir];
  if (path.basename(installOrResourcesDir).toLowerCase() !== 'resources') {
    resourcesDirs.push(path.join(installOrResourcesDir, 'resources'));
  }
  const asarPaths = resourcesDirs.map(dir => path.join(dir, 'app.asar'));
  const packagePaths = resourcesDirs.map(dir => path.join(dir, 'app', 'package.json'));
  const cacheKey = path.resolve(managerPath).toLowerCase();
  const stamps = [];

  for (const filePath of [...asarPaths, ...packagePaths]) {
    try {
      const stat = fs.statSync(filePath);
      stamps.push(filePath.toLowerCase() + ':' + stat.size + ':' + stat.mtimeMs);
    } catch (_) {
      stamps.push(filePath.toLowerCase() + ':missing');
    }
  }
  const stamp = stamps.join('|');
  const cached = VERSION_CACHE.get(cacheKey);
  if (cached && cached.stamp === stamp) return cached.version;

  let version = null;
  const acceptPackage = raw => {
    const metadata = JSON.parse(String(raw));
    const productName = String(metadata.productName || '') + ' ' + String(metadata.name || '');
    const candidate = String(metadata.version || '').trim();
    if (/antigravity/i.test(productName) && /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(candidate)) {
      return candidate;
    }
    return null;
  };

  for (const asarPath of asarPaths) {
    try {
      if (!fs.existsSync(asarPath)) continue;
      const raw = readAsarEntry(asarPath, 'package.json');
      if (raw) version = acceptPackage(raw);
      if (version) break;
    } catch (_) {}
  }

  if (!version) {
    for (const packagePath of packagePaths) {
      try {
        if (!fs.existsSync(packagePath)) continue;
        version = acceptPackage(fs.readFileSync(packagePath, 'utf8'));
        if (version) break;
      } catch (_) {}
    }
  }

  VERSION_CACHE.set(cacheKey, { stamp, version });
  return version;
}

/**
 * Read Antigravity install locations from Windows uninstall registry entries.
 * Registry data is only used to locate candidate directories; the binary is
 * still validated by resolveManagerPath before it is returned.
 */
function findRegistryInstallRoots(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return [];
  const execFn = options.execFileSync || execFileSync;

  const uninstallKeys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const roots = new Set();
  const expandEnv = value => String(value || '').replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
  const addEntry = entry => {
    if (!entry || !/antigravity/i.test(entry.displayname || '')) return;
    const installLocation = expandEnv(entry.installlocation).trim().replace(/^"|"$/g, '');
    if (installLocation && !/%[^%]+%/.test(installLocation)) roots.add(installLocation);

    const iconValue = expandEnv(entry.displayicon).trim();
    const iconMatch = iconValue.match(/^"([^\"]+\.exe)"/i) || iconValue.match(/^(.+?\.exe)(?:,\s*-?\d+)?$/i);
    if (iconMatch) roots.add(path.dirname(iconMatch[1]));
  };

  for (const key of uninstallKeys) {
    let output = '';
    try {
      output = execFn('reg.exe', ['query', key, '/s'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch (error) {
      output = error && error.stdout ? String(error.stdout) : '';
    }

    let entry = null;
    const flush = () => addEntry(entry);
    for (const line of String(output).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^HKEY_[^\r\n]+$/i.test(trimmed)) {
        flush();
        entry = { displayname: '', installlocation: '', displayicon: '' };
        continue;
      }
      if (!entry) continue;
      const value = line.match(/^\s*(DisplayName|InstallLocation|DisplayIcon)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
      if (value) entry[value[1].toLowerCase()] = value[2].trim();
    }
    flush();
  }

  return Array.from(roots);
}

/**
 * Auto-detect Antigravity's language_server.exe on Windows.
 */
function findManagerBinary() {
  const local = process.env.LOCALAPPDATA || '';
  const roots = [
    process.env.ANTIGRAVITY_PATH,
    process.env.ANTIGRAVITY_INSTALL_PATH,
    path.join(local, 'Programs', 'Antigravity'),
    path.join(local, 'Programs', 'antigravity'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Antigravity'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Antigravity'),
  ].filter(Boolean);
  const scanRoots = [
    path.join(local, 'Programs'),
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.PROGRAMDATA,
    process.env.APPDATA,
  ].filter(Boolean);
  const candidates = new Map();
  const addCandidate = input => {
    const found = resolveManagerPath(input);
    if (found) {
      const resolved = path.resolve(found);
      candidates.set(resolved.toLowerCase(), resolved);
    }
  };

  for (const root of roots) addCandidate(root);
  for (const root of findRegistryInstallRoots()) addCandidate(root);
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const directory = entry.trim().replace(/^"|"$/g, '');
    if (directory) addCandidate(path.join(directory, 'language_server.exe'));
  }
  for (const scanRoot of scanRoots) {
    try {
      for (const name of fs.readdirSync(scanRoot)) {
        if (!name.toLowerCase().includes('antigravity')) continue;
        addCandidate(path.join(scanRoot, name));
      }
    } catch (_) {}
  }

  return Array.from(candidates.values()).sort((a, b) => {
    const versionDifference = compareVersionStrings(
      readAntigravityVersion(b),
      readAntigravityVersion(a)
    );
    if (versionDifference) return versionDifference;
    try {
      return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
    } catch (_) {
      return 0;
    }
  })[0] || null;
}

/**
 * Parse PE headers from an open file descriptor (or Buffer) and locate the .text section.
 */
function parsePeInfo(source) {
  const readSlice = (offset, length) => {
    if (Buffer.isBuffer(source)) {
      if (offset + length > source.length) return null;
      return source.subarray(offset, offset + length);
    }
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(source, buf, 0, length, offset);
    return bytesRead === length ? buf : null;
  };

  const dos = readSlice(0, 64);
  if (!dos || dos.readUInt16LE(0) !== 0x5a4d) return null; // 'MZ'
  const peOffset = dos.readUInt32LE(0x3c);
  if (peOffset < 64 || peOffset > 0x10000) return null;

  const coff = readSlice(peOffset, 24);
  if (!coff || coff.readUInt32LE(0) !== 0x00004550) return null; // 'PE\0\0'
  const machine = coff.readUInt16LE(4);
  const numSections = coff.readUInt16LE(6);
  const optionalHeaderSize = coff.readUInt16LE(20);
  if (numSections === 0 || numSections > 96) return null;

  const secTableOffset = peOffset + 24 + optionalHeaderSize;
  const secTable = readSlice(secTableOffset, numSections * 40);
  if (!secTable) return null;

  const sections = [];
  for (let i = 0; i < numSections; i += 1) {
    const off = i * 40;
    const name = secTable.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
    const virtualSize = secTable.readUInt32LE(off + 8);
    const rawSize = secTable.readUInt32LE(off + 16);
    const rawPtr = secTable.readUInt32LE(off + 20);
    sections.push({ name, virtualSize, rawSize, rawPtr });
  }

  const textSection = sections.find(s => s.name === '.text') || null;
  return {
    machine,
    isX64: machine === PE_MACHINE_AMD64,
    architecture: machine === PE_MACHINE_AMD64 ? 'x64' : `0x${machine.toString(16)}`,
    sections,
    textSection,
  };
}

function findMatches(data, signature, mask, baseOffset = 0) {
  const hits = [];
  if (!data || data.length < signature.length) return hits;
  const needle = Buffer.from([signature[0]]);
  let offset = 0;
  while (offset <= data.length - signature.length) {
    const candidate = data.indexOf(needle, offset);
    if (candidate < 0 || candidate > data.length - signature.length) break;
    let matches = true;
    for (let i = 0; i < signature.length; i += 1) {
      if (mask[i] && data[candidate + i] !== signature[i]) {
        matches = false;
        break;
      }
    }
    if (matches) hits.push(baseOffset + candidate);
    offset = candidate + 1;
  }
  return hits;
}

function readRexPrefix(data, offset, end) {
  const prefix = data[offset];
  if (offset < end && prefix >= 0x40 && prefix <= 0x4f) {
    return { rex: prefix, offset: offset + 1 };
  }
  return { rex: 0, offset };
}

/**
 * Decode the simple base+displacement addressing used by the Region gate.
 * Indexed, RIP-relative, and absolute operands are deliberately rejected.
 */
function decodeMemoryOperand(data, offset, end, modrm, rex) {
  const mod = modrm >>> 6;
  const rm = modrm & 7;
  if (mod !== 1 && mod !== 2) return null;

  let baseReg = rm | ((rex & 0x01) ? 8 : 0);
  if (rm === 4) {
    if (offset >= end) return null;
    const sib = data[offset++];
    const indexReg = (sib >>> 3) & 7;
    if (indexReg !== 4 || (rex & 0x02)) return null;
    baseReg = (sib & 7) | ((rex & 0x01) ? 8 : 0);
  }

  const displacementSize = mod === 1 ? 1 : 4;
  if (offset + displacementSize > end) return null;
  const displacement = displacementSize === 1
    ? data.readInt8(offset)
    : data.readInt32LE(offset);
  return {
    baseReg,
    displacement,
    nextOffset: offset + displacementSize,
  };
}

function decodeByteMemoryImmediate(data, offset, end, opcode, group, immediate) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (offset + 2 > end || data[offset++] !== opcode) return null;

  const modrm = data[offset++];
  if (((modrm >>> 3) & 7) !== group || (rex & 0x04)) return null;
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  if (!memory || memory.displacement !== 8 || memory.nextOffset >= end) return null;
  offset = memory.nextOffset;
  if (data[offset++] !== immediate) return null;
  return { baseReg: memory.baseReg, length: offset - start };
}

function decodeEqualBranch(data, offset, end) {
  let length;
  let displacement;
  if (offset + 2 <= end && data[offset] === 0x74) {
    length = 2;
    displacement = data.readInt8(offset + 1);
  } else if (offset + 6 <= end && data[offset] === 0x0f && data[offset + 1] === 0x84) {
    length = 6;
    displacement = data.readInt32LE(offset + 2);
  } else {
    return null;
  }

  // The target gate skips forward to the alternate result path.
  const target = offset + length + displacement;
  if (displacement <= 0 || target >= end) return null;
  return { length };
}

function decodeMoveFromStack(data, offset, end) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (!(rex & 0x08) || offset + 2 > end || data[offset++] !== 0x8b) return null;

  const modrm = data[offset++];
  const register = ((modrm >>> 3) & 7) | ((rex & 0x04) ? 8 : 0);
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  if (!memory || memory.baseReg !== 4) return null;
  return { register, length: memory.nextOffset - start };
}

function decodeMoveToResultField(data, offset, end, baseReg, sourceReg) {
  const start = offset;
  const prefix = readRexPrefix(data, offset, end);
  const rex = prefix.rex;
  offset = prefix.offset;
  if (!(rex & 0x08) || offset + 2 > end || data[offset++] !== 0x89) return null;

  const modrm = data[offset++];
  const register = ((modrm >>> 3) & 7) | ((rex & 0x04) ? 8 : 0);
  if (register !== sourceReg) return null;
  const memory = decodeMemoryOperand(data, offset, end, modrm, rex);
  if (!memory || memory.baseReg !== baseReg || memory.displacement !== 0x60) return null;
  return { length: memory.nextOffset - start };
}

function decodeResultSuffix(data, offset, end, baseReg) {
  const load = decodeMoveFromStack(data, offset, end);
  if (!load) return null;
  const store = decodeMoveToResultField(data, offset + load.length, end, baseReg, load.register);
  if (!store) return null;
  return { length: load.length + store.length };
}

function encodeSetRegionFlag(baseReg, patchLength) {
  const lowReg = baseReg & 7;
  const bytes = [];
  if (baseReg >= 8) bytes.push(0x41); // REX.B for r8-r15
  bytes.push(0xc6, 0x40 | lowReg); // mov byte ptr [base+disp8], imm8
  if (lowReg === 4) bytes.push(0x24); // SIB: no index, rsp/r12 base
  bytes.push(0x08, 0x01); // field +8 = true
  if (bytes.length > patchLength) return null;
  while (bytes.length < patchLength) bytes.push(0x90);
  return Buffer.from(bytes);
}

function collectRegionMatches(data, baseOffset = 0) {
  const original = new Map();
  const patched = new Map();

  for (const offset of findMatches(data, X64_ORIGINAL, X64_MASK)) {
    original.set(baseOffset + offset, {
      offset: baseOffset + offset,
      patchLength: X64_FIX.length,
      patchBytes: X64_FIX,
      signature: 'legacy',
    });
  }
  for (const offset of findMatches(data, X64_PATCHED, X64_MASK)) {
    patched.set(baseOffset + offset, {
      offset: baseOffset + offset,
      patchLength: X64_FIX.length,
      signature: 'legacy',
    });
  }

  let offset = data.indexOf(0x80);
  while (offset >= 0) {
    const cmp = decodeByteMemoryImmediate(data, offset, data.length, 0x80, 7, 0x00);
    if (cmp) {
      const branchOffset = offset + cmp.length;
      const branch = decodeEqualBranch(data, branchOffset, data.length);
      if (branch) {
        const patchLength = cmp.length + branch.length;
        const suffixOffset = branchOffset + branch.length;
        const suffix = decodeResultSuffix(data, suffixOffset, data.length, cmp.baseReg);
        const patchBytes = encodeSetRegionFlag(cmp.baseReg, patchLength);
        if (suffix && patchBytes) {
          original.set(baseOffset + offset, {
            offset: baseOffset + offset,
            patchLength,
            patchBytes,
            signature: 'semantic',
          });
        }
      }
    }
    offset = data.indexOf(0x80, offset + 1);
  }

  offset = data.indexOf(0xc6);
  while (offset >= 0) {
    const set = decodeByteMemoryImmediate(data, offset, data.length, 0xc6, 0, 0x01);
    if (set) {
      for (const nopCount of [2, 6]) {
        const suffixOffset = offset + set.length + nopCount;
        if (suffixOffset > data.length) continue;
        let allNops = true;
        for (let i = offset + set.length; i < suffixOffset; i += 1) {
          if (data[i] !== 0x90) {
            allNops = false;
            break;
          }
        }
        if (!allNops || !decodeResultSuffix(data, suffixOffset, data.length, set.baseReg)) continue;
        patched.set(baseOffset + offset, {
          offset: baseOffset + offset,
          patchLength: set.length + nopCount,
          signature: 'semantic',
        });
      }
    }
    offset = data.indexOf(0xc6, offset + 1);
  }

  return {
    original: Array.from(original.values()),
    patched: Array.from(patched.values()),
  };
}

function inspectRegionSlice(scanSlice, baseOffset = 0, size = null) {
  const matches = collectRegionMatches(scanSlice, baseOffset);
  const common = {
    architecture: 'x64',
    ...(size === null ? {} : { size }),
  };

  if (matches.patched.length === 1 && matches.original.length === 0) {
    return { state: 'patched', ...matches.patched[0], ...common };
  }
  if (matches.patched.length === 0 && matches.original.length === 1) {
    return { state: 'unpatched', ...matches.original[0], ...common };
  }
  return { state: 'unknown', offset: null, patchLength: null, ...common };
}

/**
 * Inspect an in-memory buffer (restricted to .text if valid x64 PE, or full buffer for synthetic buffers).
 */
function inspectBuffer(data) {
  const pe = parsePeInfo(data);
  if (pe && !pe.isX64) {
    return { state: 'unsupported', offset: null, architecture: pe.architecture };
  }

  let scanSlice = data;
  let baseOffset = 0;
  if (pe && pe.textSection && pe.textSection.rawSize > 0) {
    const end = Math.min(data.length, pe.textSection.rawPtr + pe.textSection.rawSize);
    if (pe.textSection.rawPtr < end) {
      scanSlice = data.subarray(pe.textSection.rawPtr, end);
      baseOffset = pe.textSection.rawPtr;
    }
  }

  return inspectRegionSlice(scanSlice, baseOffset);
}

/**
 * Inspect a binary file on disk by reading only PE headers and the .text section when present.
 */
function inspectBinaryFile(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const pe = parsePeInfo(fd);
    if (pe && !pe.isX64) {
      return { state: 'unsupported', offset: null, architecture: pe.architecture, size: stat.size };
    }

    if (pe && pe.textSection && pe.textSection.rawSize > 0 && pe.textSection.rawPtr < stat.size) {
      const readLen = Math.min(pe.textSection.rawSize, stat.size - pe.textSection.rawPtr);
      const textBuf = Buffer.allocUnsafe(readLen);
      let totalRead = 0;
      while (totalRead < readLen) {
        const n = fs.readSync(fd, textBuf, totalRead, readLen - totalRead, pe.textSection.rawPtr + totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      const scanSlice = totalRead === readLen ? textBuf : textBuf.subarray(0, totalRead);
      return inspectRegionSlice(scanSlice, pe.textSection.rawPtr, stat.size);
    }

    const fullBuf = fs.readFileSync(filePath);
    return { ...inspectBuffer(fullBuf), size: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Check whether the target language_server.exe (matching managerPath) is currently running on Windows.
 */
function checkManagerRunning(managerPath, options = {}) {
  if (!managerPath) return { running: false, pids: [] };
  const platform = options.platform || os.platform();
  if (platform !== 'win32') return { running: false, pids: [] };

  const execFn = options.execFileSync || execFileSync;
  const resolvedTarget = path.resolve(managerPath).toLowerCase();
  const imageName = path.basename(managerPath);
  try {
    const out = execFn(
      'tasklist',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 2500, windowsHide: true }
    );
    const lowerImg = imageName.toLowerCase();
    const pids = [];
    for (const rawLine of String(out || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('"')) continue;
      const m = line.match(/^"([^"]+)","(\d+)"/);
      if (m && m[1].toLowerCase() === lowerImg) pids.push(Number(m[2]));
    }
    if (pids.length === 0) return { running: false, pids: [] };

    // Filter by ExecutablePath so another installation or isolated test binary is not falsely flagged
    try {
      const safeName = imageName.replace(/'/g, "''");
      const psOut = execFn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `@(Get-CimInstance Win32_Process -Filter "Name='${safeName}'" -ErrorAction SilentlyContinue | Select-Object ProcessId,ExecutablePath) | ConvertTo-Json -Compress`,
        ],
        { encoding: 'utf8', timeout: 4000, windowsHide: true }
      );
      const parsed = JSON.parse(String(psOut || '').trim() || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const matchedPids = [];
      let sawAnyPath = false;
      for (const row of rows) {
        if (!row || typeof row.ProcessId !== 'number') continue;
        if (row.ExecutablePath) {
          sawAnyPath = true;
          if (path.resolve(String(row.ExecutablePath)).toLowerCase() === resolvedTarget) {
            matchedPids.push(row.ProcessId);
          }
        }
      }
      if (sawAnyPath) {
        return { running: matchedPids.length > 0, pids: matchedPids };
      }
    } catch (_) {}

    return { running: pids.length > 0, pids };
  } catch (_) {
    return { running: false, pids: [] };
  }
}

function buildStatusRecord(managerPath, scan) {
  const backupPath = managerPath + BACKUP_SUFFIX;
  return {
    found: true,
    managerPath,
    backupPath,
    version: readAntigravityVersion(managerPath),
    backupExists: fs.existsSync(backupPath),
    state: scan.state,
    size: scan.size,
    architecture: scan.architecture,
  };
}

function getRegionStatus(inputPath) {
  const managerPath = resolveManagerPath(inputPath) || (!inputPath ? findManagerBinary() : null);
  if (!managerPath) {
    return {
      found: false,
      managerPath: null,
      backupPath: null,
      version: null,
      backupExists: false,
      state: 'missing',
      size: null,
      architecture: null,
    };
  }
  const scan = inspectBinaryFile(managerPath);
  return buildStatusRecord(managerPath, scan);
}

/**
 * Verify a candidate backup file before refreshing or restoring it.
 */
function filesEqualExceptPatch(currentBuf, backupBuf, patchOffset, patchLength = X64_FIX.length) {
  if (currentBuf.length !== backupBuf.length) return false;
  if (Buffer.compare(currentBuf.subarray(0, patchOffset), backupBuf.subarray(0, patchOffset)) !== 0) {
    return false;
  }
  const tailStart = patchOffset + patchLength;
  return Buffer.compare(currentBuf.subarray(tailStart), backupBuf.subarray(tailStart)) === 0;
}

function applyRegionPatch(inputPath) {
  const managerPath = resolveManagerPath(inputPath);
  if (!managerPath) throw new Error('فایل language_server.exe آنتی‌گراویتی پیدا نشد.');

  if (checkManagerRunning(managerPath).running) {
    throw new Error('پروسس language_server.exe هنوز در حال اجراست؛ ابتدا Antigravity را کاملاً ببندید.');
  }

  const scan = inspectBinaryFile(managerPath);
  if (scan.state === 'patched') {
    return { success: true, alreadyPatched: true, status: buildStatusRecord(managerPath, scan) };
  }
  if (scan.state !== 'unpatched') {
    throw new Error('این نسخه از Antigravity پشتیبانی نمی‌شود.');
  }
  if (!Buffer.isBuffer(scan.patchBytes) || scan.patchBytes.length !== scan.patchLength) {
    throw new Error('الگوی پچ معتبر نیست؛ برای جلوگیری از تغییر فایل، عملیات متوقف شد.');
  }

  const backupPath = managerPath + BACKUP_SUFFIX;
  let createdBackup = false;

  if (fs.existsSync(backupPath)) {
    const backupScan = inspectBinaryFile(backupPath);
    if (backupScan.state !== 'unpatched') {
      throw new Error('فایل پشتیبان موجود معتبر نیست؛ برای جلوگیری از تخریب فایل، عملیات متوقف شد.');
    }
    // Always synchronize backup with the current unpatched binary so stale backups from updates never block restore
    const tmpBak = backupPath + '.agytmp';
    try {
      fs.copyFileSync(managerPath, tmpBak);
      fs.renameSync(tmpBak, backupPath);
    } catch (err) {
      try { if (fs.existsSync(tmpBak)) fs.unlinkSync(tmpBak); } catch (_) {}
      throw err;
    }
  } else {
    fs.copyFileSync(managerPath, backupPath, fs.constants.COPYFILE_EXCL);
    createdBackup = true;
  }

  let fd = null;
  try {
    fd = fs.openSync(managerPath, 'r+');
    fs.writeSync(fd, scan.patchBytes, 0, scan.patchBytes.length, scan.offset);
    fs.fsyncSync(fd);
  } catch (error) {
    // Clean up newly created backup if opening/writing the target binary failed (e.g. EBUSY/EPERM)
    if (createdBackup) {
      try { if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath); } catch (_) {}
    }
    throw error;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }

  const nextScan = { ...scan, state: 'patched' };
  return { success: true, alreadyPatched: false, status: buildStatusRecord(managerPath, nextScan) };
}

function restoreRegionPatch(inputPath) {
  const managerPath = resolveManagerPath(inputPath);
  if (!managerPath) throw new Error('فایل language_server.exe آنتی‌گراویتی پیدا نشد.');

  if (checkManagerRunning(managerPath).running) {
    throw new Error('پروسس language_server.exe هنوز در حال اجراست؛ ابتدا Antigravity را کاملاً ببندید.');
  }

  const backupPath = managerPath + BACKUP_SUFFIX;
  if (!fs.existsSync(backupPath)) throw new Error('نسخهٔ پشتیبان برای این فایل پیدا نشد.');

  const currentScan = inspectBinaryFile(managerPath);
  if (currentScan.state !== 'patched') {
    throw new Error('فایل فعلی امضای پچ‌شدهٔ شناخته‌شده ندارد؛ برای جلوگیری از بازگردانی نسخهٔ نامرتبط، عملیات متوقف شد.');
  }

  const backupScan = inspectBinaryFile(backupPath);
  if (
    backupScan.size !== currentScan.size ||
    backupScan.state !== 'unpatched' ||
    backupScan.offset !== currentScan.offset ||
    backupScan.patchLength !== currentScan.patchLength
  ) {
    throw new Error('نسخهٔ پشتیبان با فایل فعلی تطبیق ندارد؛ بازگردانی خودکار انجام نشد.');
  }

  const current = fs.readFileSync(managerPath);
  const data = fs.readFileSync(backupPath);
  if (!filesEqualExceptPatch(current, data, currentScan.offset, currentScan.patchLength)) {
    throw new Error('نسخهٔ پشتیبان متعلق به همین نسخهٔ فایل نیست؛ بازگردانی متوقف شد.');
  }

  const tempPath = managerPath + '.agytmp';
  try {
    fs.writeFileSync(tempPath, data);
    fs.renameSync(tempPath, managerPath);
  } catch (error) {
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (_) {}
    throw error;
  }

  // Remove backup after successful restore so the user can re-patch cleanly without deadlock
  try {
    if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
  } catch (_) {}

  const nextScan = { ...backupScan, state: 'unpatched' };
  return { success: true, status: buildStatusRecord(managerPath, nextScan) };
}

module.exports = {
  findManagerBinary,
  resolveManagerPath,
  findRegistryInstallRoots,
  readAsarEntry,
  readAntigravityVersion,
  parsePeInfo,
  inspectBuffer,
  checkManagerRunning,
  getRegionStatus,
  applyRegionPatch,
  restoreRegionPatch,
};
