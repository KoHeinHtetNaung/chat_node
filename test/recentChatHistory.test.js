import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/appFactory.js';
import { createHistoryRepository } from '../src/repositories/historyRepository.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createFakeGenerator(initialHandler = (prompt) => `reply:${prompt}`) {
  const calls = [];
  let handler = initialHandler;

  return {
    calls,
    setHandler(nextHandler) {
      handler = nextHandler;
    },
    async generateReply(prompt, priorTurns) {
      calls.push({ prompt, priorTurns });
      return handler(prompt, priorTurns, calls.length);
    },
  };
}

async function createHarness({ dir: existingDir, dbPath, handler } = {}) {
  const dir = existingDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'chat-node-test-'));
  const effectiveDbPath = dbPath ?? path.join(dir, 'chat.db');
  const historyRepository = createHistoryRepository({ dbPath: effectiveDbPath });
  const fake = createFakeGenerator(handler);
  const app = createApp({ generateReply: fake.generateReply, historyRepository });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(method, urlPath, { deviceId, headers = {}, body } = {}) {
    const requestHeaders = new Headers();

    for (const [name, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) requestHeaders.append(name, item);
      } else {
        requestHeaders.set(name, value);
      }
    }

    if (deviceId !== undefined) {
      requestHeaders.set('X-Device-Id', deviceId);
    }

    let payload;
    if (body !== undefined) {
      requestHeaders.set('Content-Type', 'application/json');
      payload = JSON.stringify(body);
    }

    const response = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: requestHeaders,
      body: payload,
    });

    const rawText = await response.text();
    let parsed = null;
    if (rawText.length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    return { status: response.status, headers: response.headers, body: parsed, rawText };
  }

  async function close({ keepDir = false } = {}) {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
    historyRepository.close();
    if (dir && !keepDir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    dir,
    dbPath: effectiveDbPath,
    historyRepository,
    fake,
    app,
    server,
    baseUrl,
    request,
    close,
  };
}

async function startConversation(harness, { deviceId = 'device-a', prompt = 'Hello' } = {}) {
  const response = await harness.request('POST', '/api/ai/chat', {
    deviceId,
    body: { prompt },
  });
  assert.equal(response.status, 200, `expected 200, got ${response.status}: ${response.rawText}`);
  return response.body;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('legacy chat without a device ID preserves reply-only behavior and error mapping', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const harness = await createHarness();
  try {
    let response = await harness.request('POST', '/api/ai/chat', {
      body: { prompt: '  hello  ' },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { reply: 'reply:hello' });
    assert.deepEqual(harness.fake.calls, [{ prompt: 'hello', priorTurns: [] }]);

    response = await harness.request('POST', '/api/ai/chat', {
      body: { prompt: '   ' },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, {
      error: 'Prompt is required and must be a non-empty string',
    });

    response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { conversations: [], nextCursor: null });

    harness.fake.setHandler(() => {
      const error = new Error('overloaded');
      error.status = 503;
      error.code = 'UNAVAILABLE';
      throw error;
    });

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'fail me' },
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.equal(
      response.body.error,
      'The AI model is temporarily overloaded. Please try again in a few seconds.',
    );

    harness.fake.setHandler(async () => '   ');
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'empty reply' },
    });
    assert.equal(response.status, 502);
    assert.equal(
      response.body.error,
      'AI service returned an empty response. Please try again.',
    );

    response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.deepEqual(response.body, { conversations: [], nextCursor: null });
  } finally {
    await harness.close();
  }
});

