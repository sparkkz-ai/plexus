// Title links (UI-7): any job with a linkable ref and every raw inbox item
// link their title to the external object, on the board tile and in the
// popup, in a new tab. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const ITEM_ID = "01JQ9D0000000000000000000B";
const SLACK = { system: "slack", kind: "message", id: "C1/1700.1" };
const URL_OF_MESSAGE = "https://example.test/archives/C1/p17001";

test("ux:UX-board-links-01 an FYI job and a raw inbox item link their titles to the external object on the tile and in the popup, in a new tab, without opening the popup", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const now = new Date().toISOString();
  const item = {
    id: ITEM_ID,
    source: "github",
    key: "github:pr:o/a#7",
    kind: "pr",
    title: "Fix the retry",
    url: "https://example.test/o/a/pull/7",
    summary: null,
    body: "",
    status: "new",
    job: null,
    refs: [],
    received: now,
    updated: now,
    events: [],
  };
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async () => ({ items: [item], next_cursor: null }),
        "inbox.show": async () => item,
        "ref.get": async (/** @type {any} */ args) => ({
          items: args.refs.map((/** @type {any} */ ref) => ({
            ref,
            title: null,
            state: null,
            url: ref.system === "slack" ? URL_OF_MESSAGE : null,
            parent: null,
            attention: null,
            fetched: null,
            error: null,
          })),
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const made = await ux.call("job.create", {
    id: "note",
    title: "A note",
    type: "fyi",
    refs: [{ ...SLACK, role: "primary" }],
  });
  assert.equal(made.body?.ok, true, JSON.stringify(made.body));
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();

  const tile = page.locator('[data-card="job:note"] a.px-title-link');
  await tile.waitFor();
  assert.equal(await tile.getAttribute("href"), URL_OF_MESSAGE);
  assert.equal(await tile.getAttribute("target"), "_blank");
  assert.equal(await tile.getAttribute("rel"), "noopener noreferrer");

  const raw = page.locator(`[data-card="inbox:${ITEM_ID}"] a.px-title-link`);
  await raw.waitFor();
  assert.equal(await raw.getAttribute("href"), item.url);
  assert.equal(await raw.getAttribute("target"), "_blank");
  assert.equal(await raw.getAttribute("rel"), "noopener noreferrer");
  await page
    .context()
    .route("https://example.test/**", (r) =>
      r.fulfill({ body: "<title>x</title>", contentType: "text/html" }),
    );
  const [opened] = await Promise.all([
    page.context().waitForEvent("page"),
    raw.click(),
  ]);
  assert.equal(opened.url(), item.url);
  assert.ok(!page.url().includes("#/card/"), "the popup did not open");

  await page.goto(`${baseUrl}/#/card/job:note`);
  const popup = page.locator("#px-popup-title a.px-title-link");
  await popup.waitFor();
  assert.equal(await popup.getAttribute("href"), URL_OF_MESSAGE);
  assert.equal(await popup.getAttribute("target"), "_blank");

  await page.goto(`${baseUrl}/#/card/inbox:${ITEM_ID}`);
  const itemPopup = page.locator("#px-popup-title a.px-title-link");
  await itemPopup.waitFor();
  assert.equal(await itemPopup.getAttribute("href"), item.url);
  assert.equal(await itemPopup.getAttribute("rel"), "noopener noreferrer");
});
