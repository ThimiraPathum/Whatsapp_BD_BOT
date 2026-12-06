'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createConnectionManager } = require('../src/connection-manager');

function harness(factory) {
  let time = 0;
  const intervals = new Set(), retries = new Map(), sockets = [];
  const timers = {
    setInterval(fn) { intervals.add(fn); return fn; }, clearInterval(fn) { intervals.delete(fn); },
    setTimeout(fn, ms) { retries.set(fn, ms); return fn; }, clearTimeout(fn) { retries.delete(fn); }
  };
  const createSocket = () => {
    const socket = { ev: new EventEmitter(), ws: { isOpen: true }, ended: 0, end() { this.ended++; } };
    sockets.push(socket); return { socket, saveCreds() {} };
  };
  const manager = createConnectionManager({ createSocket: factory || createSocket, timers, now: () => time,
    loggedOutCode: 401, onReady() {}, onMessage() {} });
  return { manager, intervals, retries, sockets,
    advance(ms) { time += ms; for (const tick of intervals) tick(); },
    async retry() { const fn = retries.keys().next().value; assert.ok(fn); retries.delete(fn); fn(); await manager.start(); }
  };
}

test('silent closed transport recovers with one timer and no stale socket after ten cycles', async () => {
  const h = harness();
  try {
    await h.manager.start();
    for (let i = 0; i < 10; i++) {
      const old = h.sockets.at(-1);
      old.ev.emit('connection.update', { connection: 'open' });
      assert.equal(h.manager.getSocket(), old);
      old.ws.isOpen = false; // No connection.update close event arrives.
      assert.equal(h.manager.getSocket(), null);
      h.advance(30000); h.advance(30000);
      assert.equal(h.retries.size, 1); assert.equal(h.intervals.size, 1);
      assert.equal(old.ended, 1); assert.equal(old.ev.eventNames().length, 0);
      await h.manager.start(); assert.equal(h.sockets.length, i + 1); // Honor backoff.
      await h.retry(); assert.equal(h.sockets.length, i + 2);
      old.ev.emit('connection.update', { connection: 'open' });
      assert.equal(h.manager.getSocket(), null);
    }
  } finally { h.manager.stop(); }
  assert.equal(h.intervals.size, 0); assert.equal(h.retries.size, 0);
});

test('connection handshake timeout recovers while a QR awaiting scan is left intact', async () => {
  const h = harness();
  try {
    await h.manager.start(); h.advance(119999); assert.equal(h.retries.size, 0);
    h.advance(1); assert.equal(h.retries.size, 1);
    await h.retry(); const qr = h.sockets.at(-1);
    qr.ev.emit('connection.update', { qr: 'not-a-real-qr' });
    h.advance(300000); assert.equal(h.retries.size, 0); assert.equal(qr.ended, 0);
    assert.equal(h.manager.health().phase, 'awaiting_qr');
  } finally { h.manager.stop(); }
});

test('synchronous socket creation failures can retry without a stuck opening promise', async () => {
  let calls = 0;
  const h = harness(() => { calls++; throw Error('fixture'); });
  try {
    await h.manager.start(); assert.equal(calls, 1);
    await h.retry(); assert.equal(calls, 2);
    assert.equal(h.retries.size, 1);
  } finally { h.manager.stop(); }
});

test('logged-out sessions stop watchdog and reconnect attempts without deleting auth', async () => {
  const h = harness();
  await h.manager.start();
  h.sockets[0].ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
  h.advance(600000); await h.manager.start();
  assert.equal(h.sockets.length, 1); assert.equal(h.retries.size, 0); assert.equal(h.intervals.size, 0);
  assert.equal(h.manager.health().phase, 'logged_out');
  h.manager.stop();
});

test('shutdown during socket creation disposes the late socket without attaching listeners', async () => {
  let finish;
  const h = harness(() => new Promise(resolve => { finish = resolve; }));
  const starting = h.manager.start(); await Promise.resolve(); h.manager.stop();
  const socket = { ev: new EventEmitter(), ended: false, end() { this.ended = true; } };
  finish({ socket, saveCreds() {} }); await starting;
  assert.equal(socket.ended, true); assert.equal(socket.ev.eventNames().length, 0);
  assert.equal(h.intervals.size, 0); assert.equal(h.retries.size, 0);
});
