// SP-7 spike server: pairing link, plexus_session cookie and an SSE stream on
// 127.0.0.1, with a structured log of every request, ping and disconnect.
// Clock and ids are injected so the test is deterministic; run-server.mjs wires
// real ones for the live browser runs.

import http from 'node:http';

const PAIR_TTL_MS = 60_000;
const COOKIE_MAX_AGE = 2_592_000;
const EXPIRED_TEXT =
  'This sign-in link has expired or was already used. Open a new one from the tray menu or with `plexus open`.';

/**
 * @typedef {{ ev: string, [k: string]: unknown }} LogEntry
 * @typedef {{
 *   now: () => number,
 *   newCode: () => string,
 *   newSessionId: () => string,
 *   log: (e: LogEntry) => void,
 *   controlToken?: string,
 * }} SpikeOptions
 */

/** @param {string | undefined} header */
function readCookie(header) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === 'plexus_session') return v.join('=');
  }
  return null;
}

/** @param {string | undefined} ua */
function shortAgent(ua = '') {
  if (/Electron\//.test(ua)) return 'electron';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return ua.slice(0, 40);
}

const PAGE = `<!doctype html>
<meta charset="utf-8"><title>SP-7</title>
<h1>SP-7 signed in</h1>
<p id="who"></p><p id="sse">connecting…</p><pre id="log"></pre>
<script>
const out = (t) => { document.getElementById('log').textContent += t + '\\n'; };
fetch('/api/q', { headers: { 'X-Plexus-Client': 'dashboard' } })
  .then((r) => r.json()).then((j) => { document.getElementById('who').textContent = 'label: ' + j.label; });
const es = new EventSource('/api/events' + location.search);
es.addEventListener('hello', (e) => {
  out('hello ' + e.data);
  fetch('/api/q?seen=0', { headers: { 'X-Plexus-Client': 'dashboard' } });
});
es.addEventListener('change', (e) => {
  out('change ' + e.data);
  fetch('/api/q?seen=' + e.lastEventId, { headers: { 'X-Plexus-Client': 'dashboard' } });
});
es.onopen = () => { document.getElementById('sse').textContent = 'open'; };
es.onerror = () => { document.getElementById('sse').textContent = 'error, readyState ' + es.readyState; };
</script>`;

// Reads the event stream with fetch and reports each chunk's size, to tell
// network buffering apart from EventSource dispatch.
const RAW = `<!doctype html><meta charset="utf-8"><title>SP-7 raw</title><pre id="log"></pre>
<script>
(async () => {
  const r = await fetch('/api/events' + location.search);
  const reader = r.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const text = new TextDecoder().decode(value);
    document.getElementById('log').textContent += text;
    fetch('/api/q?chunk=' + value.length + '&head=' + encodeURIComponent(text.slice(0, 20)), { headers: { 'X-Plexus-Client': 'dashboard' } });
  }
})();
</script>`;

const SIGNIN = `<!doctype html><meta charset="utf-8"><title>SP-7 sign in</title>
<h1>This browser is not signed in.</h1>`;

/** @param {SpikeOptions} opts */
export function createSpikeServer(opts) {
  const { now, newCode, newSessionId, log, controlToken } = opts;
  /** @type {Map<string, {label: string, expires: number}>} */
  const codes = new Map();
  /** @type {Map<string, {label: string, created: number}>} */
  const sessions = new Map();
  /** @type {Set<{res: http.ServerResponse, label: string, opened: number, conn: number}>} */
  const streams = new Set();
  let rev = 0;
  let connSeq = 0;

  /**
   * @param {string} label
   * @param {number} port
   */
  function issueLink(label, port) {
    const code = newCode();
    codes.set(code, { label, expires: now() + PAIR_TTL_MS });
    log({ ev: 'code.issued', label, at: now() });
    return `http://127.0.0.1:${port}/pair?code=${code}`;
  }

  function tick() {
    for (const s of streams) {
      s.res.write(': ping\n\n');
      log({
        ev: 'sse.ping',
        conn: s.conn,
        label: s.label,
        at: now(),
        alive_ms: now() - s.opened,
      });
    }
  }

  function change() {
    rev += 1;
    const data = JSON.stringify({
      rev,
      events: [{ type: 'job.log', job: 'sp7', run: null, session: null, id: `sp7-${rev}` }],
    });
    for (const s of streams) {
      s.res.write(`id: ${rev}\nevent: change\ndata: ${data}\n\n`);
      log({ ev: 'sse.change', conn: s.conn, label: s.label, rev, at: now() });
    }
  }

  const server = http.createServer((req, res) => {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const sid = readCookie(req.headers.cookie);
    const session = sid ? sessions.get(sid) : undefined;
    log({
      ev: 'req',
      at: now(),
      method: req.method,
      path: url.pathname,
      host: req.headers.host,
      origin: req.headers.origin ?? null,
      sec_fetch_site: req.headers['sec-fetch-site'] ?? null,
      sec_fetch_mode: req.headers['sec-fetch-mode'] ?? null,
      cookie_present: sid !== null,
      session_label: session?.label ?? null,
      agent: shortAgent(req.headers['user-agent']),
    });

    /**
     * @param {number} status
     * @param {Record<string, string | string[]>} headers
     * @param {string} [body]
     */
    const send = (status, headers, body = '') => {
      res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };

    const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!okHosts.includes(req.headers.host ?? '')) {
      return send(403, { 'Content-Type': 'text/plain' }, 'bad Host');
    }
    const origin = req.headers.origin;
    if (origin && !okHosts.some((h) => origin === `http://${h}`)) {
      return send(403, { 'Content-Type': 'text/plain' }, 'bad Origin');
    }

    if (url.pathname === '/__spike/link') {
      if (!controlToken || req.headers['x-spike-token'] !== controlToken) {
        return send(403, { 'Content-Type': 'text/plain' }, 'no');
      }
      const label = url.searchParams.get('label') ?? 'unlabelled';
      return send(200, { 'Content-Type': 'text/plain' }, issueLink(label, port));
    }

    // Cross-site launcher: served on localhost, script-navigates to the
    // 127.0.0.1 pairing link, so the navigation's initiator is another site.
    if (url.pathname === '/__spike/xsite') {
      const to = JSON.stringify(url.searchParams.get('to') ?? '/');
      return send(
        200,
        { 'Content-Type': 'text/html; charset=utf-8' },
        `<!doctype html><title>xsite</title><script>location.href=${to}</script>`,
      );
    }

    if (url.pathname === '/pair') {
      const code = url.searchParams.get('code') ?? '';
      const entry = codes.get(code);
      codes.delete(code);
      if (!entry || entry.expires < now()) {
        log({ ev: 'pair.refused', at: now() });
        return send(403, { 'Content-Type': 'text/html; charset=utf-8' }, EXPIRED_TEXT);
      }
      const id = newSessionId();
      sessions.set(id, { label: entry.label, created: now() });
      const cookie = `plexus_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`;
      log({ ev: 'pair.ok', at: now(), label: entry.label, set_cookie: cookie });
      // Variant for the cross-site check: answer 200 with a page that
      // navigates to / itself, so that navigation is same-origin.
      if (url.searchParams.get('via') === 'page') {
        return send(
          200,
          { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': cookie },
          `<!doctype html><meta http-equiv="refresh" content="0;url=/"><script>location.replace('/')</script>`,
        );
      }
      return send(303, { Location: '/', 'Set-Cookie': cookie });
    }

    if (url.pathname === '/api/events') {
      if (!session) return send(401, { 'Content-Type': 'text/plain' }, 'no session');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
      });
      // ?pad=<n> opens the stream with an n-byte comment, for the Safari check.
      const pad = Number(url.searchParams.get('pad') ?? 0);
      if (pad > 0) res.write(`: ${'x'.repeat(pad)}\n\n`);
      res.write(`retry: 3000\n\nevent: hello\ndata: ${JSON.stringify({ rev, api: 1 })}\n\n`);
      const s = { res, label: session.label, opened: now(), conn: ++connSeq };
      streams.add(s);
      log({
        ev: 'sse.open',
        conn: s.conn,
        label: s.label,
        at: now(),
        last_event_id: req.headers['last-event-id'] ?? null,
        pad,
      });
      res.on('close', () => {
        streams.delete(s);
        log({
          ev: 'sse.close',
          conn: s.conn,
          label: s.label,
          at: now(),
          alive_ms: now() - s.opened,
        });
      });
      return;
    }

    if (url.pathname === '/api/q') {
      if (!session) return send(401, { 'Content-Type': 'application/json' }, '{"ok":false}');
      const seen = url.searchParams.get('seen');
      if (seen) log({ ev: 'client.seen', label: session.label, rev: Number(seen), at: now() });
      const chunk = url.searchParams.get('chunk');
      if (chunk) {
        const head = url.searchParams.get('head');
        log({ ev: 'client.chunk', label: session.label, bytes: Number(chunk), head, at: now() });
      }
      return send(
        200,
        { 'Content-Type': 'application/json; charset=utf-8' },
        JSON.stringify({ ok: true, label: session.label }),
      );
    }

    if (url.pathname === '/__spike/raw' && session) {
      return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, RAW);
    }

    if (url.pathname === '/') {
      if (!session) return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, SIGNIN);
      return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, PAGE);
    }

    return send(404, { 'Content-Type': 'text/plain' }, 'not found');
  });

  function close() {
    for (const s of streams) s.res.destroy();
    server.closeAllConnections();
    server.close();
  }

  return { server, issueLink, tick, change, close, sessions };
}
