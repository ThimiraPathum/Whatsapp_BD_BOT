'use strict';

// Birthday posts go out at 12:00 AM or not at all. The reps post missed ones by
// hand, so a late automatic post would be a duplicate. 18:30 UTC is midnight in Sri Lanka.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, REP, MAIN } = require('./helpers/app');

const PHOTO = 'https://drive.google.com/open?id=1';
const warnings = world => world.sent.filter(message => message.chat === REP && /^⚠️ \*/.test(message.text));
const status = world => world.rows('birthday_posts').map(post => post.status);
const last = messages => messages.at(-1)?.text || '';

/** A bot with posts waiting for 27 December, uploaded on the 23rd. */
async function scheduled(...names) {
  const world = createWorld(), app = await world.start();
  for (const name of names) await app.flyer(`/add ${name} | 2026-12-27`);
  assert.equal(world.rows('birthday_posts').length, names.length);
  return { world, app };
}
/** Let the timers run for a while; the clock moves with them. */
async function run(world, app, minutes) {
  for (let i = 0; i < minutes * 2; i++) { await app.tick(); world.now += 30000; }
}

const EXAMPLE = `⚠️ *උපන්දින පෝස්ටුව යැවීමට නොහැකි විය*
━━━━━━━━━━━━

👤 *Kasun Perera*
📅 27 December 2026
🕛 12:00 AM · SL Time

WhatsApp සම්බන්ධතාවය නොතිබීම හේතුවෙන් මෙම උපන්දින පෝස්ටුව නියමිත වේලාවට යැවීමට නොහැකි විය.

කරුණාකර Main Group එක පරීක්ෂා කර අවශ්‍ය නම් පෝස්ටුව manually යවන්න.`;

test('a birthday post goes out at 12:00 AM, once, with its picture', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  world.at('2026-12-26T18:29:30Z'); await app.tick();
  assert.equal(world.toMain().length, 0);
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 10);
  assert.equal(world.toMain().length, 1);
  assert.equal(world.toMain()[0].image.toString(), 'picture');
  assert.deepEqual(status(world), ['completed']);
  assert.equal(warnings(world).length, 0);
  assert.equal(world.files.size, 0);
});

test('several birthdays all go out, even when sending them takes longer than a minute', async () => {
  const names = ['Amal Silva', 'Bimal Silva', 'Chamal Silva', 'Dinal Silva', 'Eranga Silva'];
  const { world, app } = await scheduled(...names);
  world.sendFails = async chat => { if (chat === MAIN) world.now += 25000; };
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 5);
  assert.deepEqual(world.toMain().map(message => names.findIndex(name => message.text.includes(name.split(' ')[0]))), [0, 1, 2, 3, 4]);
  assert.ok(status(world).every(value => value === 'completed'));
  assert.equal(warnings(world).length, 0);
});

test('New Year: a post for 1 January goes out at the turn of the year', async () => {
  const world = createWorld(), app = await world.start();
  await app.flyer('/add Newyear Person | 2027-01-01');
  world.at('2026-12-31T18:30:02Z'); await run(world, app, 3);
  assert.equal(world.toMain().length, 1);
});

test('a short drop inside 12:00 AM is still in time', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  world.at('2026-12-26T18:29:58Z'); await app.disconnect();
  world.at('2026-12-26T18:30:01Z'); await app.tick();
  world.at('2026-12-26T18:30:40Z'); await app.reconnect();
  await run(world, app, 5);
  assert.equal(world.toMain().length, 1);
  assert.equal(warnings(world).length, 0);
});

test('disconnected at midnight, back at 12:01 AM: not sent, and one warning in the agreed wording', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  await app.disconnect();
  world.at('2026-12-26T18:30:02Z'); await app.tick();
  world.at('2026-12-26T18:30:32Z'); await app.tick();
  world.at('2026-12-26T18:31:00Z'); await app.reconnect();
  await run(world, app, 180);
  assert.equal(world.toMain().length, 0);
  assert.deepEqual(warnings(world).map(message => message.text), [EXAMPLE]);
  assert.deepEqual(status(world), ['missed']);
  assert.equal(world.files.size, 1); // The picture is kept.
});

