import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Data directory resides in server/data/
const dataDir = path.resolve(__dirname, '../../data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'ruan_auth.db');

/**
 * Singleton SQLite database connection for Ruan AI authentication and user profiles.
 * Configured with Write-Ahead Logging (WAL) for high-performance concurrent reads/writes
 * and strict foreign key integrity.
 */
let dbInstance = null;

export function getDatabase() {
  if (!dbInstance) {
    dbInstance = new Database(dbPath);

    // Performance & integrity pragmas
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('foreign_keys = ON');
    dbInstance.pragma('synchronous = NORMAL');

    initializeSchema(dbInstance);
  }
  return dbInstance;
}

/**
 * Initializes the database schema with parameterized tables and indices.
 * 
 * @param {import('better-sqlite3').Database} db 
 */
function initializeSchema(db) {
  // Users table storing canonical Google identities
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      google_sub TEXT UNIQUE NOT NULL,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      picture TEXT,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS user_integrations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'connected',
      account_label TEXT,
      scopes_json TEXT,
      encrypted_credentials TEXT NOT NULL,
      metadata_json TEXT,
      expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(user_id, provider),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_user_integrations_user_provider ON user_integrations(user_id, provider);

    CREATE TABLE IF NOT EXISTS action_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      conversation_id TEXT,
      request_id TEXT,
      tool_name TEXT NOT NULL,
      server_name TEXT NOT NULL DEFAULT 'ruan-local',
      tier INTEGER NOT NULL,
      summary TEXT NOT NULL,
      args_json TEXT NOT NULL,
      resolved_targets_json TEXT,
      pending_plan_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      decided_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_action_requests_user_status ON action_requests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_action_requests_expires ON action_requests(expires_at);

    CREATE TABLE IF NOT EXISTS action_audit_log (
      id TEXT PRIMARY KEY,
      action_request_id TEXT,
      user_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      tier INTEGER NOT NULL,
      args_json TEXT,
      result_json TEXT,
      status TEXT NOT NULL,
      error_message TEXT,
      duration_ms INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_action_audit_user_created ON action_audit_log(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS tool_permissions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      decision TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      UNIQUE(user_id, scope_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tool_permissions_user_scope ON tool_permissions(user_id, scope_key);
  `);
}

export function closeDatabase() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
