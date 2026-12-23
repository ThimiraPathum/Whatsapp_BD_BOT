'use strict';

// Runs the whole bot against a fake WhatsApp, Telegram, AI, disk and clock.
// The database is in memory. Nothing here can reach the real data folder,
// session, photos or network.

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '../..');
const REP = 'rep@g.us', MAIN = 'main@g.us', ADMIN = 'admin@lid', MEMBER = 'member@lid';
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(setImmediate); };

function createWorld(startsAt = '2026-12-23T06:00:00Z') {
  const world = {
    now: Date.parse(startsAt), sql: new Database(':memory:'), files: new Map(), backups: 0, backupFails: false,
    sent: [], read: [], telegram: [], telegramWorks: true, logs: [], online: true, sendFails: null,
    vision: { status: 'OK', name: 'Kasun Perera', birthday: '2027-01-05' }, metadataFails: false, app: null,
  };
  // SQLite has its own clock. Rows must be stamped with the simulated time instead.
  world.sql.function('datetime', _ => new Date(world.now).toISOString().slice(0, 19).replace('T', ' '));
  world.sql.backup = async () => { if (world.backupFails) throw new Error('disk full'); world.backups++; };
  world.FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [world.now])); }
    static now() { return world.now; }
  };
  world.at = iso => { world.now = Date.parse(iso); };
  world.rows = table => world.sql.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  world.toMain = () => world.sent.filter(message => message.chat === MAIN);
  world.start = env => startApp(world, env);
  return world;
}

const fakeFs = world => ({
  existsSync: file => world.files.has(file) || !/\.(jpg|png|db)$/.test(file),
  writeFileSync: (file, data) => world.files.set(file, data),
  readFileSync: file => world.files.get(file),
  unlinkSync: file => world.files.delete(file),
  mkdirSync() {}, renameSync() {}, readdirSync: () => [],
});

async function startApp(world, env = {}) {
  const sockets = [], intervals = [], timeouts = [], handlers = {}, routes = {}, exits = [];
  let nextId = world.sent.length;

  function makeSocket() {
    const socket = { ev: new EventEmitter(), ws: { isOpen: true }, end() {}, async sendPresenceUpdate() {},
      async readMessages(keys) { world.read.push(keys[0].remoteJid); },
      async groupMetadata() {
        if (world.metadataFails) throw new Error('timed out');
        return { participants: [{ id: ADMIN, admin: 'admin' }, { id: MEMBER, admin: null }] };
      },
      async sendMessage(chat, content) {
        if (world.sendFails) await world.sendFails(chat, content);
        await new Promise(setImmediate);
        const key = { remoteJid: chat, fromMe: true, id: `BOT${++nextId}` };
        world.sent.push({ chat, key, text: content.text || content.caption, ...content });
        return { key };
      } };
    sockets.push(socket);
    if (world.online) setImmediate(() => socket.ev.emit('connection.update', { connection: 'open' }));
    return socket;
  }

  const fakes = {
    fs: fakeFs(world), dotenv: { config() {} }, 'qrcode-terminal': { generate() {} }, pino: () => ({}),
    'better-sqlite3': function () { return world.sql; },
    'node-cron': { schedule: () => ({ destroy() {}, on() {} }) },
    './vision': { extractBirthdayDetails: async () => world.vision },
    './safe-logging': { protectSessionLogs() {} },
    express: Object.assign(() => ({ use() {}, listen() {}, get(route, fn) { routes[route] = fn; }, post(route, fn) { routes[route] = fn; } }), { json: () => {} }),
    '@whiskeysockets/baileys': { default: makeSocket, DisconnectReason: { loggedOut: 401 },
      useMultiFileAuthState: async () => ({ state: {}, saveCreds() {} }),
      fetchLatestWaWebVersion: async () => ({ isLatest: true, version: [2, 3000, 1] }),
      downloadMediaMessage: async () => Buffer.from('picture') },
  };
  const timers = {
    setInterval(fn) { intervals.push(fn); return { unref() {} }; }, clearInterval() {},
    setTimeout(fn, ms) { if (ms <= 3000) setImmediate(fn); else timeouts.push(Object.assign(() => fn(), { ms })); return { unref() {} }; }, clearTimeout() {},
    fetch: async (url, options) => {
      if (!world.telegramWorks) throw new Error(`failed: ${url}`);
      world.telegram.push(JSON.parse(options.body).text);
      return { ok: true, status: 200 };
    },
  };
  const fakeProcess = { env: { GROQ_API_KEY: 'x', REP_GROUP_ID: REP, MAIN_GROUP_ID: MAIN, TIMEZONE: 'Asia/Colombo', FORM_SECRET: 'secret',
    TELEGRAM_BOT_TOKEN: 'token', TELEGRAM_CHAT_ID: '1', ...env }, on(event, fn) { handlers[event] = fn; }, once() {}, exit(code) { exits.push(code); } };
  const record = (...args) => world.logs.push(args.map(String).join(' '));
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const require_ = name => {
      const short = name.replace('./src/', './');
      if (short in fakes) return fakes[short];
      return name.startsWith('.') ? load(path.join(ROOT, 'src', `${short.slice(2)}.js`)) : require(name);
    };
    new Function('module', 'exports', 'require', '__dirname', 'process', 'console', 'Date', 'setTimeout', 'globalThis', 'global',
      fs.readFileSync(file, 'utf8'))(module, module.exports, require_, path.dirname(file), fakeProcess,
      { log: record, warn: record, error: record }, world.FakeDate, timers.setTimeout, timers, {});
    return module.exports;
  }
  load(path.join(ROOT, 'index.js'));
  await settle();

  const app = {
    db: load(path.join(ROOT, 'src/database.js')), sockets, handlers, exits, timeouts,
    async message(content, { chat = REP, from = MEMBER } = {}) {
      const before = world.sent.length;
      sockets.at(-1).ev.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: chat, participant: from, fromMe: false, id: `IN${++nextId}` }, message: content }] });
      await settle();
      return world.sent.slice(before);
    },
    text: (text, options) => app.message({ conversation: text }, options),
    flyer: caption => app.message({ imageMessage: { mimetype: 'image/jpeg', caption } }),
    react: (key, emoji) => app.message({ reactionMessage: { key: { id: key.id }, text: emoji } }),
    /** What the 30-second timers do: connection watchdog, scheduler and alerts. */
    async tick() { for (const fn of intervals) fn(); await settle(); },
    async disconnect(statusCode = 428) {
      world.online = false;
      sockets.at(-1).ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } });
      await settle();
    },
    async reconnect() {
      world.online = true;
      // The bot waits 4 to 60 seconds before trying again; end those waits now.
      for (const wait of timeouts.splice(0)) if ([4000, 8000, 16000, 32000, 60000].includes(wait.ms)) wait(); else timeouts.push(wait);
      await settle();
      sockets.at(-1).ev.emit('connection.update', { connection: 'open' });
      await settle();
    },
    async form(body, secret = 'secret') {
      let status = 200, answer;
      const res = { status(code) { status = code; return res; }, json(value) { answer = value; } };
      await routes['/api/submit-form']({ headers: { 'x-form-secret': secret }, body }, res);
      await settle();
      return { status, answer };
    },
  };
  world.app = app;
  return app;
}

module.exports = { createWorld, settle, REP, MAIN, ADMIN, MEMBER };
