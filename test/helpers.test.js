import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeDeviceId } from '../src/utils/deviceId.js';
import { buildGeminiContents } from '../src/config/gemini.js';

test('device ID canonicalization handles missing, trimming, length, pattern, and case', () => {
  assert.deepEqual(canonicalizeDeviceId(undefined), { status: 'missing', deviceId: null });

  assert.deepEqual(canonicalizeDeviceId('a'), { status: 'valid', deviceId: 'a' });
  assert.deepEqual(canonicalizeDeviceId('  Device-A  '), {
    status: 'valid',
    deviceId: 'Device-A',
  });
  assert.deepEqual(canonicalizeDeviceId('123e4567-e89b-12d3-a456-426614174000'), {
    status: 'valid',
    deviceId: '123e4567-e89b-12d3-a456-426614174000',
  });

  const maxLength = 'a'.repeat(128);
  assert.deepEqual(canonicalizeDeviceId(maxLength), {
    status: 'valid',
    deviceId: maxLength,
  });

  const invalidValues = [
    '',
    '   ',
    'a'.repeat(129),
    'bad/id',
    'bad id',
    'bad,id',
    'bad\nid',
    'caf\u00e9',
    null,
    42,
  ];

  for (const value of invalidValues) {
    assert.deepEqual(
      canonicalizeDeviceId(value),
      { status: 'invalid', deviceId: null },
      `expected invalid for ${JSON.stringify(value)}`,
    );
  }

  assert.deepEqual(canonicalizeDeviceId('DeviceA'), {
    status: 'valid',
    deviceId: 'DeviceA',
  });
  assert.deepEqual(canonicalizeDeviceId('devicea'), {
    status: 'valid',
    deviceId: 'devicea',
  });
});

test('Gemini contents builder maps prior turns to user/model entries in order', () => {
  assert.equal(buildGeminiContents('current prompt', []), 'current prompt');
  assert.equal(buildGeminiContents('current prompt'), 'current prompt');
  assert.equal(buildGeminiContents('current prompt', null), 'current prompt');

  const priorTurns = [
    { prompt: 'first prompt', reply: 'first reply' },
    { prompt: 'second prompt', reply: 'second reply' },
  ];

  assert.deepEqual(buildGeminiContents('current prompt', priorTurns), [
    { role: 'user', parts: [{ text: 'first prompt' }] },
    { role: 'model', parts: [{ text: 'first reply' }] },
    { role: 'user', parts: [{ text: 'second prompt' }] },
    { role: 'model', parts: [{ text: 'second reply' }] },
    { role: 'user', parts: [{ text: 'current prompt' }] },
  ]);
});
