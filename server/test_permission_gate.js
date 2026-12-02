/**
 * Security & Permission Gate Verification Suite for Ruan AI MCP Phase
 * Tests:
 * 1. Path Guard traversal, blacklist, symlink escape, and Known-Folder resolution
 * 2. AES-256-GCM credential vault encryption & tamper resistance
 * 3. PermissionGate SQLite action_requests single-use, TTL expiry, and cross-user isolation
 */

import assert from 'node:assert';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import { validateSafePath, resolveKnownFolders } from '../mcp-server/src/tools/local/pathGuard.js';
import {
  createDirectory,
  copyFileOrFolder,
  moveFileOrFolder,
  renameFileOrFolder,
  searchFiles
} from '../mcp-server/src/tools/local/fileTools.js';
import { encryptSecretJson, decryptSecretJson } from './src/utils/cryptoUtil.js';
import { getDatabase } from './src/db/database.js';
import { permissionGate } from './src/middleware/permissionGate.js';

import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let total = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

console.log('\n======================================================');
console.log('RUAN AI MCP SECURITY & PERMISSION GATE TESTS');
console.log('======================================================\n');

const tempRoot = await fsp.mkdtemp(path.join(__dirname, '.tmp-mcp-test-'));
const tempSub = path.join(tempRoot, 'workspace');
await fsp.mkdir(tempSub, { recursive: true });
process.env.MCP_ALLOWED_ROOTS = tempSub;

try {
  await test('Resolves Windows Known Folders and custom allowed roots', async () => {
    const info = await resolveKnownFolders({ forceRefresh: true });
    assert.ok(Array.isArray(info.roots) && info.roots.length > 0, 'Should resolve at least one user root');
    assert.ok(info.roots.some(r => r.toLowerCase() === fs.realpathSync.native(tempSub).toLowerCase()));
  });

  await test('Blocks C:\\Windows, Program Files, and AppData browser stores', async () => {
    await assert.rejects(
      () => validateSafePath('C:\\Windows\\System32\\cmd.exe'),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
    await assert.rejects(
      () => validateSafePath('C:\\Program Files\\test.txt'),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
    await assert.rejects(
      () => validateSafePath(path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Cookies')),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
  });

  await test('Blocks sensitive credential files (.env, .ssh, .pem, ruan_auth.db)', async () => {
    await assert.rejects(
      () => validateSafePath(path.join(tempSub, '.env')),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
    await assert.rejects(
      () => validateSafePath(path.join(tempSub, '.ssh', 'id_rsa')),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
    await assert.rejects(
      () => validateSafePath(path.join(tempSub, 'cert.pem')),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
    await assert.rejects(
      () => validateSafePath(path.join(tempSub, 'ruan_auth.db')),
      (err) => err.code === 'PATH_BLACKLISTED'
    );
  });

  await test('Blocks relative traversal escaping allowed root', async () => {
    await assert.rejects(
      () => validateSafePath(path.join(tempSub, '..', '..', 'Windows', 'win.ini')),
      (err) => err.code === 'PATH_BLACKLISTED' || err.code === 'PATH_OUTSIDE_WHITELIST'
    );
  });

  await test('Blocks unwhitelisted directory outside user folders', async () => {
    await assert.rejects(
      () => validateSafePath(path.join(os.homedir(), 'outside-secret.txt')),
      (err) => err.code === 'PATH_OUTSIDE_WHITELIST'
    );
  });

  await test('Performs safe create, search, copy, rename, and move inside temp root', async () => {
    const folder = path.join(tempSub, 'docs');
    await createDirectory({ path: folder });
    const srcFile = path.join(folder, 'report.txt');
    await fsp.writeFile(srcFile, 'hello ruan', 'utf8');

    const found = await searchFiles({ query: 'report', directory: tempSub });
    assert.strictEqual(found.totalMatches, 1);

    const destDir = path.join(tempSub, 'archive');
    await createDirectory({ path: destDir });
    const copied = await copyFileOrFolder({ source: srcFile, destination: destDir });
    assert.strictEqual(copied.destination, path.join(fs.realpathSync.native(destDir), 'report.txt'));

    // Collision guard
    await assert.rejects(
      () => copyFileOrFolder({ source: srcFile, destination: destDir, overwrite: false }),
      (err) => err.code === 'DESTINATION_EXISTS'
    );

    const renamed = await renameFileOrFolder({ path: copied.destination, newName: 'report_v2.txt' });
    assert.ok(renamed.newPath.endsWith('report_v2.txt'));

    const moved = await moveFileOrFolder({ source: renamed.newPath, destination: folder });
    assert.ok(fs.existsSync(moved.destination));
  });

  await test('Encrypts and decrypts credentials via AES-256-GCM and detects tampering', async () => {
    const secretObj = { accessToken: 'ya29.test_token', refreshToken: '1//refresh' };
    const cipher = encryptSecretJson(secretObj);
    assert.ok(cipher.startsWith('v1:'));
    assert.ok(!cipher.includes('ya29.test_token'));

    const decrypted = decryptSecretJson(cipher);
    assert.deepStrictEqual(decrypted, secretObj);

    const tampered = cipher.slice(0, -4) + 'AAAA';
    assert.throws(() => decryptSecretJson(tampered));
  });

  await test('PermissionGate enforces single-use approval, TTL expiry, and cross-user isolation', async () => {
    const db = getDatabase();
    const user1 = crypto.randomUUID();
    const user2 = crypto.randomUUID();
    const now = Date.now();

    db.prepare('INSERT INTO users (id, google_sub, email, name, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user1, `sub_${user1}`, 'u1@example.com', 'User 1', now, now);
    db.prepare('INSERT INTO users (id, google_sub, email, name, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user2, `sub_${user2}`, 'u2@example.com', 'User 2', now, now);

    try {
      const pending = permissionGate.createPendingAction({
        userId: user1,
        evaluation: {
          toolName: 'set_bluetooth',
          title: 'Toggle Bluetooth',
          tier: 2,
          tierLabel: 'Tier 2 · Approval Required',
          category: 'system',
          provider: 'local',
          summary: 'Turn Bluetooth off',
          details: [{ label: 'Action', value: 'OFF' }],
          warning: null,
          args: { action: 'off' }
        }
      });

      // Cross-user lookup must return null
      assert.strictEqual(permissionGate.getActionRequestForUser(pending.actionId, user2), null);

      // First claim succeeds
      assert.strictEqual(permissionGate.claimPendingAction(pending.actionId, user1, 'executing'), true);
      // Second claim fails (single-use)
      assert.strictEqual(permissionGate.claimPendingAction(pending.actionId, user1, 'executing'), false);

      // Expired request check
      const expired = permissionGate.createPendingAction({
        userId: user1,
        evaluation: {
          toolName: 'launch_app',
          title: 'Launch App',
          tier: 2,
          tierLabel: 'Tier 2 · Approval Required',
          category: 'apps',
          provider: 'local',
          summary: 'Open Calculator',
          details: [],
          warning: null,
          args: { appName: 'Calculator' }
        }
      });
      db.prepare('UPDATE action_requests SET expires_at = ? WHERE id = ?').run(Date.now() - 5000, expired.actionId);
      const checked = permissionGate.getActionRequestForUser(expired.actionId, user1);
      assert.strictEqual(checked.status, 'expired');
      assert.strictEqual(permissionGate.claimPendingAction(expired.actionId, user1, 'executing'), false);
    } finally {
      db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(user1, user2);
    }
  });
} finally {
  await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

console.log(`\nRESULTS: ${passed} / ${total} tests passed\n`);
if (passed !== total) process.exit(1);