test('a new persisted conversation returns saved records and is readable through history', async () => {
  const harness = await createHarness({ handler: () => 'Assistant says hi' });

  try {
    const prompt = '  Hello   world\nnext line  ';
    const response = await harness.request('POST', '/api/ai/chat', {
      deviceId: '  Device-A  ',
      body: { prompt },
    });

    assert.equal(response.status, 200);
    const {
      reply,
      id,
      timestamp,
      conversationId,
      userMessage,
      assistantMessage,
    } = response.body;

    assert.equal(reply, 'Assistant says hi');
    assert.equal(id, assistantMessage.id);
    assert.equal(timestamp, assistantMessage.timestamp);
    assert.equal(assistantMessage.text, 'Assistant says hi');
    assert.equal(assistantMessage.isUser, false);
    assert.equal(assistantMessage.conversationId, conversationId);
    assert.equal(userMessage.conversationId, conversationId);
    assert.equal(userMessage.text, 'Hello   world\nnext line');
    assert.equal(userMessage.isUser, true);
    assert.ok(!Number.isNaN(Date.parse(userMessage.timestamp)));
    assert.ok(!Number.isNaN(Date.parse(assistantMessage.timestamp)));
    assert.ok(userMessage.timestamp <= assistantMessage.timestamp);
    assert.notEqual(userMessage.id, assistantMessage.id);
    assert.deepEqual(harness.fake.calls, [
      { prompt: 'Hello   world\nnext line', priorTurns: [] },
    ]);

    let listResponse = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'Device-A',
    });
    assert.equal(listResponse.status, 200);
    assert.deepEqual(listResponse.body, {
      conversations: [
        {
          id: conversationId,
          title: 'Hello world next line',
          createdAt: userMessage.timestamp,
          updatedAt: assistantMessage.timestamp,
          messageCount: 2,
          preview: 'Assistant says hi',
        },
      ],
      nextCursor: null,
    });

    const detailResponse = await harness.request(
      'GET',
      `/api/ai/conversations/${conversationId}`,
      { deviceId: 'Device-A' },
    );
    assert.equal(detailResponse.status, 200);
    assert.deepEqual(detailResponse.body, {
      conversation: {
        id: conversationId,
        title: 'Hello world next line',
        createdAt: userMessage.timestamp,
        updatedAt: assistantMessage.timestamp,
        messages: [userMessage, assistantMessage],
      },
    });

    listResponse = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.equal(listResponse.status, 200);
    assert.deepEqual(listResponse.body, { conversations: [], nextCursor: null });

    const foreignDetail = await harness.request(
      'GET',
      `/api/ai/conversations/${conversationId}`,
      { deviceId: 'device-a' },
    );
    assert.equal(foreignDetail.status, 404);
    assert.deepEqual(foreignDetail.body, { error: 'Conversation not found' });
  } finally {
    await harness.close();
  }
});

test('continuing a conversation appends turns, keeps the title, and passes prior context to Gemini', async () => {
  const harness = await createHarness({
    handler: (_prompt, _priorTurns, callIndex) => `Reply ${callIndex}`,
  });

  try {
    const longFirstPrompt = 'word '.repeat(30);
    const first = await startConversation(harness, {
      deviceId: 'device-a',
      prompt: longFirstPrompt,
    });

    assert.equal(first.conversationId, first.assistantMessage.conversationId);
    assert.equal(harness.fake.calls[0].priorTurns.length, 0);

    const firstDetail = await harness.request(
      'GET',
      `/api/ai/conversations/${first.conversationId}`,
      { deviceId: 'device-a' },
    );
    const originalTitle = firstDetail.body.conversation.title;
    assert.equal(Array.from(originalTitle).length, 80);
    assert.ok(originalTitle.endsWith('...'));
    assert.ok(!originalTitle.includes('  '));

    await sleep(10);
    let response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'Second prompt', conversationId: first.conversationId },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.userMessage.text, 'Second prompt');
    assert.equal(response.body.reply, 'Reply 2');
    assert.deepEqual(harness.fake.calls[1], {
      prompt: 'Second prompt',
      priorTurns: [
        { prompt: 'word '.repeat(30).trim(), reply: 'Reply 1' },
      ],
    });

    await sleep(10);
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'Third prompt', conversationId: first.conversationId },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.reply, 'Reply 3');
    assert.deepEqual(harness.fake.calls[2], {
      prompt: 'Third prompt',
      priorTurns: [
        { prompt: 'word '.repeat(30).trim(), reply: 'Reply 1' },
        { prompt: 'Second prompt', reply: 'Reply 2' },
      ],
    });

    const detailResponse = await harness.request(
      'GET',
      `/api/ai/conversations/${first.conversationId}`,
      { deviceId: 'device-a' },
    );
    assert.equal(detailResponse.status, 200);
    assert.equal(detailResponse.body.conversation.title, originalTitle);
    assert.deepEqual(
      detailResponse.body.conversation.messages.map((message) => message.text),
      [
        'word '.repeat(30).trim(),
        'Reply 1',
        'Second prompt',
        'Reply 2',
        'Third prompt',
        'Reply 3',
      ],
    );
    assert.deepEqual(
      detailResponse.body.conversation.messages.map((message) => message.isUser),
      [true, false, true, false, true, false],
    );

    const listResponse = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.equal(listResponse.status, 200);
    assert.equal(listResponse.body.conversations.length, 1);
    assert.equal(listResponse.body.conversations[0].messageCount, 6);
    assert.equal(listResponse.body.conversations[0].title, originalTitle);
    assert.equal(listResponse.body.conversations[0].preview, 'Reply 3');

    harness.fake.setHandler(async () => `${'z '.repeat(100)}end`);
    await sleep(10);
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'Fourth prompt', conversationId: first.conversationId },
    });
    assert.equal(response.status, 200);

    const updatedList = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    const preview = updatedList.body.conversations[0].preview;
    assert.equal(Array.from(preview).length, 120);
    assert.ok(preview.endsWith('...'));
  } finally {
    await harness.close();
  }
});

