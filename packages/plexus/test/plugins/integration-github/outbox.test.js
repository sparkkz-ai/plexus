// IG-2: one integration-github action through the outbox commands (OB-1
// draft and submit) with the real plugin, then the send step through the
// plugin directly, all replaying recorded fixtures (OB-2b sends later).
import assert from "node:assert/strict";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext } from "plexus-plugin-sdk";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { OPTS, openOutboxHarness } from "../../core/outbox/harness.js";

const REPLAY = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "outbox",
);
const S = "5a5b5c5d5e5f50515253545556575859505a5b5c";

test(
  "plan:IG-2-16 a review drafted and submitted through the outbox is sent by the plugin from recorded fixtures",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const secrets = { github_token: "github-fake-token-0003" };
    const ctx = createContext(
      { secrets, test: { replay_dir: REPLAY } },
      { stderr: new Writable({ write: (_c, _e, done) => done() }) },
    );
    const plugin = createPlugin({ now: () => h.w.clock.nowMs() });
    const config = { me: "octo-me", repos: ["example-org/tools"] };
    assert.deepEqual(await plugin.init({ config, secrets }, ctx), { ok: true });

    /** @type {Record<string, any>} */
    const methods = plugin.actions;
    for (const m of ["list", "validate", "preview"]) {
      h.plugins.on[`actions.${m}`] = (/** @type {any} */ p) =>
        methods[m](p, ctx);
    }
    h.plugins.on["actions.send"] = () => {
      throw new Error("OB-1 never sends");
    };

    const drafted = await h.ok(
      "outbox.draft",
      {
        integration: "github",
        action: "review",
        target: { repo: "example-org/tools", number: 5, event: "APPROVE" },
        content: "Looks good; ship it.",
        summary: "Approve the lint rule",
      },
      "agent",
    );
    assert.equal(drafted.state, "draft");
    assert.deepEqual(drafted.target, {
      repo: "example-org/tools",
      number: 5,
      event: "APPROVE",
      head_sha: S,
    });
    const submitted = await h.ok("outbox.submit", { id: drafted.id }, "agent");
    assert.equal(submitted.state, "submitted");
    assert.equal(h.plugins.count("actions.send"), 0);

    const shown = await h.ok("outbox.show", { id: drafted.id });
    const sent = await plugin.actions.send(
      {
        id: shown.id,
        action: shown.action,
        target: shown.target,
        content: "Looks good; ship it.",
      },
      ctx,
    );
    assert.deepEqual(sent, {
      ok: true,
      url: "https://github.com/example-org/tools/pull/5#pullrequestreview-70002",
      external_id: "70002",
    });
  },
);
