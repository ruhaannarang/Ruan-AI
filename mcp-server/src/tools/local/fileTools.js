import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveKnownFolders, validateSafePath } from './pathGuard.js';
import { emitToolStep } from '../../toolHelpers.js';

const execFileAsync = promisify(execFile);

const SKIP_SEARCH_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  '$recycle.bin',
  'system volume information'
]);

/**
 * Lists files and subdirectories inside an allowed directory.
 */
export async function listDirectory({ path: dirPath, includeHidden = false, limit = 100 } = {}) {
  const safe = await validateSafePath(dirPath, { mustExist: true });
  if (!safe.isDirectory) {
    throw new Error(`'${safe.resolvedPath}' is a file, not a directory.`);
  }

  await emitToolStep(`Scanning directory "${safe.realPath}"...`);
  const entries = await fsp.readdir(safe.realPath, { withFileTypes: true });
  const items = [];
  const cap = Math.max(1, Math.min(Number(limit) || 100, 300));

  for (const entry of entries) {
    if (!includeHidden && entry.name.startsWith('.')) continue;
    if (items.length >= cap) break;

    const fullPath = path.join(safe.realPath, entry.name);
    let sizeBytes = null;
    let modifiedAt = null;
    try {
      const st = await fsp.stat(fullPath);
      sizeBytes = entry.isDirectory() ? null : st.size;
      modifiedAt = st.mtime.toISOString();
    } catch {
      // Skip stat errors on transient files
    }

    items.push({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file',
      path: fullPath,
      sizeBytes,
      modifiedAt
    });
  }

  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    directory: safe.realPath,
    totalReturned: items.length,
    truncated: entries.length > cap,
    items
  };
}

/**
 * Searches for files or folders matching a query inside an allowed directory or all known user folders.
 */
export async function searchFiles({ query, directory, maxResults = 25, maxDepth = 4 } = {}) {
  if (!query || typeof query !== 'string' || !query.trim()) {
    throw new Error('Search query is required');
  }

  const needle = query.trim().toLowerCase();
  const limit = Math.max(1, Math.min(Number(maxResults) || 25, 100));
  const depthLimit = Math.max(1, Math.min(Number(maxDepth) || 4, 6));

  let searchRoots = [];
  if (directory && directory.trim()) {
    const safe = await validateSafePath(directory, { mustExist: true });
    if (!safe.isDirectory) {
      throw new Error(`Search root '${safe.resolvedPath}' is not a directory.`);
    }
    searchRoots = [safe.realPath];
  } else {
    const folders = await resolveKnownFolders();
    searchRoots = folders.roots;
  }

  const matches = [];
  const seenPaths = new Set();

  for (const root of searchRoots) {
    if (matches.length >= limit) break;
    const queue = [{ dir: root, depth: 0 }];

    while (queue.length > 0 && matches.length < limit) {
      const { dir, depth } = queue.shift();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (matches.length >= limit) break;
        const lowerName = entry.name.toLowerCase();
        if (lowerName.startsWith('.') || SKIP_SEARCH_DIRS.has(lowerName)) continue;

        const fullPath = path.join(dir, entry.name);
        if (lowerName.includes(needle)) {
          const normKey = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
          if (!seenPaths.has(normKey)) {
            seenPaths.add(normKey);
            let sizeBytes = null;
            let modifiedAt = null;
            try {
              const st = await fsp.stat(fullPath);
              sizeBytes = entry.isDirectory() ? null : st.size;
              modifiedAt = st.mtime.toISOString();
            } catch {}
            matches.push({
              name: entry.name,
              type: entry.isDirectory() ? 'directory' : 'file',
              path: fullPath,
              sizeBytes,
              modifiedAt
            });
          }
        }

        if (entry.isDirectory() && !entry.isSymbolicLink() && depth < depthLimit) {
          queue.push({ dir: fullPath, depth: depth + 1 });
        }
      }
    }
  }

  return {
    query: query.trim(),
    searchedRoots: searchRoots,
    totalMatches: matches.length,
    matches
  };
}