test('continued conversation context is capped at the latest 10 prior turns', async () => {
  const harness = await createHarness({ handler: (prompt) => `reply-${prompt}` });

  try {
    const first = await startConversation(harness, { prompt: 'p1' });
    const conversationId = first.conversationId;

    for (let index = 2; index <= 12; index += 1) {
      const response = await harness.request('POST', '/api/ai/chat', {
        deviceId: 'device-a',
        body: { prompt: `p${index}`, conversationId },
      });
      assert.equal(response.status, 200);
    }

    const response = await harness.request('POST', '/api/ai/chat?maxTurns=99', {
      deviceId: 'device-a',
      body: {
        prompt: 'p13',
        conversationId,
        maxTurns: 99,
        priorTurns: [{ prompt: 'injected', reply: 'injected' }],
        history: [{ prompt: 'injected', reply: 'injected' }],
      },
    });
    assert.equal(response.status, 200);

    const lastCall = harness.fake.calls[harness.fake.calls.length - 1];
    assert.equal(lastCall.prompt, 'p13');
    assert.equal(lastCall.priorTurns.length, 10);
    assert.deepEqual(
      lastCall.priorTurns.map((turn) => turn.prompt),
      ['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12'],
    );
    assert.deepEqual(
      lastCall.priorTurns.map((turn) => turn.reply),
      ['reply-p3', 'reply-p4', 'reply-p5', 'reply-p6', 'reply-p7', 'reply-p8', 'reply-p9', 'reply-p10', 'reply-p11', 'reply-p12'],
    );
    assert.ok(!lastCall.priorTurns.some((turn) => turn.prompt === 'p13'));
  } finally {
    await harness.close();
  }
});

test('context character budget keeps whole turns, fits exactly 8000, and omits a newer oversized turn', async () => {
  const exactPrompt = 'x'.repeat(4000);
  const exactReply = 'y'.repeat(4000);

  const oversizedPrompt = 'p'.repeat(4001);

  const harness = await createHarness({
    handler: (prompt) => {
      if (prompt === exactPrompt) return exactReply;
      if (prompt === 'second') return 'short';
      if (prompt === oversizedPrompt) return 'q'.repeat(4000);
      return 'later';
    },
  });

  try {
    const conversation = await startConversation(harness, {
      prompt: exactPrompt,
    });

    let response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'second', conversationId: conversation.conversationId },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(harness.fake.calls[1].priorTurns, [
      { prompt: exactPrompt, reply: exactReply },
    ]);

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'third', conversationId: conversation.conversationId },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(harness.fake.calls[2].priorTurns, [
      { prompt: 'second', reply: 'short' },
    ]);

    const oversized = await startConversation(harness, {
      prompt: oversizedPrompt,
    });
    const oversizedCallIndex = harness.fake.calls.length;
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'after oversized', conversationId: oversized.conversationId },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(harness.fake.calls[oversizedCallIndex].priorTurns, []);

    assert.ok(
      harness.fake.calls.every((call) =>
        call.priorTurns.every(
          (turn) => Array.from(turn.prompt).length + Array.from(turn.reply).length <= 8000,
        ),
      ),
    );
  } finally {
    await harness.close();
  }
});

