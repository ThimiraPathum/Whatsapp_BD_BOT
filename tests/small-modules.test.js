'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const dates = require('../src/dates');
const { sameName, samePerson } = require('../src/names');
const { unwrap, pictureOf, isOtherPicture, textOf, plainEmoji, isGroupAdmin } = require('../src/incoming');
const { createTelegram } = require('../src/telegram');
const { createFormHandler } = require('../src/form-api');

test('only days that exist are accepted as dates', () => {
  for (const good of ['2027-01-20', '2028-02-29']) assert.equal(dates.isRealDate(good), true, good);
  for (const bad of ['20/10/2027', '2027-2-3', '2027-02-31', '2027-02-29', '2027-13-01', '', null, 20270120]) assert.equal(dates.isRealDate(bad), false, String(bad));
});

test('"today" follows Sri Lanka time, not the server clock', () => {
  assert.equal(dates.localDate(new Date('2026-12-31T18:29:00Z')), '2026-12-31');
  assert.equal(dates.localDate(new Date('2026-12-31T18:30:00Z')), '2027-01-01');
});

test('a birthday today is this year; a passed one is next year', () => {
  assert.equal(dates.upcomingDate('2003-12-23', '2026-12-23'), '2026-12-23');
  assert.equal(dates.upcomingDate('2003-12-22', '2026-12-23'), '2027-12-22');
  assert.equal(dates.upcomingDate('2004-02-29', '2026-12-23'), '2027-02-28');
  assert.equal(dates.upcomingDate('2004-02-29', '2027-12-23'), '2028-02-29');
});

test('a date without a year is the occurrence closest to today', () => {
  assert.equal(dates.nearestDate('2026-01-05', '2026-12-23'), '2027-01-05');
  assert.equal(dates.nearestDate('2027-12-30', '2027-01-02'), '2026-12-30');
  assert.equal(dates.nearestDate('2026-12-23', '2026-12-23'), '2026-12-23');
});

test('dates from Google Sheets are read in Sri Lanka time', () => {
  assert.equal(dates.dateFromSheet('2003-09-03T18:00:00.000Z', 'Asia/Colombo'), '2003-09-04'); // UTC+6 in 2003
  assert.equal(dates.dateFromSheet('2010-09-03T18:30:00.000Z', 'Asia/Colombo'), '2010-09-04');
  assert.equal(dates.dateFromSheet(' 2003-09-03 ', 'Asia/Colombo'), '2003-09-03');
  for (const bad of ['3/9/2003', '2003-02-31', 'Tnonsense+05:30', 5, {}]) assert.equal(dates.dateFromSheet(bad, 'Asia/Colombo'), null);
});

test('names match despite capitals, spacing and initials, but not across different people', () => {
  assert.equal(sameName('Dupe Person', ' DUPE   PERSON '), true);
  assert.equal(sameName('Kasun Perera', 'Kasun Silva'), false);
  assert.equal(sameName('...', '---'), false);
  for (const [form, flyer] of [['W.A. Kasun Perera', 'Kasun Perera'], ['Kasun Perera', 'KASUN'], ['Kasun', 'Kasun Perera'], ['කසුන් පෙරේරා', 'කසුන් පෙරේරා ']]) {
    assert.equal(samePerson(form, flyer), true, `${form} / ${flyer}`);
  }
  for (const [form, flyer] of [['Nimal Silva', 'Kasun Silva'], ['K. Perera', 'K. Silva'], ['Amal', '']]) assert.equal(samePerson(form, flyer), false, `${form} / ${flyer}`);
});

test('messages are read through disappearing-message and document wrappers', () => {
  assert.equal(textOf(unwrap({ ephemeralMessage: { message: { conversation: ' /help ' } } })), '/help');
  const file = unwrap({ ephemeralMessage: { message: { documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'image/png', caption: '/add A | B' } } } } } });
  assert.equal(pictureOf(file).mimetype, 'image/png');
  assert.equal(textOf(file), '/add A | B');
  assert.equal(pictureOf({ documentMessage: { mimetype: 'application/pdf' } }), null);
  assert.equal(isOtherPicture({ documentMessage: { mimetype: 'image/heic' } }), true);
  assert.equal(isOtherPicture({ documentMessage: { mimetype: 'application/pdf' } }), false);
  assert.equal(unwrap(undefined), undefined);
});