/**
 * Retrieves safe metadata for a file or directory.
 */
export async function getFileInfo({ path: targetPath } = {}) {
  const safe = await validateSafePath(targetPath, { mustExist: true });
  const stat = await fsp.stat(safe.realPath);

  return {
    name: path.basename(safe.realPath),
    path: safe.realPath,
    type: stat.isDirectory() ? 'directory' : 'file',
    sizeBytes: stat.size,
    createdAt: stat.birthtime.toISOString(),
    modifiedAt: stat.mtime.toISOString()
  };
}

/**
 * Resolves exact source and destination paths for copy/move previews before approval.
 */
export async function previewTransferPaths({ source, destination }) {
  await emitToolStep('Resolving Windows Known Folders and verifying safe paths...');
  const safeSrc = await validateSafePath(source, { mustExist: true });
  const safeDest = await validateSafePath(destination, { mustExist: false });

  let finalDestPath = safeDest.realPath;
  let destinationExists = safeDest.exists;

  if (safeDest.exists && safeDest.isDirectory) {
    finalDestPath = path.join(safeDest.realPath, path.basename(safeSrc.realPath));
    const verifiedTarget = await validateSafePath(finalDestPath, { mustExist: false });
    finalDestPath = verifiedTarget.realPath;
    destinationExists = verifiedTarget.exists;
  }

  return {
    sourcePath: safeSrc.realPath,
    sourceIsDirectory: safeSrc.isDirectory,
    destinationPath: finalDestPath,
    destinationExists
  };
}

/**
 * Creates a directory inside an allowed user root.
 */
export async function createDirectory({ path: dirPath } = {}) {
  const safe = await validateSafePath(dirPath, { mustExist: false });
  if (safe.exists) {
    if (safe.isDirectory) {
      return { created: false, alreadyExists: true, path: safe.realPath };
    }
    throw new Error(`A file already exists at '${safe.realPath}'.`);
  }

  await fsp.mkdir(safe.realPath, { recursive: true });
  return { created: true, path: safe.realPath };
}

/**
 * Copies a file or folder safely inside allowed user directories.
 */
export async function copyFileOrFolder({ source, destination, overwrite = false } = {}) {
  const { sourcePath, sourceIsDirectory, destinationPath, destinationExists } =
    await previewTransferPaths({ source, destination });

  if (sourcePath.toLowerCase() === destinationPath.toLowerCase()) {
    throw new Error('Source and destination paths are identical.');
  }

  if (destinationExists && !overwrite) {
    const err = new Error(`Destination already exists: '${destinationPath}'. Enable overwrite confirmation to replace it.`);
    err.code = 'DESTINATION_EXISTS';
    throw err;
  }

  await emitToolStep(`Preparing destination directory "${path.dirname(destinationPath)}"...`);
  await fsp.mkdir(path.dirname(destinationPath), { recursive: true });

  if (sourceIsDirectory) {
    await emitToolStep(`Copying folder to "${destinationPath}"...`);
    await fsp.cp(sourcePath, destinationPath, {
      recursive: true,
      force: Boolean(overwrite),
      errorOnExist: !overwrite
    });
  } else {
    await emitToolStep(`Copying file to "${destinationPath}"...`);
    const flags = overwrite ? 0 : fsp.constants.COPYFILE_EXCL;
    await fsp.copyFile(sourcePath, destinationPath, flags);
  }

  return {
    operation: 'copy',
    source: sourcePath,
    destination: destinationPath,
    type: sourceIsDirectory ? 'directory' : 'file',
    overwrote: destinationExists
  };
}

/**
 * Moves a file or folder safely inside allowed user directories.
 */
