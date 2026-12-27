// FU-25: the running server lists installed packages' contributions in
// `board.show` and serves their renderer modules at `/ext/`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commitFile } from "../../helpers/index.js";
import {
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "../server/harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const MODULE = "export function tile() { return null; }\n";

/**
 * @param {number} port
 * @param {string} name
 */
async function call(port, name) {
  const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${USER_TOKEN}`,
      "X-Plexus-Client": "other",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  return /** @type {any} */ (await res.json());
}

test(
  "plan:FU-25-11 board.show lists an installed package's contributions and /ext serves its module",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await h.put(
      ".plexus/packages/pack/plexus-extension.yaml",
      [
        "id: pack",
        "version: 1.0.0",
        "requires:",
        '  plexus: "*"',
        "dashboard:",
        "  - {type: cardRenderer, kind: review, module: ui/review-card.js}",
        "  - {type: action, kind: review, label: Approve, command: outbox.approve}",
        "",
      ].join("\n"),
    );
    await h.put(".plexus/packages/pack/ui/review-card.js", MODULE);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\npackages:\n  - id: pack\n",
      "seed packages",
    );
    const server = await h.start();
    const board = await call(server.port, "board.show");
    assert.equal(board.ok, true, JSON.stringify(board));
    assert.deepEqual(board.result.contributions, [
      {
        type: "cardRenderer",
        kind: "review",
        module: "ui/review-card.js",
        package: "pack",
        url: "/ext/pack/ui/review-card.js",
      },
      {
        type: "action",
        kind: "review",
        label: "Approve",
        command: "outbox.approve",
        package: "pack",
        disabled: true,
      },
    ]);
    const res = await fetch(
      `http://127.0.0.1:${server.port}/ext/pack/ui/review-card.js`,
    );
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get("content-type")), /^text\/javascript/);
    assert.equal(await res.text(), MODULE);
    const missing = await fetch(
      `http://127.0.0.1:${server.port}/ext/other/ui/review-card.js`,
    );
    assert.equal(missing.status, 404);
    await missing.text();
  },
);
