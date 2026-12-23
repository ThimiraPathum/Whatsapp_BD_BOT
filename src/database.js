'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs'); // 👈 1. fs මොඩියුල් එක මෙහි එකතු කර ඇත
const { monthDay, inYear } = require('./dates');
const { sameName, samePerson } = require('./names');

const DB_PATH = path.join(__dirname, '..', 'data', 'birthdays.db');

let db;

function getDb() {
  if (!db) {
    // ⚠️ 2. data ෆෝල්ඩරය නැත්නම් ස්වයංක්‍රීයව සෑදීම
    const dbDir = path.dirname(DB_PATH);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }

    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
  }
  return db;
}

function initSchema() {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS birthday_posts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      birthday    TEXT    NOT NULL,          -- ISO date: YYYY-MM-DD
      image_path  TEXT    NOT NULL,
      status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | completed | failed | missed
      msg_id      TEXT,                     -- WhatsApp message ID of original upload
      chat_id     TEXT,                     -- Rep group chat ID
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      posted_at   TEXT
    );
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS form_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      birthday TEXT NOT NULL,
      photo_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_design',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- The prompt a rep reacts to when a flyer is for today. Kept here so a restart does not lose it.
    CREATE TABLE IF NOT EXISTS approval_prompts (
      message_id TEXT PRIMARY KEY,
      post_id INTEGER NOT NULL,
      message_key TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_birthday_status
      ON birthday_posts (birthday, status);
  `);

  // Fix dirty dates left by early versions (e.g., 2003-09-03T18:00:00.000Z -> 2003-09-03)
  getDb().exec("UPDATE form_submissions SET birthday = substr(birthday, 1, 10) WHERE birthday LIKE '%T%'");
  syncDesignStatuses();
}

// ─── Forms and their flyers ──────────────────────────────────────────────────
// A form is for one person's birthday every year, but a flyer is for one date.
// Whether a flyer is missing is therefore always worked out for a given date,
// so last year's flyer or a cancelled post never counts.

const flyersBetween = (from, to) => getDb()
  .prepare("SELECT * FROM birthday_posts WHERE birthday BETWEEN ? AND ? AND status != 'failed' ORDER BY birthday, id").all(from, to);

const formsInYear = year => getDb().prepare('SELECT * FROM form_submissions ORDER BY id').all()
  .filter(form => monthDay(form.birthday))
  .map(form => ({ ...form, birthday: inYear(year, monthDay(form.birthday)) }));

const belongsTo = (form, flyer) => form.birthday === flyer.birthday && samePerson(form.name, flyer.name);

/** Forms with a birthday on this date and no flyer for it yet. */
function getFormsNeedingFlyer(date) {
  const flyers = flyersBetween(date, date);
  return formsInYear(date.slice(0, 4)).filter(form => form.birthday === date && !flyers.some(flyer => belongsTo(form, flyer)));
}

/** Everything about one month (YYYY-MM): forms with a flyer, forms without, and flyers nobody sent a form for. */
function getMonthReport(month) {
  const flyers = flyersBetween(`${month}-01`, `${month}-31`);
  const forms = formsInYear(month.slice(0, 4)).filter(form => form.birthday.startsWith(month))
    .sort((a, b) => a.birthday.localeCompare(b.birthday));
  const hasFlyer = form => flyers.some(flyer => belongsTo(form, flyer));
  return {
    designed: forms.filter(hasFlyer),
    missing: forms.filter(form => !hasFlyer(form)),
    withoutForm: flyers.filter(flyer => !forms.some(form => belongsTo(form, flyer))),
  };
}

// The status column shows whether the date stored on the form has a flyer.
// It is there for people reading the database; reports use the functions above.
function syncDesignStatuses() {
  const flyers = getDb().prepare('SELECT name, birthday FROM birthday_posts').all();
  const update = getDb().prepare('UPDATE form_submissions SET status = ? WHERE id = ?');
  for (const form of getDb().prepare('SELECT id, name, birthday, status FROM form_submissions').all()) {
    const status = flyers.some(flyer => belongsTo(form, flyer)) ? 'designed' : 'pending_design';
    if (status !== form.status) update.run(status, form.id);
  }
}

// ─── Form Submissions ────────────────────────────────────────────────────────

/** The same person's form, whichever year it was sent in. */
function findFormSubmission({ name, birthday }) {
  return getDb().prepare('SELECT * FROM form_submissions WHERE substr(birthday, 6, 5) = ?').all(birthday.slice(5))
    .find(form => sameName(form.name, name));
}

function insertFormSubmission({ name, birthday, photoUrl }) {
  const existing = findFormSubmission({ name, birthday });
  if (existing) {
    syncDesignStatuses();
    return existing.id; // Avoid duplicates and repair stale pending status.
  }

  const stmt = getDb().prepare(
    'INSERT INTO form_submissions (name, birthday, photo_url) VALUES (?, ?, ?)'
  );
  const info = stmt.run(name, birthday, photoUrl);
  syncDesignStatuses();
  return info.lastInsertRowid;
}

function clearFormSubmissions() {
  getDb().prepare('DELETE FROM form_submissions').run();
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

/**
 * Insert a new pending birthday post.
 * @returns {number} The new row id
 */
function insertPost({ name, birthday, imagePath, msgId, chatId }) {
  const stmt = getDb().prepare(`
    INSERT INTO birthday_posts (name, birthday, image_path, msg_id, chat_id)
    VALUES (@name, @birthday, @imagePath, @msgId, @chatId)
  `);
  const result = stmt.run({ name, birthday, imagePath, msgId, chatId });
  
  // Also auto-mark the form submission as designed if it exists
  syncDesignStatuses();
  
  return result.lastInsertRowid;
}

/**
 * Fetch all pending posts whose birthday matches today (YYYY-MM-DD).
 */
function getPendingForToday(dateStr) {
  return getDb()
    .prepare(
      `SELECT * FROM birthday_posts
       WHERE birthday = ? AND status = 'pending'
       ORDER BY id`
    )
    .all(dateStr);
}

/**
 * Mark a post as completed after sending.
 */
function markCompleted(id) {
  getDb()
    .prepare(
      `UPDATE birthday_posts
       SET status = 'completed', posted_at = datetime('now')
       WHERE id = ?`
    )
    .run(id);
}

/**
 * Mark a post as failed (e.g. image missing at dispatch time).
 */
function markFailed(id) {
  getDb()
    .prepare(`UPDATE birthday_posts SET status = 'failed' WHERE id = ?`)
    .run(id);
}

/**
 * Take a post that did not go out in time off the queue. It is never sent later.
 */
function markMissed(id) {
  getDb()
    .prepare(`UPDATE birthday_posts SET status = 'missed' WHERE id = ? AND status = 'pending'`)
    .run(id);
}

/**
 * Check whether an identical post is already scheduled (dedup guard).
 */
function postExists({ name, birthday }) {
  return getPendingForToday(birthday).some(post => sameName(post.name, name));
}

/**
 * Return a full listing (for the /list admin command).
 */
function listPending() {
  return getDb()
    .prepare(
      `SELECT id, name, birthday, status, created_at
       FROM birthday_posts
       WHERE status = 'pending'
       ORDER BY birthday`
    )
    .all();
}

/**
 * Delete a pending post by id (for the /cancel admin command).
 */
function cancelPost(id) {
  const hasLedger = getDb().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_runs'").get();
  if (hasLedger) {
    const delivery = getDb().prepare('SELECT state FROM delivery_runs WHERE key=?').get(`post:${id}`);
    if (delivery && ['in_progress', 'ambiguous', 'completed'].includes(delivery.state)) return 0;
  }
  const changes = getDb()
    .prepare(
      `DELETE FROM birthday_posts WHERE id = ? AND status = 'pending'`
    )
    .run(id).changes;
  if (changes) {
    getDb().prepare('DELETE FROM approval_prompts WHERE post_id = ?').run(id);
    syncDesignStatuses(); // That birthday needs a flyer again.
  }
  return changes;
}

/**
 * Get a post by its ID.
 */
function getPostById(id) {
  return getDb()
    .prepare(`SELECT * FROM birthday_posts WHERE id = ?`)
    .get(id);
}

/**
 * Remember which message a rep must react to before a same-day post is sent.
 */
function saveApprovalPrompt(messageKey, postId) {
  getDb().prepare('INSERT OR REPLACE INTO approval_prompts VALUES (?, ?, ?)').run(messageKey.id, postId, JSON.stringify(messageKey));
}

function getApprovalPrompt(messageId) {
  const row = getDb().prepare('SELECT * FROM approval_prompts WHERE message_id = ?').get(messageId);
  return row && { postId: row.post_id, messageKey: JSON.parse(row.message_key) };
}

/**
 * Backup the database file (keeps the last 7 days of backups).
 */
async function backupDatabase() {
  try {
    const backupDir = path.join(__dirname, '..', 'data', 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }

    const dateStr = new Date().toLocaleDateString('en-CA', { timeZone: process.env.TIMEZONE || 'Asia/Colombo' });
    const backupPath = path.join(backupDir, `birthdays_${dateStr}_${Date.now()}.db`);

    // Copy the database file
    if (fs.existsSync(backupPath)) return backupPath;
    const temporary = backupPath + '.tmp';
    await getDb().backup(temporary);
    fs.renameSync(temporary, backupPath);
    console.log(`[Database] Backup created at: ${backupPath}`);

    // Delete backups older than 7 days
    const files = fs.readdirSync(backupDir);
    const now = Date.now();
    const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

    files.forEach(file => {
      const filePath = path.join(backupDir, file);
      if (!/^birthdays_\d{4}-\d{2}-\d{2}(?:_\d+)?\.db$/.test(file)) return;
      const stats = fs.statSync(filePath);
      if (now - stats.mtimeMs > SEVEN_DAYS) {
        fs.unlinkSync(filePath);
        console.log(`[Database] Deleted old backup: ${file}`);
      }
    });
  } catch (err) {
    console.error('[Database] Backup failed');
    throw err;
  }
}

function isBotPaused() {
  const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get('is_paused');
  return row && row.value === 'true';
}

function setBotPaused(isPaused) {
  getDb().prepare(`
    INSERT INTO config (key, value) VALUES ('is_paused', ?)
    ON CONFLICT(key) DO UPDATE SET value = ?
  `).run(isPaused ? 'true' : 'false', isPaused ? 'true' : 'false');
}

module.exports = {
  getDb,
  insertPost,
  getPendingForToday,
  markCompleted,
  markFailed,
  markMissed,
  postExists,
  listPending,
  cancelPost,
  getPostById,
  backupDatabase,
  isBotPaused,
  setBotPaused,
  saveApprovalPrompt,
  getApprovalPrompt,
  findFormSubmission,
  insertFormSubmission,
  getFormsNeedingFlyer,
  getMonthReport,
  clearFormSubmissions,
};
