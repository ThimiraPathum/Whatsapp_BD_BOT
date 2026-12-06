# December 6 connection recovery

The supplied production output shows commit f0dd50b running in one PM2 process
for 34 days. Daily backups continued through December 6; the last successful
preview visible in the supplied tail is November 28. December 5's preview
expired. The user confirmed /help also receives no reply. The log tail alone
does not establish the exact disconnect time or distinguish a logged-out session
from an unreported transport close.

Code inspection found that reconnect depended entirely on connection.update
close. The installed Baileys implementation awaits transport/end-handler cleanup
before emitting that event. A closed transport or stalled connection without
that event left the old manager holding a socket indefinitely. getSocket also
reported it as ready if an earlier open event had been seen. These conditions
are reproduced in isolated tests; they are a plausible explanation for the
production symptoms, not a confirmed reconstruction of the server event.

Changes:

- One 30-second connection watchdog, independent of the three scheduled jobs.
  Closed connected transports are retired; handshakes without open/QR time out
  after two minutes. Retry uses the existing bounded backoff.
- Closed transports are never exposed as connected sockets. Health now includes
  connection phase, transport state, reconnect timer and watchdog state.
- QR waiting and logged-out sessions are preserved. No authentication files are
  deleted. Logged-out sessions stop reconnecting and require operator relinking.
- Connection logs include timestamps and safe disconnect status codes. No auth
  values, QR payloads or socket objects are included in these new diagnostics.
- Expected pending/ambiguous preview outcomes retain durable alerts without
  printing the same error every 30 seconds.
- A synchronous socket-factory exception no longer leaves the single-flight
  promise stuck. Async cleanup errors are handled safely.
- `node tools/diagnose.js` reads the database and process state without starting
  WhatsApp, modifying birthday records, or printing environment secrets. If a
  health token exists, it requests the protected localhost endpoint internally.

Deployment: preserve the current diagnostic before restarting, run the complete
test suite after pulling the reviewed release, then restart the existing PM2
process. Run the diagnostic again and verify /help in the Rep group. If the
connection phase is logged_out or awaiting_qr, complete relinking as a separate
operator step. Do not delete the auth directory or reset failed/ambiguous posts.
Historical posts and old previews are not automatically replayed by this fix.

Tests cover ten silent transport closures with bounded timers/listeners,
handshake timeout, QR waiting, synchronous factory failure, logged-out handling,
shutdown during connection creation, and the existing scheduler/delivery suite.

Local validation: 47 tests passed, 0 failed. Syntax and diff checks passed. The
read-only database diagnostic was also exercised against an isolated in-memory
database. Live recovery still requires the operator's deployment, connection
logs and a successful /help reply; no production login was available here.

## Follow-up: new pairing rejected with 405

After the operator backed up the logged-out auth folder, the updated logs showed
repeated statusCode 405 before any QR event. This is distinct from silent closure.
Upstream reports describe the same symptom with stale Web client versions:
https://github.com/WhiskeySockets/Baileys/issues/2733

The socket now uses a current Web revision resolved with the installed Baileys
fetchLatestWaWebVersion helper. Lookup uses a ten-second abort signal, single-flight
requests, one-hour cache, and one-minute retry cooldown. A 405 invalidates the
cache. Failed lookups are explicit and do not silently reuse a stale bundled
version. No package upgrade, auth deletion or birthday database change is needed.
Validation: 49 automated tests passed. A public version lookup succeeded locally
on December 6 (2.3000.1057611741). This is not proof of live pairing success on
Azure; verify a new QR event and connected event after the operator updates.
