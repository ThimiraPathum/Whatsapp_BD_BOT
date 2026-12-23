'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, REP, MAIN, ADMIN, MEMBER } = require('./helpers/app');

const PHOTO = 'https://drive.google.com/open?id=1';
const last = messages => messages.at(-1)?.text || '';

test('dates that would never be sent are refused, and nothing is stored', async () => {
  const world = createWorld(), app = await world.start();
  for (const date of ['20/10/2027', '2027-02-31', '2027-1-5', '2026-12-22', '2037-01-20', '']) {
    assert.match(last(await app.flyer(`/add Nimal Silva | ${date}`)), /⚠️/, date);
  }
  assert.equal(world.rows('birthday_posts').length, 0);
  assert.equal(world.files.size, 0);
  assert.match(last(await app.flyer('/add Nimal Silva | 2027-10-20')), /20 Oct 2027/);
  assert.equal(world.rows('birthday_posts').length, 1);
});

test('a January flyer uploaded in December goes out next January, once', async () => {
  const world = createWorld(), app = await world.start();
  world.vision = { status: 'OK', name: 'Kasun Perera', birthday: '2026-01-05' }; // The AI fills in the current year.
  assert.match(last(await app.flyer('')), /05 Jan 2027/);
  world.at('2027-01-04T18:29:30Z'); await app.tick();
  assert.equal(world.toMain().length, 0);
  world.at('2027-01-04T18:30:10Z'); await app.tick(); await app.tick();
  assert.equal(world.toMain().length, 1);
  assert.equal(world.toMain()[0].mimetype, 'image/jpeg');
  assert.equal(world.rows('birthday_posts')[0].status, 'completed');
});

test('an AI date that has passed, or is not a date, is refused and its picture removed', async () => {
  const world = createWorld(), app = await world.start();
  for (const birthday of ['2026-12-20', '20 October']) {
    world.vision = { status: 'OK', name: 'Kasun Perera', birthday };
    assert.match(last(await app.flyer('')), /⚠️/);
  }
  assert.equal(world.rows('birthday_posts').length, 0);
  assert.equal(world.files.size, 0);
});

test('capital letters, picture files and disappearing messages all work', async () => {
  const world = createWorld(), app = await world.start();
  assert.match(last(await app.flyer('/Add Sunil Silva | 2027-05-05')), /05 May 2027/);
  const file = (mimetype, caption) => app.message({ ephemeralMessage: { message: { documentWithCaptionMessage: { message: { documentMessage: { mimetype, caption } } } } } });
  assert.match(last(await file('image/png', '/ADD Amara Silva | 2027-05-06')), /06 May 2027/);
  assert.match(world.rows('birthday_posts')[1].image_path, /\.png$/);
  assert.match(last(await file('image/heic', '')), /JPG \/ PNG/);
  assert.equal((await file('application/pdf', '')).length, 0);
  assert.match(last(await app.message({ ephemeralMessage: { message: { conversation: '/HELP' } } })), /\/cancel 18/);
  world.at('2027-05-05T18:30:10Z'); await app.tick();
  assert.equal(world.toMain().at(-1).mimetype, 'image/png');
});

test('the same person typed in different capitals is scheduled once', async () => {
  const world = createWorld(), app = await world.start();
  await app.flyer('/add Dupe Person | 2027-06-06');
  assert.match(last(await app.flyer('/add DUPE  PERSON | 2027-06-06')), /👀/);
  assert.equal(world.rows('birthday_posts').length, 1);
  assert.equal(world.files.size, 1);
});

test('a same-day post can be approved after a restart, with any skin tone', async () => {
  const world = createWorld(); let app = await world.start();
  const [prompt] = await app.flyer('/add Tharu Today | 2026-12-23');
  app = await world.start();
  await app.react(prompt.key, '😂');
  assert.equal(world.toMain().length, 0);
  await app.react(prompt.key, '👍🏽');
  assert.equal(world.toMain().length, 1);
  assert.equal(world.sent.at(-1).edit.id, prompt.key.id);
  await app.react(prompt.key, '👍');
  assert.equal(world.toMain().length, 1);
});

