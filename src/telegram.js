'use strict';

/**
 * Alerts go to Telegram because WhatsApp cannot report its own outage.
 * The token is part of the request address, so errors are logged without details.
 */
function createTelegram({ token, chatId, fetch = globalThis.fetch }) {
  const configured = Boolean(token && chatId);
  const failed = details => console.warn(JSON.stringify({ component: 'telegram', event: 'send_failed', at: new Date().toISOString(), ...details }));

  async function send(text) {
    if (!configured) return false;
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000) }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) failed({ status: response.status });
      return response.ok;
    } catch {
      failed({});
      return false;
    }
  }

  return { configured, send };
}

module.exports = { createTelegram };
