// Plain unit tests for the page shell's pure modules (plan DB-1a). The
// browser scenarios are in `shell.ux.js`.

import assert from "node:assert/strict";
import test from "node:test";
import { errorText } from "../../../src/dashboard/shell/assets/errors.js";
import {
  bannerItem,
  dismissKey,
  flagState,
  groupItems,
  inlineAction,
  itemRoute,
  openLabel,
  sortItems,
  today,
} from "../../../src/dashboard/shell/assets/needs-you.js";
import { parseRoute } from "../../../src/dashboard/shell/assets/routes.js";
import { createSseParser } from "../../../src/dashboard/shell/assets/sse.js";
import {
  reconnectDelay,
  throttle,
} from "../../../src/dashboard/shell/assets/timing.js";

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 */
const err = (code, message, details = {}) => ({
  code,
  message,
  details,
  request_id: "01JQ9D2B7C8E0F1G2H3J4K5M6N",
});

test("plan:DB-1a-1 errorText maps each error code to the toast text of ux/README.md section 8", () => {
  assert.equal(
    errorText(err("usage", "Bad section.")),
    "Could not save: Bad section.",
  );
  assert.equal(errorText(err("invalid", "No.")), "Could not save: No.");
  assert.equal(
    errorText(err("not_found", "x"), { thing: "Job node22" }),
    "Job node22 no longer exists",
  );
  assert.equal(errorText(err("not_found", "x")), "It no longer exists");
  assert.equal(
    errorText(err("conflict", "Job node22 changed.")),
    "Changed since you opened it: Job node22 changed.",
  );
  assert.equal(
    errorText(err("forbidden", "Agents may not.")),
    "Not allowed: Agents may not.",
  );
  assert.equal(
    errorText(err("unsupported", "x", { plugin: "integration-fake" })),
    "integration-fake does not support this",
  );
  assert.equal(
    errorText(err("unsupported", "x")),
    "The plugin does not support this",
  );
  assert.equal(
    errorText(err("unavailable", "The plugin is busy.")),
    "Not available: The plugin is busy. Try again later.",
  );
  assert.equal(
    errorText(err("unavailable", "The plugin timed out."), {
      retryAfter: "30",
    }),
    "Not available: The plugin timed out. Try again later. Retry after 30 s.",
  );
  assert.equal(
    errorText(err("internal", "boom")),
    "Plexus hit an error. Request 01JQ9D2B7C8E0F1G2H3J4K5M6N is in the log.",
  );
});

test("plan:DB-1a-2 parseRoute reads the hash routes of ux/README.md section 2 and flags unknown ones", () => {
  assert.deepEqual(parseRoute(""), {
    name: "board",
    param: "",
    query: {},
    unknown: false,
  });
  assert.deepEqual(parseRoute("#/"), {
    name: "board",
    param: "",
    query: {},
    unknown: false,
  });
  // The Inbox had a screen before its items were only on the board.
  assert.deepEqual(parseRoute("#/inbox"), parseRoute("#/board"));
  assert.equal(parseRoute("#/outbox").name, "outbox");
  assert.equal(parseRoute("#/sessions").name, "sessions");
  assert.equal(parseRoute("#/setup").name, "setup");
  assert.equal(parseRoute("#/needs-you").name, "needs-you");
  assert.deepEqual(parseRoute("#/attention/01JQ9D0000000000000000000A"), {
    name: "attention",
    param: "01JQ9D0000000000000000000A",
    query: {},
    unknown: false,
  });
  assert.equal(parseRoute("#/board?attention=1").query.attention, "1");
  assert.deepEqual(parseRoute("#/card/job:node22"), {
    name: "card",
    param: "job:node22",
    query: {},
    unknown: false,
  });
  assert.deepEqual(parseRoute("#/approvals/action:A1"), {
    name: "approvals",
    param: "action:A1",
    query: {},
    unknown: false,
  });
  // The addresses an action and a proposal had before keep working.
  assert.deepEqual(parseRoute("#/action/A1?window=1"), {
    name: "approvals",
    param: "action:A1",
    query: { window: "1" },
    unknown: false,
  });
  assert.equal(parseRoute("#/proposal/p1").param, "proposal:p1");
  assert.deepEqual(parseRoute("#/settings/backup"), {
    name: "settings",
    param: "backup",
    query: {},
    unknown: false,
  });
  assert.deepEqual(parseRoute("#/cmd/secret.set?name=github_token"), {
    name: "cmd",
    param: "secret.set",
    query: { name: "github_token" },
    unknown: false,
  });
  assert.deepEqual(parseRoute("#/board?label=project%3Abuild"), {
    name: "board",
    param: "",
    query: { label: "project:build" },
    unknown: false,
  });
  for (const hash of [
    "#/nope",
    "#/settings/bogus",
    "#/card",
    "#/inbox/extra",
    "#nope",
  ]) {
    const route = parseRoute(hash);
    assert.equal(route.name, "board", hash);
    assert.equal(route.unknown, true, hash);
  }
});