test('two reps approving at the same moment send one post and see no error', async () => {
  const world = createWorld(), app = await world.start();
  const [prompt] = await app.flyer('/add Tharu Today | 2026-12-23');
  const from = world.sent.length;
  await Promise.all([app.react(prompt.key, '👍'), app.react(prompt.key, '👍🏿')]);
  assert.equal(world.toMain().length, 1);
  assert.deepEqual(world.sent.slice(from).filter(message => message.chat === REP).map(message => message.text.slice(0, 2)), ['*✅']);
});

test('an approval while paused can be given again later; ❌ cancels', async () => {
  const world = createWorld(), app = await world.start();
  const [prompt] = await app.flyer('/add Tharu Today | 2026-12-23');
  await app.text('/pause');
  await app.react(prompt.key, '👍');
  assert.match(world.sent.at(-1).text, /තවම යවා නැත[\s\S]*\/resume/);
  await app.text('/resume');
  await app.react(prompt.key, '👍');
  assert.equal(world.toMain().length, 1);
  const [second] = await app.flyer('/add Other Today | 2026-12-23');
  await app.react(second.key, '❌');
  assert.equal(world.rows('birthday_posts').length, 1);
  await app.react(second.key, '👍');
  assert.equal(world.toMain().length, 1);
});

test('after /cancel the flyer is needed again, in /status and in the nightly reminder', async () => {
  const world = createWorld(), app = await world.start();
  await app.form({ name: 'W.A. Gayan Kumara', birthday: '2002-12-25', photoUrl: PHOTO });
  await app.flyer('/add Gayan Kumara | 2026-12-25');
  assert.equal(world.rows('form_submissions')[0].status, 'designed');
  assert.match(last(await app.text('/status')), /නිම කළ ෆ්ලයර් · 1/);
  await app.text('/cancel 1');
  assert.equal(world.rows('form_submissions')[0].status, 'pending_design');
  assert.match(last(await app.text('/status')), /සැකසිය යුතු ෆ්ලයර් · 1/);
  world.at('2026-12-24T15:30:10Z'); await app.tick();
  assert.match(world.sent.at(-1).text, /🚨[\s\S]*Gayan Kumara/);
});

for (const restart of [false, true]) test(`last year's flyer does not hide next year's reminder (restart: ${restart})`, async () => {
  const world = createWorld('2026-09-30T06:00:00Z'); let app = await world.start();
  for (const [name, birthday] of [['October Person', '2002-10-20'], ['Newyear Person', '2002-01-01']]) await app.form({ name, birthday, photoUrl: PHOTO });
  await app.flyer('/add October Person | 2026-10-20'); await app.flyer('/add Newyear Person | 2027-01-01');
  const preview = async (eve, name) => {
    world.at(`${eve}T15:30:10Z`); if (restart) app = await world.start();
    const from = world.sent.length; await app.tick(); if (!world.sent.slice(from).length) await app.tick();
    return world.sent.filter(message => message.text.includes('🚨') && message.text.includes(name)).length;
  };
  assert.equal(await preview('2026-10-19', 'October Person'), 0);
  assert.equal(await preview('2026-12-31', 'Newyear Person'), 0);
  assert.equal(await preview('2027-10-19', 'October Person'), 1);
  assert.equal(await preview('2027-12-31', 'Newyear Person'), 1);
  // The sheet sending the same person again next year must not create a second form.
  await app.form({ name: 'october person', birthday: '2002-10-20', photoUrl: PHOTO });
  assert.equal(world.rows('form_submissions').length, 2);
});

test('only a group admin can clear the forms, and a backup is taken first', async () => {
  const world = createWorld(), app = await world.start();
  await app.form({ name: 'Kept Person', birthday: '2002-07-07', photoUrl: PHOTO });
  const backups = world.backups;
  assert.match(last(await app.text('/clear-form', { from: MEMBER })), /🔒/);
  world.metadataFails = true;
  assert.match(last(await app.text('/clear-form', { from: ADMIN })), /🔒/);
  world.metadataFails = false; world.backupFails = true;
  assert.match(last(await app.text('/clear-form', { from: ADMIN })), /⚠️/);
  assert.equal(world.rows('form_submissions').length, 1);
  world.backupFails = false;
  assert.match(last(await app.text('/Clear-Form', { from: ADMIN })), /🧹/);
  assert.equal(world.rows('form_submissions').length, 0);
  assert.equal(world.backups, backups + 1);
});

