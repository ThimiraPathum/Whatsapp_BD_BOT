'use strict';

const { addDays } = require('./dates');
const { formatDate } = require('./message-layout');
const { shortReason } = require('./missed-posts');

const MINUTE = 60 * 1000;
const DOWN = 'connection:down';

/**
 * Watches the connection and the scheduler's own alerts, and reports each
 * problem once. What was reported is stored, so a restart does not repeat it.
 */
function createAlerter({ db, send, connectionHealth, clock = () => new Date(), timers = globalThis,
  downAfterMs = 5 * MINUTE, settleMs = 5 * MINUTE, remindMs = 6 * 60 * MINUTE }) {
  const sql = db.getDb();
  const exists = sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='telegram_notices'").get();
  sql.exec('CREATE TABLE IF NOT EXISTS telegram_notices (key TEXT, detail TEXT, sent_at TEXT NOT NULL, PRIMARY KEY (key, detail))');
  // Alerts from before this feature are history. Do not send them all at once.
  if (!exists) sql.prepare('INSERT INTO telegram_notices SELECT key, detail, ? FROM scheduler_alerts').run(clock().toISOString());

  const remember = (key, detail) => sql.prepare('INSERT OR REPLACE INTO telegram_notices VALUES (?, ?, ?)').run(key, detail, clock().toISOString());
  let downSince = null, retryAt = 0, busy = false, timer = null;

  async function deliver(text) {
    if (clock().getTime() < retryAt) return false;
    const sent = await send(text);
    retryAt = sent ? 0 : clock().getTime() + MINUTE;
    return sent;
  }

  async function checkConnection() {
    const now = clock().getTime();
    const reported = sql.prepare('SELECT detail, sent_at FROM telegram_notices WHERE key = ?').get(DOWN);
    const { ready, phase } = connectionHealth();
    if (ready) {
      downSince = null;
      if (reported && await deliver(`🟢 WhatsApp නැවත සම්බන්ධ විය\n\nවිසන්ධි වී තිබූ කාලය: ${duration(now - Date.parse(reported.detail))}`)) {
        sql.prepare('DELETE FROM telegram_notices WHERE key = ?').run(DOWN);
      }
      return;
    }
    downSince ??= reported ? Date.parse(reported.detail) : now;
    const needsLogin = phase === 'logged_out' || phase === 'awaiting_qr';
    if (!needsLogin && now - downSince < downAfterMs) return;
    if (reported && now - Date.parse(reported.sent_at) < remindMs) return;
    const text = `🔴 WhatsApp විසන්ධි වී ඇත\n\nකාලය: ${duration(now - downSince)}\nමේ අතරතුර උපන්දින පෝස්ටු සහ මතක් කිරීම් යැවෙන්නේ නැත.\n\n` +
      (needsLogin ? 'Bot එක WhatsApp වෙතින් log out වී ඇත. Server එකේ QR code එක නැවත scan කරන්න.'
        : 'Bot එක නැවත සම්බන්ධ වීමට උත්සාහ කරමින් පවතී.');
    if (await deliver(text)) {
      const since = new Date(downSince).toISOString();
      sql.prepare('DELETE FROM telegram_notices WHERE key = ?').run(DOWN);
      remember(DOWN, since);
    }
  }

  /** What went wrong and what to do about it, or null for routine entries. */
  function describe({ key, detail }) {
    const [kind, value] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'post') {
      const post = db.getPostById(Number(value));
      if (!post || post.status === 'completed') return null;
      // The Rep Group gets the full warning; this reaches the admin even if WhatsApp stays down.
      if (!detail.startsWith('Missed: ') && detail !== 'Image missing') return null;
      const reason = detail === 'Image missing' ? 'no_image' : detail.slice('Missed: '.length);
      const who = `${post.name.trim()} · ${formatDate(post.birthday)} · #${post.id}`;
      if (reason === 'uncertain') return `❓ ${who}\n${shortReason(reason)}. පෝස්ටුව එහි නැත්නම් පමණක් manually යවන්න.`;
      return `⏰ ${who}\nනියමිත වේලාවට යවා නැත: ${shortReason(reason)}\nMain Group එක බලා අවශ්‍ය නම් manually යවන්න.`;
    }
    if (kind === 'preview-run') {
      const birthday = addDays(value, 1);
      const names = rows => rows.map(row => `• ${row.name}`).join('\n') || '• නැත';
      const ready = db.getPendingForToday(birthday);
      const missing = db.getFormsNeedingFlyer(birthday);
      return `🌙 Rep Group එකට රාත්‍රී preview එක යවා නැත\n${formatDate(birthday)} උපන්දින\n\nසූදානම්:\n${names(ready)}\n\nෆ්ලයර් අවශ්‍ය:\n${names(missing)}`;
    }
    if (kind === 'backup') return `💾 ${value} database backup එක අසාර්ථකයි.`;
    if (key === 'scheduler:check') return '⚙️ Scheduler පරීක්ෂාව අසාර්ථකයි. Server logs පරීක්ෂා කරන්න.';
    return null;
  }

  async function checkScheduler() {
    // A problem that went away and came back is news again.
    sql.prepare('DELETE FROM telegram_notices WHERE key != ? AND key NOT IN (SELECT key FROM scheduler_alerts)').run(DOWN);
    // Most entries clear themselves within a minute or two of a reconnect.
    const settled = new Date(clock().getTime() - settleMs).toISOString();
    const rows = sql.prepare(`SELECT a.key, a.detail FROM scheduler_alerts a
      LEFT JOIN telegram_notices n ON n.key = a.key AND n.detail = a.detail
      WHERE n.key IS NULL AND a.created_at <= ? ORDER BY a.created_at LIMIT 10`).all(settled);
    if (!rows.length) return;
    const texts = [...new Set(rows.map(describe).filter(Boolean))];
    if (texts.length && !await deliver(`⚠️ Birthday Bot\n\n${texts.join('\n\n')}`)) return;
    for (const row of rows) remember(row.key, row.detail);
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try { await checkConnection(); await checkScheduler(); }
    catch { console.warn(JSON.stringify({ component: 'telegram', event: 'check_failed', at: clock().toISOString() })); }
    finally { busy = false; }
  }

  return {
    tick,
    start() { if (!timer) { timer = timers.setInterval(() => void tick(), 30000); timer.unref?.(); } },
    stop() { if (timer) timers.clearInterval(timer); timer = null; },
  };
}

function duration(ms) {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `විනාඩි ${minutes}`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `පැය ${hours} විනාඩි ${minutes % 60}` : `දින ${Math.floor(hours / 24)}`;
}

module.exports = { createAlerter };
