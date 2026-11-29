// The DB-0 harness itself: a real server with the fake plugins, and a browser
// page paired with it. Run by `npm run test:ux`, not `npm test`.

import assert from "node:assert/strict";
import test from "node:test";
import { openPairedPage, UX_TIMEOUT_MS } from "./index.js";

test("plan:DB-0-1 the harness opens a paired page on the dashboard root of a server with fake plugins", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;

  assert.equal(ux.page.url(), `${ux.baseUrl}/`);
  const cookies = await ux.context.cookies(ux.baseUrl);
  const session = cookies.find((c) => c.name === "plexus_session");
  assert.ok(session, "pairing set the plexus_session cookie");
  assert.equal(session.httpOnly, true);

  const reply = await ux.call("plugin.list");
  assert.equal(reply.status, 200);
  assert.equal(reply.body.ok, true);
  const states = Object.fromEntries(
    reply.body.result.plugins.map(
      (/** @type {{ id: string, state: string }} */ p) => [p.id, p.state],
    ),
  );
  assert.deepEqual(states, {
    "host-fake": "ready",
    "integration-fake": "ready",
    "runtime-fake": "ready",
  });
});

test("plan:DB-0-2 the paired page's clock starts at the server's injected clock", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const now = await ux.page.evaluate(() => Date.now());
  const server = ux.h.clock.nowMs();
  assert.ok(now >= server, "page time is not before the server's");
  assert.ok(now < server + 60000, "page time follows the server's");
});