test('forms: a birthday today stays today, and strangers cannot add one', async () => {
  const world = createWorld(), app = await world.start();
  assert.equal((await app.form({ name: 'Stranger', birthday: '2002-12-28', photoUrl: PHOTO }, 'guess')).status, 401);
  assert.equal(world.sent.length, 0);
  assert.equal((await app.form({ name: 'Today Person', birthday: '2002-12-23', photoUrl: PHOTO })).status, 200);
  assert.deepEqual(world.rows('form_submissions').map(form => form.birthday), ['2026-12-23']);
  assert.match(last(world.sent), /Today Person/);
});

test('messages in other chats are left unread', async () => {
  const world = createWorld(), app = await world.start();
  await app.text('hi', { chat: '94700000000@s.whatsapp.net' }); await app.text('hi', { chat: MAIN });
  assert.deepEqual(world.read, []);
  assert.match(last(await app.text('/id', { chat: MAIN })), /main@g\.us/);
  await app.text('hi');
  assert.deepEqual(world.read, [REP]);
});

test('/status uses the Sri Lankan month and shows the year', async () => {
  const world = createWorld('2026-12-31T19:00:00Z'), app = await world.start(); // 00:30 on 1 January in Sri Lanka.
  assert.match(last(await app.text('/status')), /2027 ජනවාරි/);
  world.at('2026-12-23T06:00:00Z');
  assert.match(last(await app.text('/status')), /2026 දෙසැම්බර්/);
  assert.match(last(await app.text('/status next')), /2027 ජනවාරි/);
  assert.match(last(await app.text('/status 10')), /2027 ඔක්තෝබර්/);
  for (const bad of ['13', '0', 'abc', '-1']) assert.match(last(await app.text(`/status ${bad}`)), /⚠️/, bad);
});

test('Telegram: a real outage is reported once, reminded, and closed; short drops are not', async () => {
  const world = createWorld(); let app = await world.start();
  await app.tick(); await app.disconnect(); await app.tick();
  world.now += 4 * 60000; await app.tick();
  assert.deepEqual(world.telegram, []);
  world.now += 90000; world.telegramWorks = false; await app.tick();
  world.telegramWorks = true; await app.tick();
  assert.deepEqual(world.telegram, []); // Waits a minute before trying Telegram again.
  world.now += 61000; await app.tick(); await app.tick();
  assert.equal(world.telegram.length, 1);
  assert.match(world.telegram[0], /🔴/);
  world.now += 3600000; app = await world.start(); await app.tick(); // Restarted while still offline.
  assert.equal(world.telegram.length, 1);
  world.now += 5.2 * 3600000; await app.tick();
  assert.equal(world.telegram.filter(text => text.includes('🔴')).length, 2);
  await app.reconnect(); await app.tick(); await app.tick();
  assert.equal(world.telegram.filter(text => text.includes('🟢')).length, 1);
  assert.doesNotMatch(world.logs.join(), /bottoken/);
});

test('Telegram: a WhatsApp logout is reported straight away', async () => {
  const world = createWorld(), app = await world.start();
  await app.disconnect(401); await app.tick();
  assert.equal(world.telegram.length, 1);
  assert.match(world.telegram[0], /log out[\s\S]*QR/);
});

test('Telegram: the nightly reminder and missed posts still reach someone during an outage', async () => {
  const world = createWorld('2026-12-26T06:00:00Z'), app = await world.start();
  await app.flyer('/add Ready Person | 2026-12-27');
  await app.form({ name: 'Missing Person', birthday: '2002-12-27', photoUrl: PHOTO });
  await app.disconnect();
  world.at('2026-12-26T15:30:10Z'); await app.tick();
  world.at('2026-12-26T15:36:00Z'); await app.tick(); await app.tick();
  const nightly = world.telegram.filter(text => text.includes('🌙'));
  assert.equal(nightly.length, 1);
  assert.match(nightly[0], /Ready Person[\s\S]*Missing Person/);
  world.at('2026-12-26T18:30:10Z'); await app.tick();
  world.at('2026-12-26T20:31:00Z'); await app.tick();
  world.at('2026-12-26T20:37:00Z'); await app.tick(); await app.tick();
  assert.equal(world.telegram.filter(text => text.includes('⏰ Ready Person')).length, 1);
});

