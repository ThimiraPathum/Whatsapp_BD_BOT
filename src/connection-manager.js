'use strict';

function createConnectionManager({ createSocket, onReady, onMessage, onUpdate, loggedOutCode,
  timers = globalThis, now = () => Date.now(), connectionTimeoutMs = 120000 }) {
  let current = null, ready = false, opening = null, retry = null, attempts = 0, stopped = false, connectedAt = 0;
  let watchdog = null, createdAt = 0, awaitingQr = false, phase = 'idle', lastEvent = null;
  const log = (event, details = {}) => {
    lastEvent = new Date(now()).toISOString();
    console.log(JSON.stringify({ component: 'whatsapp', event, at: lastEvent, ...details }));
  };
  function stopWatchdog() {
    if (watchdog !== null) timers.clearInterval(watchdog);
    watchdog = null;
  }
  function dispose() {
    if (!current) return;
    const obsolete = current;
    current = null; ready = false;
    awaitingQr = false;
    for (const event of ['connection.update', 'creds.update', 'messages.upsert', 'messages.update']) obsolete.ev.removeAllListeners(event);
    try { Promise.resolve(obsolete.end?.(new Error('Connection replaced'))).catch(() => {}); } catch {}
  }
  function schedule() {
    if (stopped || retry) return;
    const delay = Math.min(60000, 1000 * 2 ** Math.min(attempts++, 6));
    phase = 'reconnecting'; log('reconnect', { delay });
    retry = timers.setTimeout(() => { retry = null; void start(); }, delay);
  }
  function checkConnection() {
    if (stopped || opening) return;
    if (!current) { schedule(); return; }
    // Baileys can await socket cleanup before emitting connection.close.
    // Detect the closed transport independently of that application event.
    const closed = current.ws?.isOpen === false && (ready || now() - createdAt >= connectionTimeoutMs);
    const stalled = !ready && !awaitingQr && now() - createdAt >= connectionTimeoutMs;
    if (closed || stalled) {
      log('watchdog_recovery', { reason: closed ? 'transport_not_open' : 'connection_timeout' });
      dispose(); schedule();
    }
  }
  function start() {
    if (stopped) return Promise.resolve();
    if (watchdog === null) {
      watchdog = timers.setInterval(checkConnection, 30000);
      watchdog.unref?.();
    }
    if (opening) return opening;
    if (current || retry) return Promise.resolve();
    phase = 'connecting';
    // Defer invocation so a synchronous factory exception cannot leave opening
    // pointing permanently at an already-finished promise.
    opening = Promise.resolve().then(async () => {
      try {
        const { socket, saveCreds } = await createSocket();
        if (stopped) { try { await socket.end?.(new Error('Shutdown')); } catch {} return; }
        current = socket; createdAt = now(); awaitingQr = false;
        socket.ev.on('creds.update', saveCreds);
        socket.ev.on('connection.update', update => {
          if (socket !== current || stopped) return;
          if (update.qr) { awaitingQr = true; phase = 'awaiting_qr'; log('qr_required'); }
          try { onUpdate?.(update); } catch { log('update_handler_failed'); }
          if (update.connection === 'open') {
            if (ready) return;
            ready = true; awaitingQr = false; connectedAt = now(); phase = 'connected';
            log('connected');
            Promise.resolve().then(() => onReady?.(socket)).catch(() => log('ready_handler_failed'));
          } else if (update.connection === 'close') {
            if (ready && now() - connectedAt >= 60000) attempts = 0;
            const code = update.lastDisconnect?.error?.output?.statusCode;
            log('disconnected', { statusCode: Number.isInteger(code) ? code : null });
            dispose();
            if (code === loggedOutCode) { stopped = true; phase = 'logged_out'; stopWatchdog(); log('logged_out'); }
            else schedule();
          }
        });
        socket.ev.on('messages.upsert', event => {
          if (current === socket && ready) Promise.resolve().then(() => onMessage(socket, event)).catch(() => log('message_handler_failed'));
        });
      } catch { log('socket_creation_failed'); dispose(); schedule(); }
      finally { opening = null; }
    });
    return opening;
  }
  function stop() { stopped = true; phase = 'stopped'; stopWatchdog(); if (retry) timers.clearTimeout(retry); retry = null; dispose(); }
  const getSocket = () => ready && current?.ws?.isOpen !== false ? current : null;
  return { start, stop, getSocket,
    health: () => ({ phase, ready: Boolean(getSocket()), transportOpen: current?.ws?.isOpen ?? null,
      reconnectPending: retry !== null, watchdogActive: watchdog !== null, lastEvent }) };
}
module.exports = { createConnectionManager };
