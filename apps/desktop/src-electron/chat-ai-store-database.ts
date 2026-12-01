import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import {
  parseChatAiMessageRecord,
  parseChatAiThreadRecord,
} from '../src/shell/shared/chat-ai-store-parsers.ts';
import type {
  ChatAiMessageRecord,
  ChatAiThreadBundle,
  ChatAiThreadRecord,
} from '../src/shell/shared/chat-ai-store-types.js';

const CHAT_AI_SCHEMA_VERSION = 3;

export function openChatAiDatabase(databasePath: string): DatabaseSync {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    initializeSchema(database);
    database.exec('PRAGMA journal_mode = WAL;');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function initializeSchema(database: DatabaseSync): void {
  const observedVersion = readSchemaVersion(database);
  if (hasApplicationSchema(database)) {
    requireExpectedSchemaVersion(observedVersion);
    validateSchema(database);
    validateSchemaVersionMeta(database);
    return;
  }
  if (observedVersion !== 0) {
    throw schemaVersionMismatch(observedVersion);
  }

  database.exec('BEGIN IMMEDIATE;');
  try {
    createSchema(database);
    validateSchema(database);
    database.prepare(`
      INSERT INTO ai_store_meta (key, value_json, updated_at_ms)
      VALUES ('schemaVersion', ?, 0)
    `).run(JSON.stringify({ version: CHAT_AI_SCHEMA_VERSION }));
    database.exec(`PRAGMA user_version = ${CHAT_AI_SCHEMA_VERSION};`);
    database.exec('COMMIT;');
  } catch (error) {
    database.exec('ROLLBACK;');
    throw error;
  }
}

function createSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS ai_threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      last_message_at_ms INTEGER,
      archived_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_ai_threads_updated ON ai_threads(updated_at_ms DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_threads_last_message ON ai_threads(last_message_at_ms DESC, id DESC);

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      content_text TEXT NOT NULL,
      content_json TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT,
      trace_id TEXT,
      parent_message_id TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_messages_thread_created
      ON ai_messages(thread_id, created_at_ms ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_ai_messages_thread_updated
      ON ai_messages(thread_id, updated_at_ms ASC, id ASC);

    CREATE TABLE IF NOT EXISTS ai_thread_drafts (
      account_key TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
      draft_text TEXT NOT NULL,
      draft_attachments_json TEXT,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY(account_key, thread_id)
    );

    CREATE TABLE IF NOT EXISTS ai_store_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
  `);
}

function validateSchema(database: DatabaseSync): void {
  requireTableColumns(database, 'ai_threads', [
    'id',
    'title',
    'created_at_ms',
    'updated_at_ms',
    'last_message_at_ms',
    'archived_at_ms',
  ]);
  rejectTableColumns(database, 'ai_threads', [
    'route_kind',
    'connector_id',
    'provider',
    'model_id',
    'route_binding_json',
  ]);
  requireTableColumns(database, 'ai_messages', [
    'id',
    'thread_id',
    'role',
    'status',
    'content_text',
    'content_json',
    'error_code',
    'error_message',
    'trace_id',
    'parent_message_id',
    'created_at_ms',
    'updated_at_ms',
  ]);
  requireTableColumns(database, 'ai_thread_drafts', [
    'account_key',
    'thread_id',
    'draft_text',
    'draft_attachments_json',
    'updated_at_ms',
  ]);
  requireTableColumns(database, 'ai_store_meta', [
    'key',
    'value_json',
    'updated_at_ms',
  ]);
}

function hasApplicationSchema(database: DatabaseSync): boolean {
  return Boolean(database.prepare(`
    SELECT 1 AS present
    FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%'
    LIMIT 1
  `).get());
}

function readSchemaVersion(database: DatabaseSync): number {
  const row = database.prepare('PRAGMA user_version').get();
  if (!row) throw new Error('CHAT_AI_SCHEMA_MISMATCH: user_version unavailable');
  return requiredDatabaseInteger(row, 'user_version');
}

function requireExpectedSchemaVersion(observedVersion: number): void {
  if (observedVersion !== CHAT_AI_SCHEMA_VERSION) {
    throw schemaVersionMismatch(observedVersion);
  }
}

function schemaVersionMismatch(observedVersion: number): Error {
  return new Error(
    `CHAT_AI_SCHEMA_MISMATCH: expected_version=${CHAT_AI_SCHEMA_VERSION}`
    + ` observed_version=${observedVersion}`
    + ' actionHint=delete_local_chat_ai_db_and_restart',
  );
}

function validateSchemaVersionMeta(database: DatabaseSync): void {
  const row = database.prepare(`
    SELECT value_json
    FROM ai_store_meta
    WHERE key = 'schemaVersion'
  `).get();
  if (!row) {
    throw new Error(
      'CHAT_AI_SCHEMA_MISMATCH: schemaVersion meta missing'
      + ' actionHint=delete_local_chat_ai_db_and_restart',
    );
  }
  const value = parseStoredJsonText(
    requiredDatabaseString(row, 'value_json'),
    'ai_store_meta.schemaVersion',
  );
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
  if (
    !record
    || Object.keys(record).length !== 1
    || !Object.hasOwn(record, 'version')
    || record.version !== CHAT_AI_SCHEMA_VERSION
  ) {
    throw new Error(
      'CHAT_AI_SCHEMA_MISMATCH: schemaVersion meta invalid'
      + ' actionHint=delete_local_chat_ai_db_and_restart',
    );
  }
}

function requireTableColumns(
  database: DatabaseSync,
  table: string,
  requiredColumns: readonly string[],
): void {
  const columns = tableColumns(database, table);
  const missing = requiredColumns.filter((column) => !columns.has(column));
  if (missing.length > 0) {
    throw new Error(
      `CHAT_AI_SCHEMA_MISMATCH: table=${table} missing_columns=${missing.join(',')}`
      + ' actionHint=delete_local_chat_ai_db_and_restart',
    );
  }
}

function rejectTableColumns(
  database: DatabaseSync,
  table: string,
  forbiddenColumns: readonly string[],
): void {
  const columns = tableColumns(database, table);
  const present = forbiddenColumns.filter((column) => columns.has(column));
  if (present.length > 0) {
    throw new Error(
      `CHAT_AI_SCHEMA_MISMATCH: table=${table} forbidden_legacy_columns=${present.join(',')}`
      + ' actionHint=delete_local_chat_ai_db_and_restart',
    );
  }
}

function tableColumns(database: DatabaseSync, table: string): ReadonlySet<string> {
  return new Set(
    database.prepare(`PRAGMA table_info(${table})`).all()
      .map((row) => requiredDatabaseString(row, 'name')),
  );
}

/** Read persisted conversation messages independently of any account's unsent draft. */
export function readChatAiTranscript(
  database: DatabaseSync,
  threadId: string,
): Omit<ChatAiThreadBundle, 'draft'> | null {
  const threadRow = database.prepare(`
    SELECT id, title, created_at_ms, updated_at_ms, last_message_at_ms
    FROM ai_threads
    WHERE id = ?
  `).get(threadId);
  if (!threadRow) return null;
  const thread = threadRecordFromRow(threadRow);
  const messages = database.prepare(`
    SELECT
      id,
      thread_id,
      role,
      status,
      content_text,
      content_json,
      error_code,
      error_message,
      trace_id,
      parent_message_id,
      created_at_ms,
      updated_at_ms
    FROM ai_messages
    WHERE thread_id = ?
    ORDER BY created_at_ms ASC, id ASC
  `).all(threadId).map(messageRecordFromRow);
  return { thread, messages };
}

function threadRecordFromRow(row: Readonly<Record<string, SQLOutputValue>>): ChatAiThreadRecord {
  return parseChatAiThreadRecord({
    id: requiredDatabaseString(row, 'id'),
    title: requiredDatabaseString(row, 'title'),
    createdAtMs: requiredDatabaseInteger(row, 'created_at_ms'),
    updatedAtMs: requiredDatabaseInteger(row, 'updated_at_ms'),
    lastMessageAtMs: nullableDatabaseInteger(row, 'last_message_at_ms'),
  });
}

function messageRecordFromRow(row: Readonly<Record<string, SQLOutputValue>>): ChatAiMessageRecord {
  const errorCode = nullableDatabaseString(row, 'error_code');
  const errorMessage = nullableDatabaseString(row, 'error_message');
  if (errorCode && !errorMessage) {
    throw new Error('ai_messages.error_code/error_message mismatch');
  }
  return parseChatAiMessageRecord({
    id: requiredDatabaseString(row, 'id'),
    threadId: requiredDatabaseString(row, 'thread_id'),
    role: requiredDatabaseString(row, 'role'),
    status: requiredDatabaseString(row, 'status'),
    contentText: requiredDatabaseString(row, 'content_text', true),
    content: parseStoredJson(row, 'content_json'),
    error: errorMessage
      ? { code: errorCode || undefined, message: errorMessage }
      : null,
    traceId: nullableDatabaseString(row, 'trace_id'),
    parentMessageId: nullableDatabaseString(row, 'parent_message_id'),
    createdAtMs: requiredDatabaseInteger(row, 'created_at_ms'),
    updatedAtMs: requiredDatabaseInteger(row, 'updated_at_ms'),
  });
}

function requiredDatabaseString(
  row: Readonly<Record<string, SQLOutputValue>>,
  field: string,
  allowEmpty = false,
): string {
  const value = row[field];
  if (typeof value !== 'string' || (!allowEmpty && !value)) {
    throw new Error(`chat_ai database field is invalid: ${field}`);
  }
  return value;
}

function nullableDatabaseString(
  row: Readonly<Record<string, SQLOutputValue>>,
  field: string,
): string | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`chat_ai database field is invalid: ${field}`);
  }
  return value;
}

function requiredDatabaseInteger(
  row: Readonly<Record<string, SQLOutputValue>>,
  field: string,
): number {
  const value = row[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`chat_ai database field is invalid: ${field}`);
  }
  return value;
}

function nullableDatabaseInteger(
  row: Readonly<Record<string, SQLOutputValue>>,
  field: string,
): number | null {
  if (row[field] === null) return null;
  return requiredDatabaseInteger(row, field);
}

function parseStoredJson(
  row: Readonly<Record<string, SQLOutputValue>>,
  field: string,
): unknown {
  return parseStoredJsonText(requiredDatabaseString(row, field), `ai_messages.${field}`);
}

function parseStoredJsonText(value: string, field: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new Error(`${field} contains invalid JSON`, { cause: error });
  }
}
