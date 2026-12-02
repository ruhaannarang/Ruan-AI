import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const IS_WIN = process.platform === 'win32';

const BLACKLISTED_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'appdata'
]);

const BLACKLISTED_FILENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'ruan_auth.db',
  'ruan_auth.db-wal',
  'ruan_auth.db-shm',
  'ruan_tasks.db'
]);

const BLACKLISTED_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.pfx',
  '.p12',
  '.jks',
  '.kdbx'
]);

let cachedKnownFolders = null;

function normalizeCompare(targetPath) {
  const resolved = path.resolve(targetPath);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function isDriveOrFilesystemRoot(targetPath) {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  return normalizeCompare(resolved) === normalizeCompare(parsed.root);
}

function isInsideRoot(targetPath, rootPath) {
  const normTarget = normalizeCompare(targetPath);
  const normRoot = normalizeCompare(rootPath);
  if (normTarget === normRoot) return true;
  const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(rootWithSep);
}

function isBlacklistedPath(targetPath) {
  const norm = normalizeCompare(targetPath);

  if (IS_WIN) {
    const sysRoot = normalizeCompare(process.env.SystemRoot || 'C:\\Windows');
    const progFiles = normalizeCompare(process.env.ProgramFiles || 'C:\\Program Files');
    const progFiles86 = normalizeCompare(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)');
    const progData = normalizeCompare(process.env.ProgramData || 'C:\\ProgramData');

    for (const sysDir of [sysRoot, progFiles, progFiles86, progData, 'c:\\windows', 'c:\\recovery']) {
      if (isInsideRoot(norm, sysDir)) {
        return `Access to protected system directory is prohibited (${sysDir})`;
      }
    }
  } else {
    for (const sysDir of ['/etc', '/usr', '/bin', '/sbin', '/var', '/boot', '/root', '/System']) {
      if (isInsideRoot(norm, sysDir)) {
        return `Access to protected system directory is prohibited (${sysDir})`;
      }
    }
  }

  const segments = path.resolve(targetPath).split(path.sep).filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (BLACKLISTED_SEGMENTS.has(lower)) {
      return `Access to protected path segment '${seg}' is prohibited`;
    }
  }

  const base = path.basename(targetPath).toLowerCase();
  if (BLACKLISTED_FILENAMES.has(base) || (base.startsWith('.env.') && base !== '.env.example')) {
    return `Access to protected credential or database file '${path.basename(targetPath)}' is prohibited`;
  }

  const ext = path.extname(base).toLowerCase();
  if (BLACKLISTED_EXTENSIONS.has(ext)) {
    return `Access to protected key/certificate file '${ext}' is prohibited`;
  }

  return null;
}

/**
 * Resolves real Windows Known Folders (including OneDrive redirection) + configured allowed roots.
 * Cached after first resolution.
 */