export async function moveFileOrFolder({ source, destination, overwrite = false } = {}) {
  const { sourcePath, sourceIsDirectory, destinationPath, destinationExists } =
    await previewTransferPaths({ source, destination });

  if (sourcePath.toLowerCase() === destinationPath.toLowerCase()) {
    throw new Error('Source and destination paths are identical.');
  }

  if (destinationExists && !overwrite) {
    const err = new Error(`Destination already exists: '${destinationPath}'. Enable overwrite confirmation to replace it.`);
    err.code = 'DESTINATION_EXISTS';
    throw err;
  }

  await emitToolStep(`Preparing destination directory "${path.dirname(destinationPath)}"...`);
  await fsp.mkdir(path.dirname(destinationPath), { recursive: true });

  await emitToolStep(`Moving ${sourceIsDirectory ? 'folder' : 'file'} to "${destinationPath}"...`);
  try {
    if (destinationExists && overwrite) {
      await fsp.rm(destinationPath, { recursive: true, force: true });
    }
    await fsp.rename(sourcePath, destinationPath);
  } catch (err) {
    if (err.code === 'EXDEV') {
      if (sourceIsDirectory) {
        await fsp.cp(sourcePath, destinationPath, { recursive: true, force: Boolean(overwrite) });
        await fsp.rm(sourcePath, { recursive: true, force: true });
      } else {
        await fsp.copyFile(sourcePath, destinationPath);
        await fsp.unlink(sourcePath);
      }
    } else {
      throw err;
    }
  }

  return {
    operation: 'move',
    source: sourcePath,
    destination: destinationPath,
    type: sourceIsDirectory ? 'directory' : 'file',
    overwrote: destinationExists
  };
}

/**
 * Renames a file or directory inside the same parent directory.
 */
export async function renameFileOrFolder({ path: targetPath, newName, overwrite = false } = {}) {
  if (!newName || typeof newName !== 'string' || !newName.trim()) {
    throw new Error('A new filename is required');
  }
  const cleanName = newName.trim();
  if (cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
    throw new Error('newName must be a filename only, without directory separators.');
  }

  const safeSrc = await validateSafePath(targetPath, { mustExist: true });
  const targetDest = path.join(path.dirname(safeSrc.realPath), cleanName);
  const safeDest = await validateSafePath(targetDest, { mustExist: false });

  if (safeDest.exists && !overwrite) {
    const err = new Error(`Cannot rename: '${safeDest.realPath}' already exists.`);
    err.code = 'DESTINATION_EXISTS';
    throw err;
  }

  if (safeDest.exists && overwrite) {
    await fsp.rm(safeDest.realPath, { recursive: true, force: true });
  }

  await emitToolStep(`Renaming item to "${newName.trim()}"...`);
  await fsp.rename(safeSrc.realPath, safeDest.realPath);

  return {
    operation: 'rename',
    previousPath: safeSrc.realPath,
    newPath: safeDest.realPath
  };
}

/**
 * Moves a file or directory to the Windows Recycle Bin (recoverable, never hard-deletes).
 */
export async function trashFileOrFolder({ path: targetPath } = {}) {
  const safe = await validateSafePath(targetPath, { mustExist: true });

  if (process.platform !== 'win32') {
    throw new Error('Recycle Bin trash operation is currently implemented for Windows hosts only.');
  }

  const psScript = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    '$p = $env:RUAN_TRASH_TARGET',
    'if (Test-Path -LiteralPath $p -PathType Container) {',
    '  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, "OnlyErrorDialogs", "SendToRecycleBin")',
    '} else {',
    '  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, "OnlyErrorDialogs", "SendToRecycleBin")',
    '}'
  ].join('; ');

  await emitToolStep('Writing PowerShell Recycle Bin script (FileSystem.Delete)...');
  await emitToolStep(`Sending "${safe.realPath}" safely to Windows Recycle Bin...`);
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      timeout: 15000,
      windowsHide: true,
      env: { ...process.env, RUAN_TRASH_TARGET: safe.realPath }
    }
  );

  return {
    operation: 'trash',
    trashedPath: safe.realPath,
    recoverable: true,
    destination: 'Windows Recycle Bin'
  };
}

