import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_DB_PATH = 'data/chat.db';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_conversations_device_updated
    ON conversations (device_id, updated_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (conversation_id, sequence)
  );

  CREATE INDEX IF NOT EXISTS idx_messages_conversation_sequence
    ON messages (conversation_id, sequence);
`;

export function resolveDatabasePath(rawPath) {
  if (typeof rawPath !== 'string') return DEFAULT_DB_PATH;
  const trimmed = rawPath.trim();
  return trimmed || DEFAULT_DB_PATH;
}

/**
 * Opens SQLite, enables foreign keys/busy timeout/WAL for files, and creates
 * the schema idempotently. Throws if the database cannot be opened or
 * initialized.
 */
export function openDatabase(dbPath) {
  const isMemory = dbPath === ':memory:';
  const resolvedPath = isMemory ? dbPath : path.resolve(dbPath);

  if (!isMemory) {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    if (!isMemory) {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec(SCHEMA_SQL);
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the original initialization error.
    }
    throw error;
  }

  return db;
}
