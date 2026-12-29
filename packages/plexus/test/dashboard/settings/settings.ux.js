// Settings > Send policy, Credentials and command links: acceptance
// scenarios UX-settings-01, 02, 04, 05 and UX-README-04 (plan DB-7a), run by
// `npm run test:ux` through the DB-0 harness.

import assert from "node:assert/strict";
import test from "node:test";
import { USER_TOKEN, waitFor } from "../../core/server/harness.js";
import { FAKE_TOKEN, openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const OUTLET = "integration-fake";
const AUTO_TRUST = "The drafting agent, within the integration's target schema";

const MERGE_TARGET = {
  required: ["repo", "number", "base", "head_sha"],
  properties: { repo: {}, number: {}, base: {}, head_sha: {}, head: {} },
};

/**
 * Fake `policy.show`, `policy.set` and `outbox.catalog` over one outlet;
 * `calls` collects the `policy.set` arguments.
 * @param {Record<string, unknown>} [fields] The outlet's starting policy.
 * @param {Record<string, object>} [schemas] Each action's target schema.
 */
function policyServer(fields = {}, schemas = { comment: {} }) {
  /** @type {any[]} */
  const calls = [];
  const state = {
    outlets: [
      {
        outlet: OUTLET,
        mode: "ask",
        actions: {},
        chat_approval: false,
        ...fields,
      },
    ],
  };
  const handlers = {
    "policy.show": async () => structuredClone(state),
    "policy.set": async (/** @type {any} */ args) => {
      calls.push(args);
      /** @type {any} */
      const o = state.outlets[0];
      for (const key of ["mode", "chat_approval"]) {
        if (key in args) o[key] = args[key];
      }
      if ("auto_when" in args) o.auto_when = args.auto_when;
      if (args.project) {
        o.projects ??= {};
        o.projects[args.project] ??= {};
      }
      const actions = args.project ? o.projects[args.project] : o.actions;
      for (const [name, mode] of Object.entries(args.actions ?? {})) {
        if (mode === null) delete actions[name];
        else actions[name] = mode;
      }
      return structuredClone(state);
    },
    "job.list": async () => ({
      items: [{ id: "apollo", title: "Apollo" }],
      next_cursor: null,
    }),
    "outbox.catalog": async () => ({
      actions: Object.entries(schemas).map(([action, target_schema]) => ({
        integration: OUTLET,
        action,
        target_schema,
        content_schema: {},
        mode: state.outlets[0].mode,
        chat_approval: false,
      })),
    }),
  };
  return { calls, handlers };
}

/**
 * Fake `secret.list` and `secret.set`; `calls` collects `secret.set` args.
 */
function secretServer() {
  /** @type {any[]} */
  const calls = [];
  let present = false;
  const handlers = {
    "secret.list": async () => ({
      secrets: [
        {
          name: "github_token",
          declared_by: [OUTLET],
          present,
          backend: "keychain",
        },
      ],
    }),
    "secret.set": async (/** @type {any} */ args) => {
      calls.push(args);
      present = true;
      return { name: args.name, present: true };
    },
  };
  return { calls, handlers };
}

test("ux:UX-settings-01 moving an outlet from ask to auto confirms with the trust text before policy.set; a move towards ask needs no confirm", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  const outlet = page.getByRole("region", { name: `Outlet ${OUTLET}` });
  const mode = outlet.getByLabel("Mode", { exact: true });
  await mode.selectOption("auto");
  // The trust text shows under the control when selected.
  await outlet.getByText(AUTO_TRUST).first().waitFor();
  await outlet.getByRole("button", { name: "Save" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const text = (await dialog.textContent()) ?? "";
  assert.ok(text.includes(AUTO_TRUST), text);
  assert.ok(text.includes(`Outlet ${OUTLET}`), text);
  assert.equal(fake.calls.length, 0, "nothing is sent before the confirm");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await waitFor(() => fake.calls.length === 1, "policy.set");
  assert.deepEqual(fake.calls[0], {
    outlet: OUTLET,
    mode: "auto",
    actions: {},
    chat_approval: false,
  });

  // Back towards ask: saved at once, no confirm.
  await mode.selectOption("ask");
  await outlet.getByRole("button", { name: "Save" }).click();
  await waitFor(() => fake.calls.length === 2, "second policy.set");
  assert.equal(fake.calls[1].mode, "ask");
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("iter:SETTINGS-UI-1 the send policy leaves out an integration that is turned off until Show is pressed", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer();
  const outlet = { mode: "ask", actions: {}, chat_approval: false };
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        ...fake.handlers,
        "policy.show": async () => ({
          outlets: [
            { ...outlet, outlet: "github" },
            { ...outlet, outlet: "jira" },
          ],
        }),
        "plugin.list": async () => ({
          plugins: [
            { id: "integration-github", state: "ready" },
            { id: "integration-jira", state: "disabled" },
          ],
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  await page.getByRole("heading", { name: "GitHub" }).waitFor();
  const jira = page.getByRole("region", { name: "Outlet jira" });
  assert.equal(await jira.count(), 0);
  await page.getByText("Turned off: Jira").waitFor();
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await jira.waitFor();
});

test("ux:UX-settings-04 the Credentials tab shows no token and offers no copy; a secret value is cleared after secret.set returns", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = secretServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/credentials`);
  const tab = page.getByTestId("screen");
  await tab.getByText("github_token").first().waitFor();
  await tab.getByRole("button", { name: "Rotate user token" }).waitFor();

  const html = await page.content();
  for (const secret of [USER_TOKEN, FAKE_TOKEN, "pxa_", "pxu_"]) {
    assert.equal(html.includes(secret), false, `page holds ${secret}`);
  }
  assert.equal(await tab.getByRole("button", { name: /copy/i }).count(), 0);

  await tab.getByRole("button", { name: "Set github_token" }).click();
  const field = tab.getByLabel("Value for github_token");
  assert.equal(await field.getAttribute("type"), "password");
  await field.fill("s3cret-value");
  await tab.getByRole("button", { name: "Save github_token" }).click();
  await waitFor(() => fake.calls.length === 1, "secret.set");
  assert.deepEqual(fake.calls[0], {
    name: "github_token",
    value: "s3cret-value",
  });
  await field.waitFor({ state: "detached" });
  const values = await page.evaluate(() =>
    [...document.querySelectorAll("input")].map((i) => i.value),
  );
  assert.equal(values.includes("s3cret-value"), false);
});

test("ux:UX-settings-05 Rotate user token warns that every browser is signed out, then this page shows the signed-out modal", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/credentials`);
  await page.getByRole("button", { name: "Rotate user token" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(
      "This signs out every browser, including this one. The tray app reads the new token from the secret store.",
    )
    .waitFor();
  await dialog.getByRole("button", { name: "Rotate" }).click();

  await page.getByText("You have been signed out").waitFor();
  await page.getByText("plexus open").first().waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
  const after = await ux.call("board.show");
  assert.equal(after.status, 401);
});

test("ux:UX-README-04 a command link asks for the secret value and runs nothing until Run; a link for a non-user command is refused", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = secretServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/cmd/secret.set?name=github_token`);
  const screen = page.getByTestId("screen");
  await screen
    .getByText("Store a secret value in the OS secret store.")
    .waitFor();
  await screen.getByText("secret.set", { exact: true }).waitFor();
  assert.equal(await screen.getByLabel("name").inputValue(), "github_token");
  const value = screen.getByLabel("value");
  assert.equal(await value.getAttribute("type"), "password");
  assert.equal(await value.inputValue(), "");
  // A round trip after the form is drawn: still nothing has run.
  await ux.call("board.show");
  assert.equal(fake.calls.length, 0);

  await value.fill("v-123");
  await screen.getByRole("button", { name: "Run" }).click();
  await waitFor(() => fake.calls.length === 1, "secret.set");
  assert.deepEqual(fake.calls[0], { name: "github_token", value: "v-123" });
  await screen.getByRole("link", { name: /Credentials/ }).waitFor();
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll("input")].some((i) => i.value === "v-123"),
    ),
    false,
  );

  await page.goto(`${baseUrl}/#/cmd/job.list`);
  await screen.getByText("This command does not need a link.").waitFor();
  assert.equal(await screen.getByRole("button", { name: "Run" }).count(), 0);
});

test("ux:UX-settings-auto-when-01 the page lists an outlet's rules with target, jobs, until, expired and require", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({
    auto_when: [
      {
        name: "old",
        action: "comment",
        target: { repo: ["example-org/*"] },
        jobs: ["example-job"],
        until: "2020-01-01T00:00:00Z",
        require: ["plexus_worktree"],
      },
    ],
  });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  const rules = page.getByRole("group", { name: `Rules ${OUTLET}` });
  const row = rules.getByRole("row", { name: /old/ });
  await row.waitFor();
  const text = (await row.textContent()) ?? "";
  for (const part of [
    "comment",
    "repo: example-org/*",
    "example-job",
    "2020-01-01T00:00:00Z",
    "expired",
    "plexus_worktree",
  ]) {
    assert.ok(text.includes(part), `${part} in ${text}`);
  }
});

test("ux:UX-settings-auto-when-03 rules are added, edited and removed with policy.set sending the outlet's whole list", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({
    auto_when: [{ name: "old", action: "comment" }],
  });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  const rules = page.getByRole("group", { name: `Rules ${OUTLET}` });
  await rules.getByRole("row", { name: /old/ }).waitFor();
  await rules.getByRole("button", { name: "+ Add rule" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("More limits").click();
  await dialog.getByLabel("Rule name").fill("old");
  await dialog.getByRole("button", { name: "Add rule" }).click();
  await dialog.getByText("Another rule is already named old").waitFor();
  assert.equal(fake.calls.length, 0, "an invalid rule is not sent");
  await dialog.getByLabel("Rule name").fill("new");
  await dialog.getByLabel("Only for these jobs").fill("a*");
  await dialog.getByRole("button", { name: "Add rule" }).click();
  await page
    .getByRole("dialog", { name: "Loosen send policy?" })
    .getByRole("button", { name: "Confirm" })
    .click();
  await waitFor(() => fake.calls.length === 1, "policy.set for add");
  assert.deepEqual(Object.keys(fake.calls[0]).sort(), ["auto_when", "outlet"]);
  assert.deepEqual(
    fake.calls[0].auto_when.map((/** @type {any} */ r) => r.name),
    ["old", "new"],
  );
  await rules.getByRole("row", { name: /new/ }).waitFor();

  // Edit.
  await rules.getByRole("button", { name: "Edit rule new" }).click();
  await dialog.getByText("More limits").click();
  await dialog.getByLabel("Only for these jobs").fill("j*");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page
    .getByRole("dialog", { name: "Loosen send policy?" })
    .getByRole("button", { name: "Confirm" })
    .click();
  await waitFor(() => fake.calls.length === 2, "policy.set for edit");
  assert.deepEqual(fake.calls[1].auto_when[1].jobs, ["j*"]);

  // Remove both: the empty list is sent.
  await rules.getByRole("button", { name: "Remove rule old" }).click();
  await waitFor(() => fake.calls.length === 3, "policy.set for remove");
  assert.deepEqual(
    fake.calls[2].auto_when.map((/** @type {any} */ r) => r.name),
    ["new"],
  );
  await rules.getByRole("button", { name: "Remove rule new" }).click();
  await waitFor(() => fake.calls.length === 4, "policy.set for last remove");
  assert.deepEqual(fake.calls[3].auto_when, []);
});

test("ux:UX-settings-auto-when-04 adding a rule asks for the loosening confirm; an end date and removing do not", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({
    auto_when: [{ name: "old", action: "comment" }],
  });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  const rules = page.getByRole("group", { name: `Rules ${OUTLET}` });
  await rules.getByRole("row", { name: /old/ }).waitFor();
  await rules.getByRole("button", { name: "+ Add rule" }).click();
  const form = page.getByRole("dialog", { name: "Send without approval" });
  await form.getByText("More limits").click();
  await form.getByLabel("Rule name").fill("new");
  await form.getByRole("button", { name: "Add rule" }).click();

  const confirm = page.getByRole("dialog", { name: "Loosen send policy?" });
  await confirm.waitFor();
  const text = (await confirm.textContent()) ?? "";
  assert.ok(text.includes(AUTO_TRUST), text);
  assert.ok(text.includes(`Outlet ${OUTLET}, action comment: rule new`), text);
  assert.equal(fake.calls.length, 0, "nothing is sent before the confirm");

  await confirm.getByRole("button", { name: "Cancel" }).click();
  await form.waitFor();
  assert.equal(fake.calls.length, 0, "Cancel sends nothing");

  await form.getByRole("button", { name: "Add rule" }).click();
  await confirm.getByRole("button", { name: "Confirm" }).click();
  await waitFor(() => fake.calls.length === 1, "policy.set after Confirm");
  await rules.getByRole("row", { name: /new/ }).waitFor();

  // Narrowing: an added end date saves without a confirm.
  await rules.getByRole("button", { name: "Edit rule new" }).click();
  const edit = page.getByRole("dialog", { name: "Edit rule new" });
  await edit.getByText("More limits").click();
  await edit.getByLabel("Until").fill("2030-01-31");
  await edit.getByRole("button", { name: "Save" }).click();
  await waitFor(() => fake.calls.length === 2, "policy.set for narrowing");
  assert.equal(await confirm.count(), 0, "no confirm for a narrowing edit");

  await rules.getByRole("button", { name: "Remove rule old" }).click();
  await waitFor(() => fake.calls.length === 3, "policy.set for remove");
  assert.equal(await confirm.count(), 0, "no confirm for Remove");
});

test("ux:UX-settings-auto-when-05 the form asks for the action's own limits and says what the rule allows", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({}, { comment: {}, "pr.merge": MERGE_TARGET });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  await page.getByRole("button", { name: "+ Add rule" }).click();
  const form = page.getByRole("dialog", { name: "Send without approval" });
  await form.getByLabel("Action").waitFor();
  assert.equal(await form.getByLabel("Repository").count(), 0);
  await form.getByLabel("Action").selectOption("pr.merge");
  await form
    .getByText("Pull requests in any repository into any branch will be merged")
    .waitFor();
  assert.equal(await form.getByRole("checkbox").count(), 0);
  await form.getByLabel("Repository").fill("example-org/app");
  await form.getByLabel("Into branch").fill("main");
  await form
    .getByText(
      "Pull requests in example-org/app into main will be merged without asking you, for any job.",
    )
    .waitFor();
  await form.getByRole("button", { name: "Add rule" }).click();
  await page
    .getByRole("dialog", { name: "Loosen send policy?" })
    .getByRole("button", { name: "Confirm" })
    .click();
  await waitFor(() => fake.calls.length === 1, "policy.set");
  assert.deepEqual(fake.calls[0].auto_when, [
    {
      name: "pr-merge-app",
      action: "pr.merge",
      target: { repo: ["example-org/app"], base: ["main"] },
    },
  ]);
});

test("ux:UX-settings-auto-when-06 renaming a rule in the form keeps everything else it holds", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const rule = {
    name: "old",
    action: "pr.merge",
    target: { method: ["squash"], repo: ["example-org/a", "example-org/b*"] },
    jobs: ["a*", "b"],
    until: "2030-01-01T08:30:00Z",
    require: ["pushed_by_job"],
  };
  const fake = policyServer(
    { auto_when: [rule] },
    { "pr.merge": MERGE_TARGET },
  );
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  await page.getByRole("button", { name: "Edit rule old" }).click();
  const form = page.getByRole("dialog", { name: "Edit rule old" });
  assert.equal(await form.getByLabel("method").inputValue(), "squash");
  assert.equal(await form.getByRole("checkbox").isChecked(), true);
  await form.getByText("More limits").click();
  await form.getByLabel("Rule name").fill("new");
  await form.getByRole("button", { name: "Save" }).click();
  await waitFor(() => fake.calls.length === 1, "policy.set, with no confirm");
  assert.deepEqual(fake.calls[0].auto_when, [{ ...rule, name: "new" }]);
});

test("ux:UX-settings-auto-when-02 a warning shows while an outlet's mode is auto and not otherwise", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({ mode: "auto" });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  await page
    .getByText(`Actions on ${OUTLET} are sent without approval`)
    .waitFor();

  const ask = policyServer();
  const ux2 = await openPairedPage(t, { server: { handlers: ask.handlers } });
  if (!ux2) return;
  await ux2.page.goto(`${ux2.baseUrl}/#/settings/policy`);
  await ux2.page.getByRole("region", { name: `Outlet ${OUTLET}` }).waitFor();
  assert.equal(
    await ux2.page.getByText("are sent without approval").count(),
    0,
  );
});

