'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVersionResolver } = require('../src/whatsapp-version');

test('version lookup is single flight, caches fresh results and refreshes after rejection cooldown', async () => {
  let calls = 0, time = 0;
  const resolver = createVersionResolver({ now: () => time, fetchVersion: async options => {
    assert.ok(options.signal instanceof AbortSignal); calls++;
    return { version: [2, 3000, calls], isLatest: true };
  } });
  const [a, b] = await Promise.all([resolver.get(), resolver.get()]);
  assert.deepEqual(a, b); assert.equal(calls, 1);
  await resolver.get(); assert.equal(calls, 1);
  resolver.invalidate(); await assert.rejects(resolver.get(), /cooling down/);
  time = 60000; assert.deepEqual(await resolver.get(), [2, 3000, 2]);
});

test('failed lookup does not silently use a stale bundled revision or storm requests', async () => {
  let calls = 0, time = 0;
  const resolver = createVersionResolver({ now: () => time, fetchVersion: async () => {
    calls++; return { version: [2, 3000, 1], isLatest: false };
  } });
  await assert.rejects(resolver.get(), /Cannot resolve/);
  await assert.rejects(resolver.get(), /cooling down/); assert.equal(calls, 1);
  time = 60000; await assert.rejects(resolver.get(), /Cannot resolve/); assert.equal(calls, 2);
});