test('back several hours later: one warning for each missed post, and nothing to the Main Group', async () => {
  const names = ['Amal Silva', 'Bimal Silva', 'Chamal Silva'];
  const { world, app } = await scheduled(...names);
  await app.disconnect();
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 2);
  assert.equal(warnings(world).length, 0);
  world.at('2026-12-27T03:00:00Z'); await app.reconnect(); await run(world, app, 60);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 3);
  for (const name of names) assert.equal(warnings(world).filter(message => message.text.includes(name)).length, 1);
});

test('restarts after midnight repeat neither the post nor the warning', async () => {
  const { world, app: first } = await scheduled('Kasun Perera');
  world.at('2026-12-26T18:30:02Z'); await first.tick();
  await first.flyer('/add Missed Person | 2026-12-28');
  for (const time of ['2026-12-26T18:30:30Z', '2026-12-26T18:45:00Z']) { world.at(time); await run(world, await world.start(), 2); }
  assert.equal(world.toMain().length, 1);
  assert.equal(warnings(world).length, 0);

  // Missed while offline; the process restarts before anyone could be told.
  let app = await world.start(); await app.disconnect();
  world.at('2026-12-27T18:30:02Z'); await run(world, app, 2);
  app = await world.start(); await run(world, app, 2);
  assert.equal(warnings(world).length, 0);
  await app.reconnect(); await run(world, app, 2);
  assert.equal(warnings(world).length, 1);
  assert.match(warnings(world)[0].text, /Missed Person[\s\S]*WhatsApp සම්බන්ධතාවය නොතිබීම/);
  for (let i = 0; i < 3; i++) await run(world, await world.start(), 2);
  assert.equal(warnings(world).length, 1);
  assert.equal(world.toMain().length, 1);
});

for (const [when, back] of [['the next morning', '2026-12-27T02:00:00Z'], ['three days later', '2026-12-30T06:00:00Z'], ['at 12:01 AM', '2026-12-26T18:31:00Z']]) {
  test(`bot not running at midnight, started ${when}: found at startup and reported once`, async () => {
    const { world } = await scheduled('Kasun Perera');
    world.at(back);
    await run(world, await world.start(), 3);
    await run(world, await world.start(), 3);
    assert.equal(world.toMain().length, 0);
    assert.equal(warnings(world).length, 1);
    assert.match(warnings(world)[0].text, /Kasun Perera[\s\S]*27 December 2026[\s\S]*12:00 AM[\s\S]*Bot එක ක්‍රියාත්මක නොවී තිබීම/);
    assert.deepEqual(status(world), ['missed']);
  });
}

test('paused at midnight: /resume does not send the post late', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  await app.text('/pause');
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 2);
  await app.text('/resume'); await run(world, app, 5);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 1);
  assert.match(warnings(world)[0].text, /\/pause/);
});

test('an uncertain send asks the reps to look, never claims failure, and is never repeated', async () => {
  const { world, app } = await scheduled('Kasun Perera', 'Nimal Silva');
  let attempts = 0;
  world.sendFails = chat => { if (chat === MAIN && ++attempts === 1) throw new Error('Connection Closed'); };
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 5);
  await run(world, await world.start(), 5);
  assert.equal(attempts, 2); // The second person's post still went out.
  assert.deepEqual(status(world), ['missed', 'completed']);
  assert.equal(warnings(world).length, 1);
  const { text } = warnings(world)[0];
  assert.match(text, /යැවුණාදැයි තහවුරු නැත[\s\S]*Kasun Perera[\s\S]*Main Group එක පරීක්ෂා කරන්න/);
  assert.doesNotMatch(text, /යැවීමට නොහැකි විය/);
  world.now += 6 * 60000; await run(world, world.app, 1);
  assert.equal(world.telegram.filter(message => message.startsWith('⚠️')).length, 1);
  assert.match(world.telegram.join(), /❓ Kasun Perera/);
});

test('when sending breaks after 12:00 AM is over, the rest are missed instead of sent late', async () => {
  const { world, app } = await scheduled('Amal Silva', 'Bimal Silva', 'Chamal Silva');
  let attempts = 0;
  world.sendFails = chat => { if (chat !== MAIN) return; world.now += 50000; if (++attempts === 2) throw new Error('timed out'); };
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 5);
  assert.equal(attempts, 2);
  assert.deepEqual(status(world), ['completed', 'missed', 'missed']);
  assert.equal(warnings(world).length, 2);
});

