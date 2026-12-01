// TR-4a: the notification host. macOS uses `Notification` `actions`; Windows
// uses `toastXml` and `Notification.handleActivation`, where `arguments` tells
// a button from a click on the toast body (spikes/SP-6/FINDINGS.md).

import assert from "node:assert/strict";
import test from "node:test";
import { createNotifier } from "../../src/notifier.js";
import { createFakeElectron } from "./fake-electron.js";

/** @param {string} platform */
function setup(platform) {
  const fake = createFakeElectron({ mac: platform === "darwin" });
  const notifier = createNotifier({
    electron: fake.electron,
    platform,
    clock: { nowMs: () => 1000 },
    log: () => {},
  });
  return { fake, notifier };
}

test("plan:TR-4a-14 macOS: buttons are `actions`; a button and the body call their own handlers", () => {
  const { fake, notifier } = setup("darwin");
  /** @type {string[]} */
  const hits = [];
  notifier.show({
    title: "Approval needed",
    body: "Slack: hi",
    buttons: [{ label: "Review", onClick: () => hits.push("button") }],
    onClick: () => hits.push("body"),
  });
  const [n] = fake.notifications;
  assert.equal(n.shown, true);
  assert.equal(n.options.title, "Approval needed");
  assert.equal(n.options.body, "Slack: hi");
  assert.deepEqual(n.options.actions, [{ type: "button", text: "Review" }]);
  n.events.action({}, 0);
  n.events.click();
  assert.deepEqual(hits, ["button", "body"]);
});

test("plan:TR-4a-15 Windows: toastXml with escaped text; `arguments` tells a button from the body", () => {
  const { fake, notifier } = setup("win32");
  assert.equal(typeof fake.win.activation, "function");
  /** @type {string[]} */
  const hits = [];
  notifier.show({
    title: 'A & <b> "q"',
    body: "line",
    buttons: [
      { label: "Review", onClick: () => hits.push("button") },
      { label: "Open", onClick: () => hits.push("second") },
    ],
    onClick: () => hits.push("body"),
  });
  const [n] = fake.notifications;
  const xml = n.options.toastXml;
  assert.match(xml, /A &amp; &lt;b&gt; &quot;q&quot;/);
  assert.doesNotMatch(xml, /<b>/);
  const launch = /launch="([^"]+)"/.exec(xml)?.[1];
  const args = [
    ...xml.matchAll(/<action content="([^"]+)" arguments="([^"]+)"/g),
  ];
  assert.deepEqual(
    args.map((m) => m[1]),
    ["Review", "Open"],
  );
  assert.ok(launch && args[0][2].startsWith(launch));
  fake.win.activation?.({ type: "click", arguments: args[1][2] });
  fake.win.activation?.({ type: "click", arguments: launch });
  fake.win.activation?.({ type: "click", arguments: "n0:0" });
  assert.deepEqual(hits, ["second", "body"]);
});
