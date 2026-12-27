// The host's own start options: Settings > Agent host and the start dialog
// are drawn from what the host describes. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/** A host with one option no real host has; `calls` collects the writes. */
function hostServer() {
  /** @type {{ name: string, args: any }[]} */
  const calls = [];
  /** @type {{ user?: string, project?: string }} */
  const saved = {};
  const status = (/** @type {boolean} */ forProject) => ({
    host: "host-fake",
    name: "Fake",
    state: "ready",
    capabilities: {
      spawn: "cli",
      wake: "none",
      completion_push: false,
      focus: "none",
      whoami_env: [],
    },
    start_options: [
      {
        id: "planet",
        label: "Open on",
        choices: [
          { id: "mars", label: "Mars" },
          { id: "venus", label: "Venus" },
        ],
        default: "mars",
        value: (forProject && saved.project) || saved.user || "mars",
        from:
          forProject && saved.project
            ? "project"
            : saved.user
              ? "user"
              : "host",
      },
    ],
  });
  const handlers = {
    "host.status": async (/** @type {any} */ args) => status(!!args?.job),
    "host.setOptions": async (/** @type {any} */ args) => {
      calls.push({ name: "host.setOptions", args });
      saved[args.project ? "project" : "user"] =
        args.options.planet ?? undefined;
      return { start_options: status(!!args.project).start_options };
    },
    "job.list": async () => ({
      items: [{ id: "apollo", title: "Apollo" }],
      next_cursor: null,
    }),
  };
  return { calls, handlers };
}

test("ux:UX-host-options-01 Settings > Agent host sets an option for every project or one, and takes it back", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = hostServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/host`);
  const option = page.getByLabel("Open on");
  await option.waitFor();
  assert.deepEqual(await option.locator("option").allTextContents(), [
    "Default (Mars)",
    "Mars",
    "Venus",
  ]);
  await option.selectOption("venus");
  await waitFor(() => fake.calls.length === 1, "the first save");
  assert.deepEqual(fake.calls[0].args, { options: { planet: "venus" } });

  await page.getByLabel("For", { exact: true }).selectOption("apollo");
  await page
    .getByLabel("Open on")
    .locator("option", { hasText: "As every project (Venus)" })
    .waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("Open on").inputValue(), "");
  await page.getByLabel("Open on").selectOption("mars");
  await waitFor(() => fake.calls.length === 2, "the project's save");
  assert.deepEqual(fake.calls[1].args, {
    options: { planet: "mars" },
    project: "apollo",
  });
  await waitFor(
    async () => (await page.getByLabel("Open on").inputValue()) === "mars",
    "the project's value shown",
  );
  await page.getByLabel("Open on").selectOption("");
  await waitFor(() => fake.calls.length === 3, "the value taken back");
  assert.deepEqual(fake.calls[2].args.options, { planet: null });
});