test('Telegram: without a token the bot runs as before and says so in the log', async () => {
  const world = createWorld(), app = await world.start({ TELEGRAM_BOT_TOKEN: '', FORM_SECRET: '' });
  await app.disconnect(401); await app.tick();
  assert.deepEqual(world.telegram, []);
  assert.match(world.logs.join(), /Telegram is not set up/);
  assert.equal((await app.form({ name: 'A', birthday: '2002-12-27', photoUrl: PHOTO })).status, 503);
});

test('a crash is logged with its reason and reported, even when WhatsApp hangs', async () => {
  const world = createWorld(), app = await world.start();
  world.sendFails = () => new Promise(() => {});
  const crash = app.handlers.uncaughtException(new Error('disk is full'));
  void app.handlers.unhandledRejection('second problem');
  await new Promise(setImmediate);
  assert.match(world.logs.join(), /disk is full/);
  assert.match(world.telegram.join(), /🚨[\s\S]*disk is full/);
  assert.deepEqual(app.exits, []);
  app.timeouts.at(-1)(); await crash;
  assert.deepEqual(app.exits, [1]);
});

test('upgrading keeps every existing post, form, delivery and setting, and sends no old alerts', async () => {
  const world = createWorld();
  world.sql.exec(`
    CREATE TABLE birthday_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, birthday TEXT NOT NULL, image_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', msg_id TEXT, chat_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), posted_at TEXT);
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE form_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, birthday TEXT NOT NULL, photo_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_design', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE delivery_runs (key TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, message_id TEXT, detail TEXT);
    CREATE TABLE scheduler_alerts (key TEXT PRIMARY KEY, detail TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO birthday_posts VALUES
      (1,'Old Person','2026-10-20','old.jpg','completed','m','c','2026-10-01 05:00:00','2026-10-19 18:30:05'),
      (2,'Lost Person','2026-11-01','lost.jpg','failed','m','c','2026-10-30 05:00:00',NULL),
      (3,'Next Person','2027-01-20','next.jpg','pending','m','c','2026-12-20 05:00:00',NULL);
    INSERT INTO config VALUES ('is_paused','false');
    INSERT INTO form_submissions VALUES (1,'Old Person','2026-10-20','u','designed','2026-09-26 05:00:00'),
      (2,'Lost Person ','2026-11-01','u','designed','2026-09-26 05:00:00'), (3,'Later Person','2027-03-03','u','pending_design','2026-09-26 05:00:00');
    INSERT INTO delivery_runs VALUES ('post:1','birthday','completed',1,'2026-10-19T18:30:05.000Z','x',NULL);
    INSERT INTO scheduler_alerts VALUES ('preview-run:2026-12-01','Preview incomplete; inspect delivery results before manual action','2026-12-01T15:30:00.000Z');`);
  world.files.set('next.jpg', Buffer.from('picture'));
  const tables = ['birthday_posts', 'config', 'form_submissions', 'scheduler_alerts'];
  const snapshot = () => JSON.stringify(tables.map(table => world.sql.prepare(`SELECT * FROM ${table}`).all()));
  const before = snapshot();
  let app = await world.start(); await app.tick();
  world.at('2027-01-02T06:00:00Z'); app = await world.start(); await app.tick(); // Into the new year.
  assert.equal(snapshot(), before);
  assert.deepEqual(world.telegram, []);
  assert.equal(world.sql.prepare("SELECT state FROM delivery_runs WHERE key='post:1'").get().state, 'completed');
  world.at('2027-01-19T18:30:10Z'); await app.tick();
  assert.equal(world.toMain().length, 1);
  assert.equal(world.toMain()[0].image.toString(), 'picture');
});

test('two flyers arriving in the same instant keep separate pictures', async () => {
  const world = createWorld(), app = await world.start();
  await Promise.all([app.flyer('/add One Person | 2027-06-06'), app.flyer('/add Two Person | 2027-06-06')]);
  assert.equal(new Set(world.rows('birthday_posts').map(post => post.image_path)).size, 2);
  assert.equal(world.files.size, 2);
});