export async function resolveKnownFolders({ extraRoots = [], forceRefresh = false } = {}) {
  if (cachedKnownFolders && !forceRefresh && extraRoots.length === 0) {
    return cachedKnownFolders;
  }

  const home = os.homedir();
  const folderMap = new Map(); // alias (lowercase) -> absolute real path

  const addCandidate = (alias, dirPath) => {
    if (!dirPath || typeof dirPath !== 'string') return;
    const trimmed = dirPath.trim();
    if (!trimmed) return;
    const resolved = path.resolve(trimmed);
    if (isDriveOrFilesystemRoot(resolved)) return;
    if (normalizeCompare(resolved) === normalizeCompare(home)) return;
    if (isBlacklistedPath(resolved)) return;
    if (!fs.existsSync(resolved)) return;

    try {
      const real = fs.realpathSync.native(resolved);
      if (!isBlacklistedPath(real) && !isDriveOrFilesystemRoot(real)) {
        folderMap.set(alias.toLowerCase(), real);
      }
    } catch {
      // Ignore unreadable path
    }
  };

  if (IS_WIN) {
    try {
      const psScript = [
        '$ErrorActionPreference = "SilentlyContinue"',
        '$shell = Get-ItemProperty "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders"',
        '$out = @{',
        '  desktop = [Environment]::GetFolderPath("Desktop")',
        '  documents = [Environment]::GetFolderPath("MyDocuments")',
        '  pictures = [Environment]::GetFolderPath("MyPictures")',
        '  music = [Environment]::GetFolderPath("MyMusic")',
        '  videos = [Environment]::GetFolderPath("MyVideos")',
        '  downloads = $shell."{374DE290-123F-4565-9164-39C4925E467B}"',
        '}',
        '$out | ConvertTo-Json -Compress'
      ].join('; ');

      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 5000, windowsHide: true }
      );

      if (stdout && stdout.trim()) {
        const parsed = JSON.parse(stdout.trim());
        for (const [alias, rawPath] of Object.entries(parsed)) {
          if (typeof rawPath === 'string' && rawPath.trim()) {
            const expanded = rawPath.replace(/%([^%]+)%/g, (_, v) => process.env[v] || `%${v}%`);
            addCandidate(alias, expanded);
          }
        }
      }
    } catch {
      // Fallback to standard profile paths below
    }
  }

  // Standard fallbacks (only set if not already set by Known Folders)
  const standardFolders = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'];
  for (const name of standardFolders) {
    const key = name.toLowerCase();
    if (!folderMap.has(key)) {
      addCandidate(key, path.join(home, name));
    }
    const oneDriveDir = path.join(home, 'OneDrive', name);
    if (!folderMap.has(key) && fs.existsSync(oneDriveDir)) {
      addCandidate(key, oneDriveDir);
    }
  }

  // Add explicitly configured extra roots (e.g. MCP_ALLOWED_ROOTS)
  const envRootsRaw = process.env.MCP_ALLOWED_ROOTS || process.env.TOOLS_ALLOWED_ROOTS || '';
  const allExtras = [
    ...envRootsRaw.split(',').map(s => s.trim()).filter(Boolean),
    ...extraRoots.map(s => String(s || '').trim()).filter(Boolean)
  ];

  const allowedRoots = Array.from(new Set(folderMap.values()));
  for (let i = 0; i < allExtras.length; i++) {
    const resolved = path.resolve(allExtras[i]);
    if (isDriveOrFilesystemRoot(resolved)) continue;
    if (isBlacklistedPath(resolved)) continue;
    if (!fs.existsSync(resolved)) continue;
    try {
      const real = fs.realpathSync.native(resolved);
      if (!isBlacklistedPath(real) && !isDriveOrFilesystemRoot(real) && !allowedRoots.some(r => normalizeCompare(r) === normalizeCompare(real))) {
        allowedRoots.push(real);
        folderMap.set(`custom_${i}`, real);
      }
    } catch {
      // Skip invalid extra root
    }
  }

  const result = {
    aliases: Object.fromEntries(folderMap.entries()),
    roots: allowedRoots
  };

  if (extraRoots.length === 0) {
    cachedKnownFolders = result;
  }
  return result;
}

/**
 * Expands user-friendly path references like "Desktop/foo.txt", "~/Downloads/bar", "%USERPROFILE%/Documents"
 * into concrete filesystem paths using resolved Known Folders.
 */
export function expandUserPath(rawInput, folderInfo) {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('Path must be a non-empty string');
  }

  let cleaned = rawInput.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) {
    throw new Error('Path cannot be empty');
  }

  const home = os.homedir();
  const aliases = folderInfo?.aliases || {};

  // Expand environment variables like %USERPROFILE%
  cleaned = cleaned.replace(/%([^%]+)%/g, (_, key) => process.env[key] || `%${key}%`);

  // Normalize slashes for alias matching
  const normalizedSlashes = cleaned.replace(/\//g, path.sep);

  // Check logical folder aliases at the start: "Desktop", "Desktop\foo", "~/Desktop/foo", "Downloads/a.pdf"
  let stripped = normalizedSlashes;
  if (stripped.startsWith(`~${path.sep}`)) {
    stripped = stripped.slice(2);
  } else if (stripped === '~') {
    throw new Error('Please specify a specific user folder such as Desktop, Documents, or Downloads rather than the root home folder.');
  }

  const parts = stripped.split(path.sep);
  const firstPart = (parts[0] || '').toLowerCase();

  // Handle "onedrive\desktop\..." or direct "desktop\..."
  if (aliases[firstPart]) {
    const rest = parts.slice(1).join(path.sep);
    return rest ? path.join(aliases[firstPart], rest) : aliases[firstPart];
  }

  if (firstPart === 'onedrive' && parts.length > 1) {
    const secondPart = parts[1].toLowerCase();
    if (aliases[secondPart]) {
      const rest = parts.slice(2).join(path.sep);
      return rest ? path.join(aliases[secondPart], rest) : aliases[secondPart];
    }
  }

  // If still relative, if starts with "~/" check home subpath, else reject ambiguous bare relative path unless mapped
  if (!path.isAbsolute(normalizedSlashes)) {
    if (normalizedSlashes.startsWith(`~${path.sep}`)) {
      return path.resolve(home, normalizedSlashes.slice(2));
    }
    throw new Error(`Ambiguous relative path '${rawInput}'. Specify a folder like Desktop, Documents, or Downloads, or an absolute path.`);
  }

  return path.resolve(normalizedSlashes);
}