test('failed generation leaves new and existing history untouched', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const harness = await createHarness({ handler: (_prompt, _prior, callIndex) => `Reply ${callIndex}` });

  try {
    harness.fake.setHandler(() => {
      const error = new Error('overloaded');
      error.status = 503;
      error.code = 'UNAVAILABLE';
      throw error;
    });

    let response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'failed new' },
    });
    assert.equal(response.status, 503);

    harness.fake.setHandler(async () => '');
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'empty new' },
    });
    assert.equal(response.status, 502);

    let listResponse = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.deepEqual(listResponse.body, { conversations: [], nextCursor: null });

    harness.fake.setHandler(() => 'First reply');
    const first = await startConversation(harness, { prompt: 'First prompt' });

    const beforeDetail = await harness.request(
      'GET',
      `/api/ai/conversations/${first.conversationId}`,
      { deviceId: 'device-a' },
    );
    const beforeList = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    const callsBeforeFailures = harness.fake.calls.length;

    harness.fake.setHandler(() => {
      const error = new Error('boom');
      error.code = 'GEMINI_TIMEOUT';
      throw error;
    });
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'failed continuation', conversationId: first.conversationId },
    });
    assert.equal(response.status, 504);

    harness.fake.setHandler(async () => '   ');
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'empty continuation', conversationId: first.conversationId },
    });
    assert.equal(response.status, 502);
    assert.equal(harness.fake.calls.length, callsBeforeFailures + 2);

    const afterDetail = await harness.request(
      'GET',
      `/api/ai/conversations/${first.conversationId}`,
      { deviceId: 'device-a' },
    );
    const afterList = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.deepEqual(afterDetail.body, beforeDetail.body);
    assert.deepEqual(afterList.body, beforeList.body);

    harness.fake.setHandler(async () => 'Recovered');
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'Recovered prompt', conversationId: first.conversationId },
    });
    assert.equal(response.status, 200);
    const recoveredCall = harness.fake.calls[harness.fake.calls.length - 1];
    assert.deepEqual(recoveredCall.priorTurns, [
      { prompt: 'First prompt', reply: 'First reply' },
    ]);

    const finalDetail = await harness.request(
      'GET',
      `/api/ai/conversations/${first.conversationId}`,
      { deviceId: 'device-a' },
    );
    assert.equal(finalDetail.body.conversation.messages.length, 4);
    assert.deepEqual(
      finalDetail.body.conversation.messages.map((message) => message.text),
      ['First prompt', 'First reply', 'Recovered prompt', 'Recovered'],
    );
  } finally {
    await harness.close();
  }
});

