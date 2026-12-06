'use strict';

// Resolve the Web client revision before pairing instead of advertising an
// indefinitely stale bundled version. No WhatsApp session is created here.
function createVersionResolver({ fetchVersion, now = () => Date.now() }) {
  let cached = null, expires = 0, pending = null, retryAfter = 0;
  async function get() {
    if (cached && now() < expires) return cached;
    if (pending) return pending;
    if (now() < retryAfter) throw Error('WhatsApp version lookup is cooling down');
    retryAfter = now() + 60000;
    pending = Promise.resolve().then(async () => {
      const result = await fetchVersion({ signal: AbortSignal.timeout(10000) });
      const version = result?.version;
      if (!result?.isLatest || !Array.isArray(version) || version.length !== 3 ||
          !version.every(n => Number.isSafeInteger(n) && n >= 0)) {
        console.warn(JSON.stringify({ component: 'whatsapp', event: 'version_lookup_failed', at: new Date(now()).toISOString() }));
        throw Error('Cannot resolve current WhatsApp Web version');
      }
      cached = version; expires = now() + 3600000;
      console.log(JSON.stringify({ component: 'whatsapp', event: 'client_version', version, at: new Date(now()).toISOString() }));
      return cached;
    }).finally(() => { pending = null; });
    return pending;
  }
  return { get, invalidate: () => { expires = 0; } };
}

module.exports = { createVersionResolver };