test("plan:DB-1a-3 needs-you: flag count and severity, page order and groups, banner choice, targets and inline actions", () => {
  /** @param {string} kind @param {string | null} [id] */
  const item = (kind, id = null) => ({
    kind,
    id,
    text: `${kind} item`,
    command: null,
  });
  assert.deepEqual(flagState([]), { count: 0, severity: null });
  assert.deepEqual(flagState([item("approval", "A"), item("question", "M")]), {
    count: 2,
    severity: "warn",
  });
  assert.deepEqual(flagState([item("approval", "A"), item("plugin", "p")]), {
    count: 2,
    severity: "error",
  });

  const sorted = sortItems([
    item("storage"),
    item("plugin", "p"),
    item("backup"),
    item("approval", "A"),
    item("failed_send", "F"),
  ]).map((i) => i.kind);
  assert.deepEqual(sorted, [
    "approval",
    "failed_send",
    "plugin",
    "backup",
    "storage",
  ]);

  const both = [item("backup"), item("storage")];
  assert.equal(bannerItem(both, () => false)?.kind, "storage");
  assert.equal(
    bannerItem(both, (k) => k === "storage"),
    null,
  );
  assert.equal(bannerItem([item("backup")], () => false)?.kind, "backup");
  assert.equal(
    bannerItem([item("approval", "A")], () => false),
    null,
  );

  assert.equal(dismissKey("backup"), "px.banner.backup");
  assert.equal(today(new Date(2027, 2, 3, 23, 59)), "2027-03-03");

  assert.equal(itemRoute(item("approval", "A1")), "#/approvals/action:A1");
  assert.equal(itemRoute(item("failed_send", "A2")), "#/approvals/action:A2");
  assert.equal(itemRoute(item("proposal", "p-1")), "#/approvals/proposal:p-1");
  assert.equal(itemRoute(item("failed_delivery", "M")), "#/sessions");
  assert.equal(itemRoute(item("plugin", "x")), "#/settings/plugins");
  assert.equal(itemRoute(item("backup")), "#/settings/backup");
  assert.equal(itemRoute(item("storage")), "#/settings/storage");
  assert.equal(itemRoute(item("question", "M")), null);

  // The Needs-you page: groups, link labels and inline actions.
  /** @param {string} kind @param {string} id @param {string} command */
  const withCommand = (kind, id, command) => ({ ...item(kind, id), command });
  const groups = groupItems([
    withCommand("plugin", "p", "plugin.restart"),
    item("approval", "A1"),
    item("proposal", "x"),
    item("approval", "A2"),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.kind, g.title, g.items.map((i) => i.id)]),
    [
      ["approval", "Approvals", ["A1", "A2"]],
      ["proposal", "Config proposals", ["x"]],
      ["plugin", "Plugins", ["p"]],
    ],
  );
  assert.deepEqual(groupItems([]), []);

  assert.equal(openLabel("approval"), "Review");
  assert.equal(openLabel("proposal"), "Review");
  assert.equal(openLabel("failed_send"), "Review and retry");
  assert.equal(openLabel("failed_delivery"), "Open");

  assert.deepEqual(inlineAction(item("question", "M")), {
    label: "Reply",
    command: null,
  });
  assert.deepEqual(inlineAction(withCommand("plugin", "p", "plugin.restart")), {
    label: "Restart",
    command: "plugin.restart",
  });
  assert.deepEqual(inlineAction(withCommand("plugin", "p", "plugin.enable")), {
    label: "Enable",
    command: "plugin.enable",
  });
  assert.deepEqual(
    inlineAction({ ...item("backup"), command: "backup.create" }),
    {
      label: "Back up now",
      command: "backup.create",
    },
  );
  for (const kind of ["approval", "failed_send", "proposal", "storage"]) {
    assert.equal(inlineAction(item(kind, "i")), null, kind);
  }
});

test("plan:DB-1a-4 the SSE parser yields frames across chunk boundaries and skips comments", () => {
  /** @type {any[]} */
  const frames = [];
  const parser = createSseParser((f) => frames.push(f));
  parser.push("retry: 3000\n\n: ping\n\nevent: hel");
  parser.push('lo\ndata: {"rev":5,"api":1}\n\nid: 7\r\nevent: change\r\n');
  parser.push('data: {"rev":7,\ndata: "events":[]}\n\n');
  parser.push('data: {"rev":8}\n\n');
  assert.deepEqual(frames, [
    { event: "hello", data: '{"rev":5,"api":1}', id: null },
    { event: "change", data: '{"rev":7,\n"events":[]}', id: "7" },
    { event: "message", data: '{"rev":8}', id: null },
  ]);
});

test("plan:DB-1a-5 reconnect backoff is 1 s, 2 s, 4 s, 8 s, then every 15 s", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 9].map(reconnectDelay),
    [1000, 2000, 4000, 8000, 15000, 15000, 15000],
  );
});

test("plan:DB-1a-6 throttle runs at once, then at most once per period with one trailing call", () => {
  /** @type {{ fn: () => void, at: number }[]} */
  let pending = [];
  let now = 0;
  const timers = {
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
      const t = { fn, at: now + ms };
      pending.push(t);
      return t;
    },
    clearTimeout: (/** @type {any} */ t) => {
      pending = pending.filter((p) => p !== t);
    },
  };
  const advance = (/** @type {number} */ ms) => {
    now += ms;
    const due = pending.filter((p) => p.at <= now);
    pending = pending.filter((p) => p.at > now);
    for (const p of due) p.fn();
  };
  let calls = 0;
  const run = throttle(() => calls++, 1000, timers);
  run();
  assert.equal(calls, 1);
  run();
  run();
  run();
  assert.equal(calls, 1);
  advance(999);
  assert.equal(calls, 1);
  advance(1);
  assert.equal(calls, 2);
  advance(5000);
  assert.equal(calls, 2);
  run();
  assert.equal(calls, 3);
});