test('device validation and isolation protect history and context', async (t) => {
  t.mock.method(console, 'warn', () => {});

  const harness = await createHarness({ handler: (prompt) => `reply:${prompt}` });

  try {
    const first = await startConversation(harness, {
      deviceId: 'DeviceA',
      prompt: 'private prompt',
    });
    const conversationId = first.conversationId;

    let response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'devicea',
    });
    assert.deepEqual(response.body, { conversations: [], nextCursor: null });

    response = await harness.request('GET', `/api/ai/conversations/${conversationId}`, {
      deviceId: 'devicea',
    });
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'Conversation not found' });

    response = await harness.request('DELETE', `/api/ai/conversations/${conversationId}`, {
      deviceId: 'devicea',
    });
    assert.equal(response.status, 404);

    const callsBeforeForeignContinue = harness.fake.calls.length;
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'devicea',
      body: { prompt: 'steal context', conversationId },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'Conversation not found' });
    assert.equal(harness.fake.calls.length, callsBeforeForeignContinue);

    response = await harness.request('DELETE', '/api/ai/conversations', {
      deviceId: 'devicea',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { deletedCount: 0 });

    response = await harness.request('GET', `/api/ai/conversations/${conversationId}`, {
      deviceId: 'DeviceA',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversation.messages.length, 2);

    for (const [method, urlPath] of [
      ['GET', '/api/ai/conversations'],
      ['GET', `/api/ai/conversations/${conversationId}`],
      ['DELETE', '/api/ai/conversations'],
      ['DELETE', `/api/ai/conversations/${conversationId}`],
    ]) {
      response = await harness.request(method, urlPath);
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error: 'X-Device-Id header is required' });
    }

    const invalidHeaders = ['a'.repeat(129), 'bad/id', 'bad id', 'bad,id'];
    for (const header of invalidHeaders) {
      response = await harness.request('GET', '/api/ai/conversations', { deviceId: header });
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error: 'X-Device-Id header is invalid' });

      response = await harness.request('POST', '/api/ai/chat', {
        deviceId: header,
        body: { prompt: 'not allowed' },
      });
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error: 'X-Device-Id header is invalid' });
    }

    const callsBeforeDuplicate = harness.fake.calls.length;
    response = await harness.request('GET', '/api/ai/conversations', {
      headers: { 'X-Device-Id': ['DeviceA', 'devicea'] },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'X-Device-Id header is invalid' });

    for (const validHeader of ['x', 'b'.repeat(128), '123e4567-e89b-12d3-a456-426614174000']) {
      response = await harness.request('GET', '/api/ai/conversations', {
        deviceId: validHeader,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, { conversations: [], nextCursor: null });
    }

    response = await harness.request('POST', '/api/ai/chat', {
      body: { prompt: 'needs device', conversationId },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'X-Device-Id header is required' });

    response = await harness.request('POST', '/api/ai/chat', {
      body: { prompt: 'missing device persist' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { reply: 'reply:missing device persist' });
    assert.equal(harness.fake.calls.length, callsBeforeDuplicate + 1);

    const callsBeforeInvalidConversationIds = harness.fake.calls.length;
    for (const invalidConversationId of [null, 123, '', '   ']) {
      response = await harness.request('POST', '/api/ai/chat', {
        deviceId: 'DeviceA',
        body: { prompt: 'bad conversation id', conversationId: invalidConversationId },
      });
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, {
        error: 'conversationId must be a non-empty string when provided',
      });
    }
    assert.equal(harness.fake.calls.length, callsBeforeInvalidConversationIds);

    const callsBeforeUnknownConversation = harness.fake.calls.length;
    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'DeviceA',
      body: {
        prompt: 'unknown conversation',
        conversationId: '00000000-0000-4000-8000-000000000000',
      },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'Conversation not found' });
    assert.equal(harness.fake.calls.length, callsBeforeUnknownConversation);

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: '   ',
      body: { prompt: 'blank header' },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'X-Device-Id header is invalid' });

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'bad/id',
      body: { prompt: '' },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, {
      error: 'Prompt is required and must be a non-empty string',
    });

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: '  TrimDevice  ',
      body: { prompt: 'trim me' },
    });
    assert.equal(response.status, 200);
    response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'TrimDevice',
    });
    assert.equal(response.body.conversations.length, 1);
    response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'trimdevice',
    });
    assert.deepEqual(response.body, { conversations: [], nextCursor: null });
  } finally {
    await harness.close();
  }
});

test('conversation list supports limit, cursor pagination, and rejects malformed pagination parameters', async (t) => {
  t.mock.method(console, 'warn', () => {});

  const harness = await createHarness({
    handler: (_prompt, _prior, callIndex) => `r${callIndex}`,
  });

  try {
    const createdIds = [];
    for (let index = 1; index <= 25; index += 1) {
      const turn = await startConversation(harness, { prompt: `chat-${index}` });
      createdIds.push(turn.conversationId);
    }

    let response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversations.length, 20);
    assert.equal(typeof response.body.nextCursor, 'string');

    const firstPageIds = response.body.conversations.map((item) => item.id);
    response = await harness.request(
      'GET',
      `/api/ai/conversations?cursor=${encodeURIComponent(response.body.nextCursor)}`,
      { deviceId: 'device-a' },
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.conversations.length, 5);
    assert.equal(response.body.nextCursor, null);

    const secondPageIds = response.body.conversations.map((item) => item.id);
    assert.equal(new Set([...firstPageIds, ...secondPageIds]).size, 25);
    assert.deepEqual(new Set([...firstPageIds, ...secondPageIds]), new Set(createdIds));

    response = await harness.request('GET', '/api/ai/conversations?limit=1', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversations.length, 1);
    assert.equal(typeof response.body.nextCursor, 'string');

    response = await harness.request('GET', '/api/ai/conversations?limit=100', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversations.length, 25);
    assert.equal(response.body.nextCursor, null);

    for (const badLimit of ['0', '-1', '101', '1.5', 'abc', '']) {
      response = await harness.request(
        'GET',
        `/api/ai/conversations?limit=${encodeURIComponent(badLimit)}`,
        { deviceId: 'device-a' },
      );
      assert.equal(response.status, 400, `limit=${badLimit}`);
      assert.deepEqual(response.body, {
        error: 'limit must be an integer between 1 and 100',
      });
    }

    response = await harness.request('GET', '/api/ai/conversations?limit=10&limit=20', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, {
      error: 'limit must be an integer between 1 and 100',
    });

    for (const badCursor of ['', 'not-valid', 'e30']) {
      response = await harness.request(
        'GET',
        `/api/ai/conversations?cursor=${encodeURIComponent(badCursor)}`,
        { deviceId: 'device-a' },
      );
      assert.equal(response.status, 400, `cursor=${badCursor}`);
      assert.deepEqual(response.body, { error: 'Invalid cursor' });
    }

    response = await harness.request('GET', '/api/ai/conversations?cursor=a&cursor=b', {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'Invalid cursor' });
  } finally {
    await harness.close();
  }
});

