import { randomUUID } from 'node:crypto';
import { openDatabase } from '../db/database.js';
import { summarizeText } from '../utils/summaryText.js';

const TITLE_MAX_LENGTH = 80;
const PREVIEW_MAX_LENGTH = 120;
const CONVERSATION_NOT_FOUND = 'CONVERSATION_NOT_FOUND';

function withTransaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original failure.
    }
    throw error;
  }
}

function mapMessage(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    text: row.text,
    isUser: row.role === 'user',
    timestamp: row.created_at,
  };
}

/**
 * Creates the SQLite-backed repository for conversations and messages.
 * All reads and writes are scoped by device ID.
 */
export function createHistoryRepository({ dbPath }) {
  const db = openDatabase(dbPath);
  let closed = false;

  function conversationExists({ deviceId, conversationId }) {
    const row = db
      .prepare('SELECT 1 AS found FROM conversations WHERE id = ? AND device_id = ?')
      .get(conversationId, deviceId);
    return Boolean(row);
  }

  function saveTurn({
    deviceId,
    conversationId = null,
    prompt,
    reply,
    startedAt,
    completedAt,
  }) {
    return withTransaction(db, () => {
      let conversation;
      let nextSequence;

      if (conversationId) {
        const existing = db
          .prepare(
            'SELECT id, title, created_at FROM conversations WHERE id = ? AND device_id = ?',
          )
          .get(conversationId, deviceId);

        if (!existing) {
          const error = new Error('Conversation not found');
          error.code = CONVERSATION_NOT_FOUND;
          throw error;
        }

        db.prepare(
          'UPDATE conversations SET updated_at = ? WHERE id = ? AND device_id = ?',
        ).run(completedAt, conversationId, deviceId);

        const sequenceRow = db
          .prepare('SELECT COALESCE(MAX(sequence), 0) AS max_sequence FROM messages WHERE conversation_id = ?')
          .get(conversationId);

        nextSequence = Number(sequenceRow.max_sequence) + 1;

        conversation = {
          id: existing.id,
          title: existing.title,
          createdAt: existing.created_at,
          updatedAt: completedAt,
        };
      } else {
        const id = randomUUID();
        const title = summarizeText(prompt, TITLE_MAX_LENGTH);

        db.prepare(
          'INSERT INTO conversations (id, device_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        ).run(id, deviceId, title, startedAt, completedAt);

        conversation = { id, title, createdAt: startedAt, updatedAt: completedAt };
        nextSequence = 1;
      }

      const userMessage = {
        id: randomUUID(),
        conversationId: conversation.id,
        text: prompt,
        isUser: true,
        timestamp: startedAt,
      };
      const assistantMessage = {
        id: randomUUID(),
        conversationId: conversation.id,
        text: reply,
        isUser: false,
        timestamp: completedAt,
      };

      const insertMessage = db.prepare(
        'INSERT INTO messages (id, conversation_id, role, text, sequence, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      insertMessage.run(
        userMessage.id,
        conversation.id,
        'user',
        userMessage.text,
        nextSequence,
        userMessage.timestamp,
      );
      insertMessage.run(
        assistantMessage.id,
        conversation.id,
        'assistant',
        assistantMessage.text,
        nextSequence + 1,
        assistantMessage.timestamp,
      );

      return { conversation, userMessage, assistantMessage };
    });
  }

  function listConversations({ deviceId, limit, before = null }) {
    const fetchLimit = limit + 1;
    let rows;

    if (before) {
      rows = db
        .prepare(
          `SELECT
             c.id,
             c.title,
             c.created_at,
             c.updated_at,
             (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
             (SELECT m.text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.sequence DESC LIMIT 1) AS preview_text
           FROM conversations c
           WHERE c.device_id = ?
             AND (
               c.updated_at < ?
               OR (c.updated_at = ? AND c.id < ?)
             )
           ORDER BY c.updated_at DESC, c.id DESC
           LIMIT ?`,
        )
        .all(deviceId, before.updatedAt, before.updatedAt, before.id, fetchLimit);
    } else {
      rows = db
        .prepare(
          `SELECT
             c.id,
             c.title,
             c.created_at,
             c.updated_at,
             (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
             (SELECT m.text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.sequence DESC LIMIT 1) AS preview_text
           FROM conversations c
           WHERE c.device_id = ?
           ORDER BY c.updated_at DESC, c.id DESC
           LIMIT ?`,
        )
        .all(deviceId, fetchLimit);
    }

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count),
      preview: row.preview_text == null ? '' : summarizeText(row.preview_text, PREVIEW_MAX_LENGTH),
    }));

    return { items, hasMore };
  }

  function getConversation({ deviceId, conversationId }) {
    const header = db
      .prepare(
        'SELECT id, title, created_at, updated_at FROM conversations WHERE id = ? AND device_id = ?',
      )
      .get(conversationId, deviceId);

    if (!header) return null;

    const messageRows = db
      .prepare(
        `SELECT id, conversation_id, role, text, created_at
         FROM messages
         WHERE conversation_id = ?
         ORDER BY sequence ASC`,
      )
      .all(conversationId);

    return {
      id: header.id,
      title: header.title,
      createdAt: header.created_at,
      updatedAt: header.updated_at,
      messages: messageRows.map(mapMessage),
    };
  }

  function getRecentTurns({ deviceId, conversationId, maxTurns }) {
    if (!Number.isInteger(maxTurns) || maxTurns <= 0) return [];

    const rows = db
      .prepare(
        `SELECT m.role, m.text
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE m.conversation_id = ? AND c.device_id = ?
         ORDER BY m.sequence DESC
         LIMIT ?`,
      )
      .all(conversationId, deviceId, maxTurns * 2);

    rows.reverse();

    const turns = [];
    let pendingPrompt = null;

    for (const row of rows) {
      if (row.role === 'user') {
        pendingPrompt = row.text;
      } else if (row.role === 'assistant' && pendingPrompt !== null) {
        turns.push({ prompt: pendingPrompt, reply: row.text });
        pendingPrompt = null;
      }
    }

    return turns.slice(-maxTurns);
  }

  function deleteConversation({ deviceId, conversationId }) {
    const result = db
      .prepare('DELETE FROM conversations WHERE id = ? AND device_id = ?')
      .run(conversationId, deviceId);
    return Number(result.changes) > 0;
  }

  function deleteAllConversations({ deviceId }) {
    const result = db.prepare('DELETE FROM conversations WHERE device_id = ?').run(deviceId);
    return Number(result.changes);
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    conversationExists,
    saveTurn,
    listConversations,
    getConversation,
    getRecentTurns,
    deleteConversation,
    deleteAllConversations,
    close,
  };
}
