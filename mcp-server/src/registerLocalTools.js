import { z } from 'zod';
import { okToolResult, errToolResult, enableToolProgressContext } from './toolHelpers.js';
import { resolveKnownFolders } from './tools/local/pathGuard.js';
import {
  listDirectory,
  searchFiles,
  getFileInfo,
  createDirectory,
  copyFileOrFolder,
  moveFileOrFolder,
  renameFileOrFolder,
  trashFileOrFolder,
  previewTransferPaths
} from './tools/local/fileTools.js';
import {
  listInstalledApps,
  launchVerifiedApp,
  openSafeUrl,
  resolveInstalledApp
} from './tools/local/appLauncherTool.js';
import {
  getSystemStatus,
  setWindowsRadio,
  setSystemVolume,
  setScreenBrightness,
  controlMediaPlayback,
  setWindowsTheme,
  openWindowsSettings,
  triggerSystemPower
} from './tools/local/systemControlTool.js';

/**
 * Registers all local Windows computer interaction tools onto the McpServer instance.
 */
export function registerLocalTools(server) {
  enableToolProgressContext(server);
  // ---------------- FILESYSTEM TOOLS ----------------

  server.registerTool(
    'get_allowed_folders',
    {
      title: 'Get Allowed User Folders',
      description: 'Lists the user directories (Desktop, Documents, Downloads, Pictures, Music, Videos, etc.) accessible on this machine.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 0, category: 'files', requiresApproval: false }
    },
    async () => {
      try {
        const info = await resolveKnownFolders();
        return okToolResult(info);
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'list_directory',
    {
      title: 'List Directory Contents',
      description: 'Lists files and subdirectories inside an allowed user directory (e.g., "Desktop", "Downloads", "Documents/Projects").',
      inputSchema: {
        path: z.string().min(1).describe('Directory path or folder alias like "Desktop", "Downloads", "Documents"'),
        includeHidden: z.boolean().optional().default(false).describe('Include hidden dotfiles'),
        limit: z.number().int().min(1).max(300).optional().default(100)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'files', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await listDirectory(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'search_files',
    {
      title: 'Search User Files',
      description: 'Searches for files or folders by name across allowed user directories (Desktop, Documents, Downloads, etc.) or inside a specific directory.',
      inputSchema: {
        query: z.string().min(1).describe('Filename or partial name to match (case-insensitive)'),
        directory: z.string().optional().describe('Optional folder alias or path to limit search, e.g., "Downloads"'),
        maxResults: z.number().int().min(1).max(100).optional().default(25)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'files', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await searchFiles(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'get_file_info',
    {
      title: 'Get File Info',
      description: 'Inspects metadata (size, type, modified timestamp, resolved path) for a file or folder.',
      inputSchema: {
        path: z.string().min(1).describe('Path or folder alias/filename, e.g., "Downloads/report.pdf"')
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'files', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await getFileInfo(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'preview_transfer_paths',
    {
      title: 'Preview Copy/Move Paths',
      description: 'Resolves exact source and destination paths and checks for destination collisions before copying or moving.',
      inputSchema: {
        source: z.string().min(1),
        destination: z.string().min(1)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'files', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await previewTransferPaths(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'create_directory',
    {
      title: 'Create Directory',
      description: 'Creates a new folder inside an allowed user directory.',
      inputSchema: {
        path: z.string().min(1).describe('Target folder path, e.g., "Desktop/Invoices"')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'files', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await createDirectory(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'copy_file',
    {
      title: 'Copy File or Folder',
      description: 'Copies a file or folder from source to destination within allowed user directories.',
      inputSchema: {
        source: z.string().min(1).describe('Source file or folder path (e.g., "Downloads/resume.pdf")'),
        destination: z.string().min(1).describe('Destination file or folder path (e.g., "Desktop" or "Desktop/resume.pdf")'),
        overwrite: z.boolean().optional().default(false).describe('Whether to overwrite if destination already exists')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'files', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await copyFileOrFolder(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'move_file',
    {
      title: 'Move File or Folder',
      description: 'Moves a file or folder from source to destination within allowed user directories.',
      inputSchema: {
        source: z.string().min(1).describe('Source path (e.g., "Downloads/invoice.pdf")'),
        destination: z.string().min(1).describe('Destination directory or file path (e.g., "Documents/Invoices")'),
        overwrite: z.boolean().optional().default(false)
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 2, category: 'files', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await moveFileOrFolder(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'rename_file',
    {
      title: 'Rename File or Folder',
      description: 'Renames a file or folder in place within its parent directory.',
      inputSchema: {
        path: z.string().min(1).describe('Existing file or folder path'),
        newName: z.string().min(1).describe('New filename only (no slashes)'),
        overwrite: z.boolean().optional().default(false)
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'files', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await renameFileOrFolder(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'trash_file',
    {
      title: 'Move File to Recycle Bin',
      description: 'Moves a file or folder to the Windows Recycle Bin (recoverable, never permanent deletion).',
      inputSchema: {
        path: z.string().min(1).describe('Path to move to Recycle Bin')
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 3, category: 'files', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await trashFileOrFolder(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- APP LAUNCHER TOOLS ----------------

  server.registerTool(
    'list_installed_apps',
    {
      title: 'List Installed Windows Apps',
      description: 'Lists or searches installed Windows applications (Start Menu shortcuts, UWP apps, built-in utilities).',
      inputSchema: {
        query: z.string().optional().default('').describe('Optional search term like "chrome", "code", "spotify"'),
        limit: z.number().int().min(1).max(100).optional().default(30)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'apps', requiresApproval: false }
    },
    async (args) => {
      try {
        return okToolResult(await listInstalledApps(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'resolve_app',
    {
      title: 'Resolve Application Match',
      description: 'Finds the best matching installed Windows application before launching.',
      inputSchema: {
        appName: z.string().min(1)
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 1, category: 'apps', requiresApproval: false }
    },
    async ({ appName }) => {
      try {
        return okToolResult(await resolveInstalledApp(appName));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'launch_app',
    {
      title: 'Launch Windows Application',
      description: 'Opens an installed Windows application (e.g., Chrome, VS Code, Calculator, Notepad, Spotify, File Explorer).',
      inputSchema: {
        appName: z.string().min(1).describe('Name of the application to open')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'apps', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await launchVerifiedApp(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'open_url',
    {
      title: 'Open URL in Browser',
      description: 'Opens a safe http/https web URL in the default browser.',
      inputSchema: {
        url: z.string().min(1).describe('The https:// or http:// URL to open')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'apps', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await openSafeUrl(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  // ---------------- WINDOWS SYSTEM CONTROL TOOLS ----------------

  server.registerTool(
    'get_system_status',
    {
      title: 'Get System & Radio Status',
      description: 'Reads battery level, Wi-Fi & Bluetooth radio states, connected Wi-Fi SSID, RAM usage, brightness, and dark/light theme.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
      _meta: { tier: 0, category: 'system', requiresApproval: false }
    },
    async () => {
      try {
        return okToolResult(await getSystemStatus());
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'set_wifi',
    {
      title: 'Toggle or Set Wi-Fi',
      description: 'Turns Windows Wi-Fi on, off, or toggles it using standard-user Windows radio APIs.',
      inputSchema: {
        action: z.enum(['on', 'off', 'toggle']).default('toggle')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async ({ action }) => {
      try {
        return okToolResult(await setWindowsRadio({ kind: 'wifi', action }));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'set_bluetooth',
    {
      title: 'Toggle or Set Bluetooth',
      description: 'Turns Windows Bluetooth on, off, or toggles it using standard-user Windows radio APIs.',
      inputSchema: {
        action: z.enum(['on', 'off', 'toggle']).default('toggle')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async ({ action }) => {
      try {
        return okToolResult(await setWindowsRadio({ kind: 'bluetooth', action }));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'set_volume',
    {
      title: 'Control System Volume',
      description: 'Sets master audio volume (0-100), steps volume up/down, or mutes/unmutes audio.',
      inputSchema: {
        action: z.enum(['set', 'up', 'down', 'mute', 'unmute']).default('set'),
        level: z.number().int().min(0).max(100).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await setSystemVolume(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'set_brightness',
    {
      title: 'Control Screen Brightness',
      description: 'Sets or adjusts laptop display brightness (0-100).',
      inputSchema: {
        action: z.enum(['set', 'up', 'down']).default('set'),
        level: z.number().int().min(0).max(100).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await setScreenBrightness(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'control_media',
    {
      title: 'Control Media Playback',
      description: 'Sends media playback commands (play/pause, next track, previous track, stop).',
      inputSchema: {
        action: z.enum(['play_pause', 'next', 'previous', 'stop']).default('play_pause')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await controlMediaPlayback(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'set_theme',
    {
      title: 'Switch Windows Theme',
      description: 'Switches Windows 11 between Dark mode and Light mode.',
      inputSchema: {
        mode: z.enum(['dark', 'light'])
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await setWindowsTheme(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'open_windows_settings',
    {
      title: 'Open Windows Settings Page',
      description: 'Opens a specific Windows Settings page (wifi, bluetooth, display, sound, apps, privacy, battery, main).',
      inputSchema: {
        page: z.enum(['main', 'wifi', 'bluetooth', 'display', 'sound', 'apps', 'privacy', 'battery']).default('main')
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { tier: 2, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await openWindowsSettings(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );

  server.registerTool(
    'system_power',
    {
      title: 'Lock or Sleep Workstation',
      description: 'Locks the Windows workstation or puts it to sleep.',
      inputSchema: {
        action: z.enum(['lock', 'sleep'])
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: { tier: 3, category: 'system', requiresApproval: true }
    },
    async (args) => {
      try {
        return okToolResult(await triggerSystemPower(args));
      } catch (err) {
        return errToolResult(err);
      }
    }
  );
}