test('cursor paging stays stable across new conversations and updates to already-seen items', async () => {
  const harness = await createHarness({
    handler: (_prompt, _prior, callIndex) => `reply-${callIndex}`,
  });

  try {
    const ids = [];
    for (let index = 1; index <= 5; index += 1) {
      const turn = await startConversation(harness, { prompt: `seed-${index}` });
      ids.push(turn.conversationId);
      await sleep(5);
    }

    const firstPage = await harness.request('GET', '/api/ai/conversations?limit=2', {
      deviceId: 'device-a',
    });
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.body.conversations.length, 2);
    const cursor = firstPage.body.nextCursor;
    assert.equal(typeof cursor, 'string');
    const seenIds = firstPage.body.conversations.map((item) => item.id);

    await sleep(10);
    const updatedId = seenIds[0];
    let response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'update seen item', conversationId: updatedId },
    });
    assert.equal(response.status, 200);

    await sleep(10);
    const newTurn = await startConversation(harness, { prompt: 'brand new' });
    const newId = newTurn.conversationId;

    const secondPage = await harness.request(
      'GET',
      `/api/ai/conversations?limit=2&cursor=${encodeURIComponent(cursor)}`,
      { deviceId: 'device-a' },
    );
    assert.equal(secondPage.status, 200);
    assert.equal(secondPage.body.conversations.length, 2);
    const secondPageIds = secondPage.body.conversations.map((item) => item.id);
    assert.equal(new Set([...seenIds, ...secondPageIds]).size, 4);
    assert.equal(seenIds.filter((id) => secondPageIds.includes(id)).length, 0);

    const refreshed = await harness.request('GET', '/api/ai/conversations?limit=10', {
      deviceId: 'device-a',
    });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.conversations.length, 6);
    assert.equal(refreshed.body.conversations[0].id, newId);
    assert.equal(refreshed.body.conversations[1].id, updatedId);
    assert.ok(refreshed.body.conversations.some((item) => item.id === newId));
  } finally {
    await harness.close();
  }
});

