'use strict';

const crypto = require('node:crypto');
const { localDate, monthDay, upcomingDate, dateFromSheet } = require('./dates');

const digest = value => crypto.createHash('sha256').update(String(value)).digest();
const matches = (given, secret) => crypto.timingSafeEqual(digest(given), digest(secret));

/**
 * Receives rows from the Google Sheet. The address is open to the internet, so
 * the sheet has to send the shared password in the x-form-secret header.
 */
function createFormHandler({ db, secret, timezone, onNewForm, clock = () => new Date() }) {
  return async function submitForm(req, res) {
    if (!secret) return res.status(503).json({ error: 'Form intake is not configured' });
    if (!matches(req.headers['x-form-secret'] || '', secret)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const { name, birthday, photoUrl } = req.body || {};
      if (!name || !birthday || !photoUrl) return res.status(400).json({ error: 'Missing required fields' });
      const date = dateFromSheet(birthday, timezone);
      if (typeof name !== 'string' || !name.trim() || name.length > 120) return res.status(400).json({ error: 'Invalid name' });
      if (!date || !monthDay(date)) return res.status(400).json({ error: 'Invalid birthday' });
      if (typeof photoUrl !== 'string' || !/^https?:\/\/\S+$/.test(photoUrl.trim()) || photoUrl.length > 2000) return res.status(400).json({ error: 'Invalid photoUrl' });

      const today = localDate(clock(), timezone);
      const form = { name: name.trim(), birthday: upcomingDate(date, today), photoUrl: photoUrl.trim() };
      const known = db.findFormSubmission(form);
      db.insertFormSubmission(form);
      // The form is saved by now; a WhatsApp problem must not make the sheet send it again.
      if (!known && form.birthday.slice(0, 7) === today.slice(0, 7)) {
        try { await onNewForm(form); } catch { console.warn('[Web] New form saved, but the Rep Group was not told'); }
      }
      return res.json({ success: true });
    } catch (err) {
      console.error('[Web] Form submission error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };
}

module.exports = { createFormHandler };
