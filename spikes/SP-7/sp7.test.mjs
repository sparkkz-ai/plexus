import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createSpikeServer } from './pair-server.mjs';

function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (/** @type {number} */ ms) => (t += ms) };
}

function idGen(/** @type {string} */ prefix) {
  let n = 0;
  return () => `${prefix}${++n}`;
}

async function start() {
  const clock = fakeClock();
  /** @type {any[]} */
  const log = [];
  const spike = createSpikeServer({
    now: clock.now,
    newCode: idGen('code'),
    newSessionId: idGen('sess'),
    log: (e) => log.push(e),
  });
  await new Promise((r) => spike.server.listen(0, '127.0.0.1', () => r(null)));
  const addr = spike.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { spike, clock, log, port };
}

/**
 * @param {number} port
 * @param {string} path
 * @param {Record<string,string>} [headers]
 * @returns {Promise<{status:number, headers:http.IncomingHttpHeaders, body:string}>}
 */
function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('plan:SP-7-1 valid pairing code answers 303 with the spec cookie', async () => {
  const { spike, port } = await start();
  try {
    const link = spike.issueLink('safari', port);
    assert.equal(link, `http://127.0.0.1:${port}/pair?code=code1`);
    const res = await get(port, '/pair?code=code1');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(res.headers['set-cookie'], [
      'plexus_session=sess1; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000',
    ]);
  } finally {
    spike.close();
  }
});

test('plan:SP-7-2 used, expired and unknown codes answer 403 without a cookie', async () => {
  const { spike, clock, port } = await start();
  try {
    spike.issueLink('a', port);
    assert.equal((await get(port, '/pair?code=code1')).status, 303);
    const reused = await get(port, '/pair?code=code1');
    assert.equal(reused.status, 403);
    assert.equal(reused.headers['set-cookie'], undefined);
    assert.match(reused.body, /expired or was already used/);

    spike.issueLink('b', port);
    clock.advance(60_001);
    const expired = await get(port, '/pair?code=code2');
    assert.equal(expired.status, 403);
    assert.equal(expired.headers['set-cookie'], undefined);

    assert.equal((await get(port, '/pair?code=nope')).status, 403);
  } finally {
    spike.close();
  }
});

test('plan:SP-7-3 bad Host is refused before the code is checked', async () => {
  const { spike, port } = await start();
  try {
    spike.issueLink('a', port);
    const res = await get(port, '/pair?code=code1', { Host: 'evil.test' });
    assert.equal(res.status, 403);
    assert.equal((await get(port, '/pair?code=code1')).status, 303);
  } finally {
    spike.close();
  }
});

test('plan:SP-7-4 the event stream needs the cookie, sends hello, pings and changes', async () => {
  const { spike, port, log } = await start();
  try {
    assert.equal((await get(port, '/api/events')).status, 401);
    spike.issueLink('chrome', port);
    await get(port, '/pair?code=code1');

    /** @type {http.IncomingMessage} */
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/events',
          headers: {
            Host: `127.0.0.1:${port}`,
            Cookie: 'plexus_session=sess1',
            Accept: 'text/event-stream',
          },
        },
        resolve,
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'text/event-stream');
    assert.equal(res.headers['cache-control'], 'no-store');
    res.setEncoding('utf8');
    let buf = '';
    /** @type {(() => void) | null} */
    let wake = null;
    res.on('data', (d) => {
      buf += d;
      wake?.();
    });
    const got = (/** @type {string} */ text) =>
      new Promise((resolve) => {
        const check = () => (buf.includes(text) ? resolve(true) : null);
        wake = check;
        check();
      });
    await got('event: hello');
    spike.tick();
    await got(': ping');
    spike.change();
    await got('event: change');
    res.destroy();
    const kinds = log.map((e) => e.ev);
    assert.ok(kinds.includes('sse.open'));
    assert.ok(kinds.includes('sse.ping'));
  } finally {
    spike.close();
  }
});

test('plan:SP-7-5 the via=page variant sets the same cookie on a 200 page that navigates to /', async () => {
  const { spike, port } = await start();
  try {
    spike.issueLink('a', port);
    const res = await get(port, '/pair?code=code1&via=page');
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers['set-cookie'], [
      'plexus_session=sess1; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000',
    ]);
    assert.match(res.body, /location\.replace\('\/'\)/);
  } finally {
    spike.close();
  }
});