test("ux:UX-settings-direct-01 an action can be direct, and a project can differ", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = policyServer({
    directable: ["comment"],
    direct_default: ["comment"],
  });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/policy`);
  const mode = page.getByLabel("Mode for comment");
  await mode.waitFor();
  assert.match(String(await mode.textContent()), /inherit \(direct\)/);

  // Asking for one project tightens it: no confirm.
  const box = page.getByRole("group", { name: `Projects ${OUTLET}` });
  await box.getByLabel(`Project mode for ${OUTLET}`).selectOption("ask");
  await box.getByRole("button", { name: "+ Add for project" }).click();
  await waitFor(() => fake.calls.length === 1, "policy.set for the project");
  assert.deepEqual(fake.calls[0], {
    outlet: OUTLET,
    project: "apollo",
    actions: { comment: "ask" },
  });
  // Removing it returns to direct, so it confirms.
  await box.getByRole("button", { name: "Remove comment for Apollo" }).click();
  const confirm = page.getByRole("dialog", { name: "Loosen send policy?" });
  await confirm.getByText(/Project apollo: .*ask to direct/).waitFor();
  assert.equal(fake.calls.length, 1);
  await confirm.getByRole("button", { name: "Confirm" }).click();
  await waitFor(() => fake.calls.length === 2, "policy.set for remove");
  assert.deepEqual(fake.calls[1].actions, { comment: null });
});
