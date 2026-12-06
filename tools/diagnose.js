'use strict';

// Read-only diagnostic snapshot. Never starts WhatsApp or prints credentials.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');
const dotenv = require('dotenv');

function databaseSummary(sql) {
  const exists = name => Boolean(sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  const summary = {};
  if (exists('delivery_runs')) {
    summary.deliveryCounts = sql.prepare('SELECT kind,state,COUNT(*) AS count FROM delivery_runs GROUP BY kind,state').all();
    summary.recentRuns = sql.prepare('SELECT key,kind,state,attempts,updated_at,detail FROM delivery_runs ORDER BY updated_at DESC LIMIT 16').all();
  }
  if (exists('config')) summary.paused = sql.prepare("SELECT value FROM config WHERE key='is_paused'").get()?.value === 'true';
  if (exists('scheduler_alerts')) summary.unresolvedAlerts = sql.prepare('SELECT COUNT(*) AS count FROM scheduler_alerts').get().count;
  return summary;
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const result = { at: new Date().toISOString() };
  let environment = {};
  try { environment = dotenv.parse(fs.readFileSync(path.join(root, '.env'))); } catch {}
  try {
    const apps = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }));
    const app = apps.find(item => item.name === 'birthday-bot');
    if (app) {
      const env = app.pm2_env || {};
      result.process = { status: env.status, pid: app.pid, restarts: env.restart_time, startedAt: env.pm_uptime };
      for (const key of ['HEALTH_TOKEN', 'PORT']) if (env[key]) environment[key] = env[key];
    } else result.process = { status: 'not_found' };
  } catch { result.process = { status: 'pm2_status_unavailable' }; }
  let sql;
  try {
    sql = new Database(path.join(root, 'data', 'birthdays.db'), { readonly: true, fileMustExist: true });
    result.database = databaseSummary(sql);
  } catch { result.database = { status: 'read_unavailable' }; }
  finally { sql?.close(); }
  if (environment.HEALTH_TOKEN) {
    try {
      const port = Number(environment.PORT || 3000);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { Authorization: 'Bearer ' + environment.HEALTH_TOKEN }, signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) result.health = { httpStatus: response.status };
      else {
        const health = await response.json();
        result.health = { whatsapp: health.whatsapp, initialized: health.initialized, activeJobs: health.activeJobs,
          lastCheck: health.lastCheck, lastSend: health.lastSend, connection: health.connection };
      }
    } catch { result.health = { status: 'request_failed' }; }
  } else result.health = { status: 'not_configured' };
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) main().catch(() => { console.error('Diagnostic failed'); process.exitCode = 1; });
module.exports = { databaseSummary };