test('delete one and clear all are device-scoped and idempotent', async () => {
  const harness = await createHarness({ handler: (prompt) => `reply:${prompt}` });

  try {
    const a1 = await startConversation(harness, { deviceId: 'device-a', prompt: 'a1' });
    await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'a1 second', conversationId: a1.conversationId },
    });
    const a2 = await startConversation(harness, { deviceId: 'device-a', prompt: 'a2' });
    const b1 = await startConversation(harness, { deviceId: 'device-b', prompt: 'b1' });

    let response = await harness.request('DELETE', `/api/ai/conversations/${a1.conversationId}`, {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 204);
    assert.equal(response.rawText, '');

    response = await harness.request('GET', `/api/ai/conversations/${a1.conversationId}`, {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 404);

    response = await harness.request('DELETE', `/api/ai/conversations/${a1.conversationId}`, {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 404);

    response = await harness.request('DELETE', `/api/ai/conversations/${a1.conversationId}`, {
      deviceId: 'device-b',
    });
    assert.equal(response.status, 404);

    response = await harness.request('GET', '/api/ai/conversations', { deviceId: 'device-a' });
    assert.equal(response.body.conversations.length, 1);
    assert.equal(response.body.conversations[0].id, a2.conversationId);

    response = await harness.request('POST', '/api/ai/chat', {
      deviceId: 'device-a',
      body: { prompt: 'deleted continue', conversationId: a1.conversationId },
    });
    assert.equal(response.status, 404);

    response = await harness.request('DELETE', '/api/ai/conversations', { deviceId: 'device-a' });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { deletedCount: 1 });

    response = await harness.request('GET', '/api/ai/conversations', { deviceId: 'device-a' });
    assert.deepEqual(response.body, { conversations: [], nextCursor: null });

    response = await harness.request('GET', `/api/ai/conversations/${a2.conversationId}`, {
      deviceId: 'device-a',
    });
    assert.equal(response.status, 404);

    response = await harness.request('GET', '/api/ai/conversations', { deviceId: 'device-b' });
    assert.equal(response.body.conversations.length, 1);
    assert.equal(response.body.conversations[0].id, b1.conversationId);

    response = await harness.request('DELETE', '/api/ai/conversations', { deviceId: 'device-a' });
    assert.deepEqual(response.body, { deletedCount: 0 });

    response = await harness.request('DELETE', '/api/ai/conversations', { deviceId: 'device-b' });
    assert.deepEqual(response.body, { deletedCount: 1 });
  } finally {
    await harness.close();
  }
});

test('history and continued-conversation context survive a database reopen', async () => {
  const harness = await createHarness({ handler: () => 'first reply' });
  const dir = harness.dir;
  let second;

  try {
    const first = await startConversation(harness, {
      deviceId: 'restart-device',
      prompt: 'Remember me',
    });
    const conversationId = first.conversationId;

    await harness.close({ keepDir: true });

    second = await createHarness({
      dir,
      dbPath: path.join(dir, 'chat.db'),
      handler: () => 'second reply',
    });

    let response = await second.request('GET', '/api/ai/conversations', {
      deviceId: 'restart-device',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversations.length, 1);
    assert.equal(response.body.conversations[0].id, conversationId);

    response = await second.request('GET', `/api/ai/conversations/${conversationId}`, {
      deviceId: 'restart-device',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.conversation.messages.length, 2);

    response = await second.request('POST', '/api/ai/chat', {
      deviceId: 'restart-device',
      body: { prompt: 'Continue after restart', conversationId },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(second.fake.calls[0].priorTurns, [
      { prompt: 'Remember me', reply: 'first reply' },
    ]);

    await second.close();
    second = null;
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    if (second) {
      await second.close();
    } else if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('startup fails clearly when the history database path cannot be opened', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-node-startup-'));

  try {
    const blockingFile = path.join(dir, 'not-a-directory');
    fs.writeFileSync(blockingFile, 'block');
    const badDbPath = path.join(blockingFile, 'chat.db');

    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', "await import('./src/app.js');"],
      {
        cwd: projectRoot,
        env: { ...process.env, CHAT_DB_PATH: badDbPath },
        encoding: 'utf8',
        timeout: 15000,
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /\[db\] Failed to open history database/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('database failures return a generic 500 without leaking SQLite details', async (t) => {
  t.mock.method(console, 'error', () => {});
  const harness = await createHarness();

  try {
    harness.historyRepository.close();
    const response = await harness.request('GET', '/api/ai/conversations', {
      deviceId: 'device-a',
    });

    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { error: 'Internal server error' });
    assert.ok(!/sqlite/i.test(response.rawText));
  } finally {
    await harness.close();
  }
});

test('CORS preflight permits X-Device-Id and the health endpoint remains available', async () => {
  const harness = await createHarness();

  try {
    let response = await harness.request('GET', '/health');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { status: 'ok' });

    response = await harness.request('OPTIONS', '/api/ai/conversations', {
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Device-Id, Content-Type',
      },
    });

    assert.equal(response.status, 204);
    assert.ok(response.headers.get('access-control-allow-origin'));
    assert.ok(
      (response.headers.get('access-control-allow-headers') ?? '')
        .toLowerCase()
        .includes('x-device-id'),
    );
  } finally {
    await harness.close();
  }
});
