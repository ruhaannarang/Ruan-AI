import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { emitToolStep } from '../../toolHelpers.js';

const execFileAsync = promisify(execFile);

const BUILTIN_APPS = [
  { name: 'Calculator', aliases: ['calc', 'calculator'], kind: 'exe', target: 'calc.exe' },
  { name: 'Notepad', aliases: ['notepad', 'notes'], kind: 'exe', target: 'notepad.exe' },
  { name: 'Paint', aliases: ['paint', 'mspaint'], kind: 'exe', target: 'mspaint.exe' },
  { name: 'File Explorer', aliases: ['explorer', 'file explorer', 'files'], kind: 'exe', target: 'explorer.exe' },
  { name: 'Task Manager', aliases: ['task manager', 'taskmgr'], kind: 'exe', target: 'taskmgr.exe' },
  { name: 'Command Prompt', aliases: ['cmd', 'command prompt'], kind: 'exe', target: 'cmd.exe' },
  { name: 'Windows Terminal', aliases: ['terminal', 'windows terminal', 'wt'], kind: 'exe', target: 'wt.exe' },
  { name: 'Settings', aliases: ['settings', 'windows settings'], kind: 'uri', target: 'ms-settings:' },
  { name: 'Snipping Tool', aliases: ['snipping tool', 'screenshot'], kind: 'exe', target: 'SnippingTool.exe' }
];

let cachedAppIndex = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 10 * 60 * 1000;

async function scanShortcuts(dir, results, depth = 0) {
  if (!dir || depth > 4) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await scanShortcuts(fullPath, results, depth + 1);
    } else if (entry.name.toLowerCase().endsWith('.lnk')) {
      const displayName = entry.name.slice(0, -4).trim();
      if (displayName && !/uninstall|readme|help|manual|website/i.test(displayName)) {
        results.push({
          name: displayName,
          aliases: [displayName.toLowerCase()],
          kind: 'lnk',
          target: fullPath
        });
      }
    }
  }
}

/**
 * Builds or returns a cached index of verified Windows apps (built-in, Start Menu shortcuts, UWP apps).
 */
export async function getAppIndex({ refresh = false } = {}) {
  const now = Date.now();
  if (!refresh && cachedAppIndex && now - cacheTimestamp < CACHE_TTL_MS) {
    return cachedAppIndex;
  }

  const index = [...BUILTIN_APPS];
  const seen = new Set(index.map(a => a.name.toLowerCase()));

  if (process.platform === 'win32') {
    const startMenuDirs = [
      process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : null,
      process.env.ProgramData ? path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : null
    ].filter(Boolean);

    const shortcuts = [];
    for (const dir of startMenuDirs) {
      await scanShortcuts(dir, shortcuts);
    }
    for (const sc of shortcuts) {
      const key = sc.name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        index.push(sc);
      }
    }

    try {
      await emitToolStep('Executing PowerShell Get-StartApps script to index installed apps...');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress'],
        { timeout: 6000, windowsHide: true }
      );

      if (stdout && stdout.trim()) {
        const parsed = JSON.parse(stdout.trim());
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const name = String(item?.Name || '').trim();
          const appId = String(item?.AppID || '').trim();
          if (!name || !appId) continue;
          if (/uninstall|help|readme/i.test(name)) continue;

          const key = name.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            index.push({
              name,
              aliases: [key],
              kind: 'uwp',
              target: appId
            });
          }
        }
      }
    } catch {
      // Proceed with built-in + Start Menu index
    }
  }

  cachedAppIndex = index;
  cacheTimestamp = now;
  return index;
}

/**
 * Scores and matches an app name against the verified Windows application index.
 */
export async function resolveInstalledApp(query) {
  if (!query || typeof query !== 'string' || !query.trim()) {
    throw new Error('Application name is required');
  }

  const q = query.trim().toLowerCase();
  const index = await getAppIndex();

  const scored = [];
  for (const app of index) {
    const nameLower = app.name.toLowerCase();
    const aliases = app.aliases || [nameLower];
    let score = 0;

    if (nameLower === q || aliases.includes(q)) {
      score = 100;
    } else if (nameLower.startsWith(q) || aliases.some(a => a.startsWith(q))) {
      score = 80;
    } else if (nameLower.split(/\s+/).some(w => w === q)) {
      score = 70;
    } else if (nameLower.includes(q)) {
      score = 50;
    } else if (q.includes(nameLower) && nameLower.length >= 3) {
      score = 45;
    }

    if (score > 0) {
      scored.push({ ...app, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  return {
    bestMatch: scored[0] || null,
    alternatives: scored.slice(0, 6).map(({ name, kind, score }) => ({ name, kind, score }))
  };
}

/**
 * Lists installed/indexed applications optionally filtered by query.
 */
export async function listInstalledApps({ query = '', refresh = false, limit = 40 } = {}) {
  const index = await getAppIndex({ refresh });
  const q = String(query || '').trim().toLowerCase();
  const filtered = q
    ? index.filter(a => a.name.toLowerCase().includes(q) || (a.aliases || []).some(al => al.includes(q)))
    : index;

  const cap = Math.max(1, Math.min(Number(limit) || 40, 100));
  return {
    totalIndexed: index.length,
    matchedCount: filtered.length,
    apps: filtered.slice(0, cap).map(({ name, kind }) => ({ name, kind }))
  };
}

/**
 * Launches a verified application from the Start Menu / UWP / built-in catalog without invoking shell strings.
 */
export async function launchVerifiedApp({ appName } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Application launching is currently supported on Windows hosts only.');
  }

  await emitToolStep(`Matching "${appName}" against verified Windows app index...`);
  const { bestMatch, alternatives } = await resolveInstalledApp(appName);
  if (!bestMatch) {
    const err = new Error(`Could not find an installed application matching '${appName}'.`);
    err.code = 'APP_NOT_FOUND';
    throw err;
  }

  let command;
  let args;
  if (bestMatch.kind === 'exe') {
    command = bestMatch.target;
    args = [];
  } else if (bestMatch.kind === 'lnk') {
    command = 'explorer.exe';
    args = [bestMatch.target];
  } else if (bestMatch.kind === 'uwp') {
    command = 'explorer.exe';
    args = [`shell:AppsFolder\\${bestMatch.target}`];
  } else if (bestMatch.kind === 'uri') {
    command = 'explorer.exe';
    args = [bestMatch.target];
  } else {
    throw new Error(`Unsupported application launch type '${bestMatch.kind}'`);
  }

  await emitToolStep(`Launching "${bestMatch.name}" on Windows...`);
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: false
  });
  child.unref();

  return {
    launched: true,
    appName: bestMatch.name,
    kind: bestMatch.kind,
    alternatives: alternatives.slice(1, 4)
  };
}

/**
 * Safely opens an http/https URL in the user's default browser.
 */
export async function openSafeUrl({ url } = {}) {
  if (!url || typeof url !== 'string') {
    throw new Error('A valid http/https URL is required');
  }

  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error(`Invalid URL: '${url}'`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked unsafe URL protocol '${parsed.protocol}'. Only http and https are allowed.`);
  }

  if (process.platform !== 'win32') {
    throw new Error('URL launching is currently supported on Windows hosts only.');
  }

  await emitToolStep(`Opening URL in default browser (${parsed.hostname})...`);
  const child = spawn('explorer.exe', [parsed.href], {
    detached: true,
    stdio: 'ignore',
    shell: false
  });
  child.unref();

  return {
    opened: true,
    url: parsed.href
  };
}