test('every skin tone of a thumbs up is a thumbs up', () => {
  for (const emoji of ['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿']) assert.equal(plainEmoji(emoji), '👍');
  assert.equal(plainEmoji('👎🏽'), '👎');
  assert.equal(plainEmoji(''), '');
});

test('group admins are recognised by private ID or phone number, on any device', () => {
  const group = { participants: [{ id: '1@lid', phoneNumber: '94@s.whatsapp.net', admin: 'superadmin' }, { id: '2@lid', admin: null }] };
  assert.equal(isGroupAdmin(group, { participant: '1:12@lid' }), true);
  assert.equal(isGroupAdmin(group, { participant: '9@lid', participantAlt: '94@s.whatsapp.net' }), true);
  assert.equal(isGroupAdmin(group, { participant: '2@lid' }), false);
  assert.equal(isGroupAdmin(group, {}), false);
  assert.equal(isGroupAdmin(undefined, { participant: '1@lid' }), false);
});

test('Telegram failures are reported as false and never print the token', async t => {
  const printed = [];
  t.mock.method(console, 'warn', line => printed.push(line));
  const send = fetch => createTelegram({ token: 'SECRET', chatId: '1', fetch }).send('hello');
  assert.equal(await send(async () => ({ ok: true })), true);
  assert.equal(await send(async () => ({ ok: false, status: 401 })), false);
  assert.equal(await send(async url => { throw new Error(url); }), false);
  assert.equal(printed.length, 2);
  assert.doesNotMatch(printed.join(), /SECRET/);
  const off = createTelegram({ token: '', chatId: '1', fetch: () => assert.fail('must not send') });
  assert.equal(off.configured, false);
  assert.equal(await off.send('hello'), false);
});

test('the form address over real HTTP: password, checks, size limit and duplicates', async () => {
  const saved = [], told = [];
  const db = { findFormSubmission: form => saved.find(row => row.name === form.name), insertFormSubmission: form => { if (!saved.some(row => row.name === form.name)) saved.push(form); } };
  let tellFails = false;
  const options = { db, timezone: 'Asia/Colombo', clock: () => new Date('2026-12-23T06:00:00Z'), onNewForm: async form => { told.push(form); if (tellFails) throw new Error('offline'); } };
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.post('/form', createFormHandler({ ...options, secret: 'secret' }));
  app.post('/unset', createFormHandler({ ...options, secret: undefined }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const post = async (body, secret, route = 'form') => (await fetch(`http://127.0.0.1:${server.address().port}/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(secret && { 'x-form-secret': secret }) }, body: JSON.stringify(body) })).status;
  const form = { name: 'Kasun', birthday: '2003-12-28', photoUrl: 'https://drive.google.com/open?id=1' };
  try {
    assert.equal(await post(form), 401);
    assert.equal(await post(form, 'wrong'), 401);
    assert.equal(await post(form, '', 'unset'), 503);
    assert.equal(await post(form, 'anything', 'unset'), 503);
    for (const bad of [{ ...form, name: '' }, { ...form, name: { a: 1 } }, { ...form, name: 'x'.repeat(121) }, { ...form, birthday: '28/12/2003' },
      { ...form, birthday: ['2003-12-28'] }, { ...form, photoUrl: 'javascript:alert(1)' }, { ...form, photoUrl: 'https://a.b/ c' }, {}]) {
      assert.equal(await post(bad, 'secret'), 400, JSON.stringify(bad).slice(0, 80));
    }
    assert.equal(await post({ ...form, name: 'x'.repeat(200000) }, 'secret'), 413);
    assert.equal(saved.length, 0); assert.equal(told.length, 0);
    assert.equal(await post(form, 'secret'), 200);
    assert.equal(await post(form, 'secret'), 200);
    assert.deepEqual(saved, [{ ...form, birthday: '2026-12-28' }]);
    assert.equal(told.length, 1);
    assert.equal(await post({ ...form, name: 'January', birthday: '2003-01-28' }, 'secret'), 200);
    assert.equal(told.length, 1); // Not this month, so nobody is told yet.
    tellFails = true;
    assert.equal(await post({ ...form, name: 'Nimal' }, 'secret'), 200); // Saved, so the sheet must not retry.
    assert.equal(saved.length, 3);
  } finally { server.close(); }
});