/**
 * Validates that a path is safely inside one of the whitelisted user roots,
 * not blacklisted, and has no symlink/junction escape.
 *
 * @param {string} rawPath
 * @param {{ extraRoots?: string[], mustExist?: boolean }} [options]
 * @returns {Promise<{ resolvedPath: string, realPath: string, exists: boolean, isDirectory: boolean, rootMatched: string }>}
 */
export async function validateSafePath(rawPath, { extraRoots = [], mustExist = false } = {}) {
  const folderInfo = await resolveKnownFolders({ extraRoots });
  if (!folderInfo.roots || folderInfo.roots.length === 0) {
    const err = new Error('No safe user directories are available or accessible.');
    err.code = 'NO_ALLOWED_ROOTS';
    throw err;
  }

  const candidate = expandUserPath(rawPath, folderInfo);
  const resolvedPath = path.resolve(candidate);

  const blacklistReason = isBlacklistedPath(resolvedPath);
  if (blacklistReason) {
    const err = new Error(blacklistReason);
    err.code = 'PATH_BLACKLISTED';
    throw err;
  }

  const matchedRoot = folderInfo.roots.find(r => isInsideRoot(resolvedPath, r));
  if (!matchedRoot) {
    const err = new Error(
      `Access denied: '${resolvedPath}' is outside allowed user directories (${Object.keys(folderInfo.aliases).join(', ')}).`
    );
    err.code = 'PATH_OUTSIDE_WHITELIST';
    throw err;
  }

  let exists = false;
  let isDirectory = false;
  let realPath = resolvedPath;

  try {
    const stat = await fsp.lstat(resolvedPath);
    exists = true;
    isDirectory = stat.isDirectory();
    realPath = await fsp.realpath(resolvedPath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
    if (mustExist) {
      const notFound = new Error(`Target path does not exist: '${resolvedPath}'`);
      notFound.code = 'PATH_NOT_FOUND';
      throw notFound;
    }

    // Walk up to nearest existing ancestor and verify its realpath doesn't escape via symlink/junction
    let ancestor = path.dirname(resolvedPath);
    let suffixParts = [path.basename(resolvedPath)];
    while (ancestor && ancestor !== path.dirname(ancestor)) {
      if (fs.existsSync(ancestor)) {
        const realAncestor = await fsp.realpath(ancestor);
        const ancestorBlacklist = isBlacklistedPath(realAncestor);
        if (ancestorBlacklist) {
          const blkErr = new Error(ancestorBlacklist);
          blkErr.code = 'PATH_BLACKLISTED';
          throw blkErr;
        }
        if (!folderInfo.roots.some(r => isInsideRoot(realAncestor, r))) {
          const escErr = new Error(`Symlink or junction escape blocked at ancestor '${ancestor}'.`);
          escErr.code = 'SYMLINK_ESCAPE_BLOCKED';
          throw escErr;
        }
        realPath = path.join(realAncestor, ...suffixParts.reverse());
        break;
      }
      suffixParts.push(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
    }
  }

  // Re-verify final realPath against blacklist and allowed roots
  const realBlacklist = isBlacklistedPath(realPath);
  if (realBlacklist) {
    const err = new Error(realBlacklist);
    err.code = 'PATH_BLACKLISTED';
    throw err;
  }
  if (!folderInfo.roots.some(r => isInsideRoot(realPath, r))) {
    const err = new Error(`Symlink or junction target '${realPath}' escapes allowed directories.`);
    err.code = 'SYMLINK_ESCAPE_BLOCKED';
    throw err;
  }

  return {
    resolvedPath,
    realPath,
    exists,
    isDirectory,
    rootMatched: matchedRoot
  };
}