test('the process dying in the middle of a send counts as uncertain', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  world.sendFails = chat => (chat === MAIN ? new Promise(() => {}) : null);
  world.at('2026-12-26T18:30:02Z'); void app.tick(); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(world.sql.prepare("SELECT state FROM delivery_runs WHERE key='post:1'").get().state, 'in_progress');
  world.sendFails = null; world.at('2026-12-26T18:30:20Z'); // Restarted while it is still 12:00 AM.
  await run(world, await world.start(), 3); await run(world, await world.start(), 3);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 1);
  assert.match(warnings(world)[0].text, /තහවුරු නැත/);
});

test('a slow message just before midnight does not hold up the birthday post', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  await app.form({ name: 'Other Person', birthday: '2002-12-27', photoUrl: PHOTO });
  world.sendFails = chat => (chat === REP ? new Promise(() => {}) : null);
  world.at('2026-12-26T18:29:50Z'); await app.tick();
  world.at('2026-12-26T18:30:02Z'); await app.tick();
  assert.equal(world.toMain().length, 1);
});

test('a missing picture is reported once', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  world.files.clear();
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 3); await run(world, await world.start(), 3);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 1);
  assert.match(warnings(world)[0].text, /ෆ්ලයර් ඡායාරූපය/);
});

test('warnings cut off by a new disconnect continue later without repeats', async () => {
  const { world, app } = await scheduled('Amal Silva', 'Bimal Silva', 'Chamal Silva');
  await app.disconnect();
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 2);
  let sent = 0;
  world.sendFails = chat => { if (chat === REP && ++sent === 2) { app.sockets.at(-1).ws.isOpen = false; throw new Error('Connection Closed'); } };
  await app.reconnect(); await run(world, app, 1);
  assert.equal(warnings(world).length, 1);
  world.sendFails = null; app.sockets.at(-1).ws.isOpen = true;
  await run(world, app, 5); await run(world, await world.start(), 3);
  // The second warning may have arrived, so it is not repeated; /list still shows all three.
  assert.deepEqual(warnings(world).map(message => /(\w+) Silva/.exec(message.text)[1]), ['Amal', 'Chamal']);
  assert.match(last(await world.app.text('/list')), /· 3[\s\S]*Bimal Silva/);
});

test('/list keeps missed posts apart from waiting ones, for 30 days', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  await app.flyer('/add Later Person | 2027-03-03');
  await app.disconnect();
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 2); await app.reconnect();
  const list = last(await app.text('/list'));
  assert.match(list, /යැවීමට ඉතිරි · 1\*[\s\S]*Later Person[\s\S]*නොයැවුණු හෝ තහවුරු නැති පෝස්ටු · 1\*[\s\S]*Kasun Perera[\s\S]*WhatsApp සම්බන්ධතාවය/);
  assert.equal(app.db.getPendingForToday('2026-12-27').length, 0);
  assert.equal((await app.text('/tonight')).some(message => message.text.includes('Kasun')), false);
  world.at('2027-02-10T06:00:00Z');
  assert.doesNotMatch(last(await app.text('/list')), /Kasun Perera/);
  assert.deepEqual(status(world), ['missed', 'pending']);
});

test('/send and /done do not exist, and nothing mentions them', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  await app.disconnect(); world.at('2026-12-26T18:30:02Z'); await run(world, app, 12); await app.reconnect();
  for (const command of ['/send 1', '/send 1 force', '/done 1']) assert.match(last(await app.text(command)), /^\*❓/);
  await app.text('/help'); await app.text('/list');
  assert.equal(world.toMain().length, 0);
  assert.doesNotMatch(world.sent.map(message => message.text).concat(world.telegram).join('\n'), /\/send|\/done/);
});

test('/dispatch still sends tomorrow\'s posts early, and midnight does not repeat them', async () => {
  const { world, app } = await scheduled('Kasun Perera', 'Nimal Silva');
  world.at('2026-12-26T10:00:00Z');
  assert.match(last(await app.text('/dispatch')), /· 2/);
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 3);
  assert.equal(world.toMain().length, 2);
  assert.equal(warnings(world).length, 0);
});

test('an uncertain /dispatch is not repeated at midnight', async () => {
  const { world, app } = await scheduled('Kasun Perera');
  world.at('2026-12-26T10:00:00Z');
  world.sendFails = chat => { if (chat === MAIN) throw new Error('Connection Closed'); };
  await app.text('/dispatch'); world.sendFails = null; await run(world, app, 2);
  world.at('2026-12-26T18:30:02Z'); await run(world, app, 3);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 1);
});

test('same-day flyers still wait for 👍; without one they are neither sent nor warned about', async () => {
  const world = createWorld(), app = await world.start();
  const [approved] = await app.flyer('/add Approved Person | 2026-12-23');
  await app.flyer('/add Silent Person | 2026-12-23');
  await run(world, app, 3);
  assert.equal(world.toMain().length, 0);
  await app.react(approved.key, '👍');
  assert.equal(world.toMain().length, 1);
  world.at('2026-12-23T18:30:02Z'); await run(world, app, 3);
  assert.equal(world.toMain().length, 1);
  assert.equal(warnings(world).length, 0);
  assert.deepEqual(status(world), ['completed', 'missed']);
  assert.match(last(await app.text('/list')), /Silent Person[\s\S]*👍/);
});

test('an uncertain 👍 approval gives one warning and is not sent again', async () => {
  const world = createWorld(), app = await world.start();
  const [prompt] = await app.flyer('/add Today Person | 2026-12-23');
  world.sendFails = chat => { if (chat === MAIN) throw new Error('Connection Closed'); };
  await app.react(prompt.key, '👍'); world.sendFails = null;
  await run(world, app, 2); await app.react(prompt.key, '👍'); await run(world, app, 2);
  assert.equal(world.toMain().length, 0);
  assert.equal(warnings(world).length, 1);
  assert.match(warnings(world)[0].text, /👍 අනුමැතියෙන් පසු/);
  assert.doesNotMatch(warnings(world)[0].text, /12:00 AM/);
});

/** A database as the version now on the server leaves it. */
function oldDatabase(world, posts) {
  world.sql.exec(`
    CREATE TABLE birthday_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, birthday TEXT NOT NULL, image_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', msg_id TEXT, chat_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), posted_at TEXT);
    CREATE TABLE delivery_runs (key TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, message_id TEXT, detail TEXT);
    CREATE TABLE scheduler_alerts (key TEXT PRIMARY KEY, detail TEXT NOT NULL, created_at TEXT NOT NULL);`);
  const insert = world.sql.prepare("INSERT INTO birthday_posts(name,birthday,image_path,status,created_at) VALUES (?,?,'old.jpg',?,'2026-10-01 05:00:00')");
  for (const post of posts) insert.run(...post);
  world.files.set('old.jpg', Buffer.from('picture'));
}

test('upgrading: old unsent, uncertain and failed posts are kept without any warning', async () => {
  const world = createWorld();
  oldDatabase(world, [['Old Pending', '2026-11-20', 'pending'], ['Old Uncertain', '2026-11-21', 'pending'], ['Old Failed', '2026-11-01', 'failed'],
    ['Old Done', '2026-12-19', 'completed'], ['Old Format', '20/10/2026', 'pending'], ['Next Person', '2026-12-27', 'pending']]);
  world.sql.exec(`INSERT INTO delivery_runs VALUES ('post:2','birthday','ambiguous',1,'2026-11-20T18:30:05.000Z',NULL,'Send outcome unknown; review before retry');
    INSERT INTO scheduler_alerts VALUES ('post:2','Send outcome unknown; no automatic retry','2026-11-20T18:30:05.000Z')`);
  for (let i = 0; i < 3; i++) await run(world, await world.start(), 15);
  assert.deepEqual(world.sent, []);
  assert.deepEqual(world.telegram, []);
  assert.deepEqual(status(world), ['missed', 'missed', 'failed', 'completed', 'missed', 'pending']);
  world.at('2026-12-26T18:30:02Z'); await run(world, world.app, 3);
  assert.equal(world.toMain().length, 1);
  assert.match(world.toMain()[0].text, /Next/);
  assert.equal(warnings(world).length, 0);
});

test("upgrading on a birthday that was missed that same night does warn, because it can still be posted", async () => {
  const world = createWorld('2026-12-27T04:00:00Z');
  oldDatabase(world, [['Yesterday Person', '2026-12-26', 'pending'], ['Today Person', '2026-12-27', 'pending']]);
  for (let i = 0; i < 2; i++) await run(world, await world.start(), 3);
  assert.equal(world.toMain().length, 0);
  assert.deepEqual(warnings(world).map(message => /(\w+) Person/.exec(message.text)[1]), ['Today']);
});
