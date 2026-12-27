// integration-confluence (plugin/integration.md 8): page.create and
// page.update, driven through the SDK context replaying the recorded
// fixtures.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext } from "plexus-plugin-sdk";
import { loadTestInputs, validateManifest } from "plexus-plugin-testkit";
import { createPlugin } from "../../../plugins/integration-confluence/src/plugin.js";
import {
  compileCustomSchema,
  validate,
} from "../../../src/core/schemas/index.js";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-confluence",
);
const SCHEMA = "https://plexus.dev/schemas/plugin/integration.schema.json";
const SEND_SCHEMA = `${SCHEMA}#/$defs/sendResult`;
const SITE = "https://wiki.example.com";
const V2 = `${SITE}/wiki/api/v2`;
const inputs = loadTestInputs(PKG);
const CONFIG = inputs.config["integration-confluence"];
const SECRETS = inputs.secrets;
const SCENARIOS = inputs.scenarios["integration-confluence"];
const RECORDED = JSON.parse(
  fs.readFileSync(
    path.join(PKG, "test", "fixtures", "integration-confluence", "http.json"),
    "utf8",
  ),
).interactions;

const CREATE = {
  action: "page.create",
  target: { space: "ENG", parent: "65601" },
  content: {
    title: "Payments PRD",
    body: "# Payments PRD\n\n**Status:** draft, *for review*\n\n- Scope\n- Risks\n\nSee [the ERD](https://wiki.example.com/wiki/spaces/ENG/pages/65777).",
    labels: ["prd", "payments"],
  },
};
const UPDATE = {
  action: "page.update",
  target: { id: "65777" },
  content: {
    title: "Payments ERD v2",
    body: "## Changes\n\n| Field | Meaning |\n|---|---|\n| `status` | The feed state |",
    labels: ["erd"],
  },
};

/**
 * @param {string} method @param {string} url @param {number} status
 * @param {any} [body] @param {Record<string, string>} [headers]
 */
const answer = (method, url, status, body = {}, headers = {}) => ({
  request: { method, url },
  response: { status, headers, body },
});

/**
 * The plugin after init, with an SDK context that replays `first` and then
 * the recorded fixtures, and records every request.
 * @param {import("node:test").TestContext} t
 * @param {{first?: any[], interactions?: any[], config?: any, secrets?: any}} [o]
 */
async function start(t, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  t.after(() =>
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const interactions = o.interactions ?? [...(o.first ?? []), ...RECORDED];
  fs.writeFileSync(
    path.join(dir, "http.json"),
    `${JSON.stringify({ interactions })}\n`,
  );
  const params = {
    config: o.config ?? CONFIG,
    secrets: o.secrets ?? SECRETS,
    test: { replay_dir: dir },
  };
  const base = createContext(params);
  /** @type {{method: string, url: string, headers: any, body?: any}[]} */
  const requests = [];
  const ctx = /** @type {any} */ ({
    ...base,
    /** @param {string} url @param {any} [options] */
    http(url, options = {}) {
      requests.push({
        method: String(options.method ?? "GET").toUpperCase(),
        url: String(url),
        headers: options.headers ?? {},
        ...(options.body === undefined
          ? {}
          : { body: JSON.parse(String(options.body)) }),
      });
      return base.http(url, options);
    },
  });
  const plugin = /** @type {any} */ (createPlugin());
  const init = await plugin.init(params, ctx);
  requests.length = 0;
  return { plugin, init, ctx, requests };
}

/** @param {{method: string, url: string, headers: any, body?: any}[]} requests */
const writes = (requests) => requests.filter((r) => r.method !== "GET");

test("plan:CONF-1 the manifest, config schema and kit inputs are valid; the secret is Jira's", async () => {
  const m = await validateManifest(PKG);
  assert.ok(m.ok, JSON.stringify(m.problems));
  assert.equal(m.manifest.id, "integration-confluence");
  assert.deepEqual(
    m.manifest.plugins.map((/** @type {any} */ p) => [p.id, p.interface]),
    [["integration-confluence", "integration"]],
  );
  const jira = await validateManifest(path.join(PKG, "..", "integration-jira"));
  assert.deepEqual(
    m.manifest.secrets.map((/** @type {any} */ s) => s.name),
    jira.manifest.secrets.map((/** @type {any} */ s) => s.name),
  );
  const schema = JSON.parse(
    fs.readFileSync(path.join(PKG, "config.schema.json"), "utf8"),
  );
  const check = compileCustomSchema(schema);
  assert.equal(check(CONFIG).ok, true);
  assert.equal(check({ base_url: SITE }).ok, false);
  assert.equal(check({ ...CONFIG, extra: 1 }).ok, false);
});

test("plan:CONF-2 actions.list declares page.create and page.update with compiling schemas", async (t) => {
  const { plugin, ctx } = await start(t);
  const r = await plugin.actions.list({}, ctx);
  assert.ok(validate(`${SCHEMA}#/$defs/actionsListResult`, r).ok);
  assert.deepEqual(
    r.actions.map((/** @type {any} */ a) => a.name),
    ["page.create", "page.update"],
  );
  /** @type {Record<string, any>} */
  const target = {};
  /** @type {Record<string, any>} */
  const content = {};
  for (const a of r.actions) {
    target[a.name] = compileCustomSchema(a.target_schema);
    content[a.name] = compileCustomSchema(a.content_schema);
  }
  for (const d of SCENARIOS["actions.valid"]) {
    assert.ok(target[d.action](d.target).ok, JSON.stringify(d));
    assert.ok(content[d.action](d.content).ok, JSON.stringify(d));
  }
  /** @type {[string, any][]} */
  const wrong = [
    ["page.create", {}],
    ["page.create", { space: "ENG", parent: "abc" }],
    ["page.create", { space: "E N G" }],
    ["page.update", { id: "65777", version: 0 }],
    ["page.update", { id: "65777", extra: 1 }],
  ];
  for (const [name, t2] of wrong) {
    assert.equal(target[name](t2).ok, false, JSON.stringify(t2));
  }
  for (const c of [
    { title: "T" },
    { title: "", body: "x" },
    { title: "Two\nlines", body: "x" },
    { title: "T", body: "x", labels: ["two words"] },
    { title: "T", body: "x", labels: ["a", "a"] },
  ]) {
    assert.equal(content["page.create"](c).ok, false, JSON.stringify(c));
  }
});

test("behaviour:CONF-AUTH-01 init sends me and the token as Basic auth and checks it once", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "http.json"),
    JSON.stringify({ interactions: RECORDED }),
  );
  const params = {
    config: { ...CONFIG, base_url: `${SITE}/wiki/` },
    secrets: SECRETS,
    test: { replay_dir: dir },
  };
  const base = createContext(params);
  /** @type {any[]} */
  const seen = [];
  const ctx = /** @type {any} */ ({
    ...base,
    /** @param {string} url @param {any} options */
    http(url, options) {
      seen.push({ url, headers: options.headers });
      return base.http(url, options);
    },
  });
  const plugin = /** @type {any} */ (createPlugin());
  assert.deepEqual(await plugin.init(params, ctx), { ok: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${SITE}/wiki/rest/api/user/current`);
  assert.equal(
    seen[0].headers.authorization,
    `Basic ${Buffer.from("me@example.com:confluence-fake-token-5821").toString("base64")}`,
  );
});

test("behaviour:CONF-AUTH-02 init refuses a rejected token and a non-email me, and stays ready offline", async (t) => {
  const rejected = await start(t, {
    interactions: RECORDED.filter(
      (/** @type {any} */ i) => i.response.status === 401,
    ),
  });
  assert.equal(rejected.init.code, "unauthorized");
  const notEmail = await start(t, { config: { ...CONFIG, me: "me" } });
  assert.deepEqual(
    [notEmail.init.code, notEmail.init.field],
    ["invalid", "/config/me"],
  );
  const noSecret = await start(t, { secrets: {} });
  assert.equal(noSecret.init.code, "unauthorized");
  const offline = await start(t, { interactions: [] });
  assert.deepEqual(offline.init, { ok: true });
});

test("behaviour:CONF-VALIDATE-01 validate checks the space, the parent and the title with GET only", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  assert.deepEqual(await plugin.actions.validate(CREATE, ctx), { ok: true });
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url}`),
    [
      `GET ${V2}/spaces?keys=ENG`,
      `GET ${V2}/pages/65601`,
      `GET ${V2}/pages?space-id=98304&title=Payments%20PRD&status=current`,
    ],
  );
  for (const d of SCENARIOS["actions.invalid"]) {
    const r = await plugin.actions.validate(d, ctx);
    assert.equal(r.ok, false, JSON.stringify(d));
    assert.deepEqual([r.code, r.field], ["invalid", d.field], r.reason);
  }
  assert.deepEqual(writes(requests), []);
});

test("behaviour:CONF-VALIDATE-02 validate of page.update checks the page and sets the version it read", async (t) => {
  const { plugin, ctx } = await start(t);
  const r = await plugin.actions.validate(UPDATE, ctx);
  assert.deepEqual(r, { ok: true, target: { id: "65777", version: 4 } });
  const again = await plugin.actions.validate(
    { ...UPDATE, target: r.target },
    ctx,
  );
  assert.deepEqual(again.target, r.target);
  const stale = await plugin.actions.validate(
    { ...UPDATE, target: { id: "65777", version: 3 } },
    ctx,
  );
  assert.equal(stale.code, "conflict");
  assert.match(stale.reason, /changed since the draft \(version 3, now 4\)/);
});

test("behaviour:CONF-VALIDATE-03 validate maps Confluence failures", async (t) => {
  const { plugin, ctx } = await start(t, {
    first: [
      answer("GET", `${V2}/spaces?keys=ENG`, 401, {
        message: "Unauthorized",
      }),
      answer("GET", `${V2}/spaces?keys=ENG`, 429, {}, { "retry-after": "7" }),
      answer("GET", `${V2}/pages/65777`, 503, {}),
    ],
  });
  assert.equal(
    (await plugin.actions.validate(CREATE, ctx)).code,
    "unauthorized",
  );
  const limited = await plugin.actions.validate(CREATE, ctx);
  assert.deepEqual([limited.code, limited.retry_after_s], ["rate_limited", 7]);
  assert.equal(
    (await plugin.actions.validate(UPDATE, ctx)).code,
    "unavailable",
  );
});

test("behaviour:CONF-PREVIEW-01 page.create preview: the parent linked, the space, the title and the body as Markdown", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  const r = await plugin.actions.preview(CREATE, ctx);
  assert.ok(validate(`${SCHEMA}#/$defs/previewResult`, r).ok);
  assert.deepEqual(r.preview, {
    title: "Create a page in ENG: Payments PRD",
    target_label: "Design docs",
    url: `${SITE}/wiki/spaces/ENG/pages/65601/Design+docs`,
    lines: [
      "Action: create a new page",
      "Space: Engineering (ENG)",
      "Parent page: Design docs",
      "Title: Payments PRD",
      "Labels: prd, payments",
      "Body: 8 lines, shown as the text",
    ],
    text: "# Payments PRD\n\n**Status:** draft, *for review*\n\n- Scope\n- Risks\n\nSee [the ERD](https://wiki.example.com/wiki/spaces/ENG/pages/65777).",
  });
  const top = await plugin.actions.preview(
    { ...CREATE, target: { space: "ENG" } },
    ctx,
  );
  assert.equal(top.preview.target_label, "Engineering (ENG)");
  assert.equal(top.preview.url, `${SITE}/wiki/spaces/ENG`);
  assert.equal(
    top.preview.lines[2],
    "Parent page: none, at the top of the space",
  );
  assert.deepEqual(writes(requests), []);
});

test("behaviour:CONF-PREVIEW-02 page.update preview: the current title and version, the new title and the body", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  const r = await plugin.actions.preview(
    { ...UPDATE, target: { id: "65777", version: 4 } },
    ctx,
  );
  assert.ok(validate(`${SCHEMA}#/$defs/previewResult`, r).ok);
  assert.deepEqual(r.preview, {
    title: "Update a page: Payments ERD",
    target_label: "Payments ERD",
    url: `${SITE}/wiki/spaces/ENG/pages/65777/Payments+ERD`,
    lines: [
      "Action: replace the page's title and body",
      "Space: Engineering (ENG)",
      "Parent page: Design docs",
      "Current title: Payments ERD",
      "New title: Payments ERD v2",
      "Current version: 4; this writes version 5",
      "Labels: erd",
      "Body: 5 lines, shown as the text",
    ],
    text: "## Changes\n\n| Field | Meaning |\n| --- | --- |\n| `status` | The feed state |",
  });
  assert.deepEqual(writes(requests), []);
});

test("behaviour:CONF-SEND-01 page.create posts the page as ADF to API v2, then its labels", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  const r = await plugin.actions.send({ id: "a1", ...CREATE }, ctx);
  assert.deepEqual(r, {
    ok: true,
    url: `${SITE}/wiki/spaces/ENG/pages/66001/Payments+PRD`,
    external_id: "66001",
  });
  assert.ok(validate(SEND_SCHEMA, r).ok);
  const [page, labels] = writes(requests);
  assert.equal(page.url, `${V2}/pages`);
  assert.equal(page.headers["content-type"], "application/json");
  const { body, ...rest } = page.body;
  assert.deepEqual(rest, {
    spaceId: "98304",
    status: "current",
    title: "Payments PRD",
    parentId: "65601",
  });
  assert.equal(body.representation, "atlas_doc_format");
  const adf = JSON.parse(body.value);
  assert.deepEqual(
    adf.content.map((/** @type {any} */ n) => n.type),
    ["heading", "paragraph", "bulletList", "paragraph"],
  );
  assert.deepEqual(adf.content[1].content[0], {
    type: "text",
    text: "Status:",
    marks: [{ type: "strong" }],
  });
  assert.deepEqual(
    [labels.method, labels.url, labels.body],
    [
      "POST",
      `${SITE}/wiki/rest/api/content/66001/label`,
      [
        { prefix: "global", name: "prd" },
        { prefix: "global", name: "payments" },
      ],
    ],
  );
});

test("behaviour:CONF-SEND-02 page.update reads the version and writes version + 1, tables as ADF tables", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  const r = await plugin.actions.send(
    { id: "a2", ...UPDATE, target: { id: "65777", version: 4 } },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    url: `${SITE}/wiki/spaces/ENG/pages/65777/Payments+ERD+v2`,
    external_id: "65777",
  });
  assert.deepEqual(
    requests.map((x) => `${x.method} ${x.url}`),
    [
      `GET ${V2}/pages/65777`,
      `PUT ${V2}/pages/65777`,
      `POST ${SITE}/wiki/rest/api/content/65777/label`,
    ],
  );
  const put = requests[1].body;
  assert.deepEqual(
    { ...put, body: undefined },
    {
      id: "65777",
      status: "current",
      title: "Payments ERD v2",
      version: { number: 5 },
      body: undefined,
    },
  );
  const table = JSON.parse(put.body.value).content[1];
  assert.equal(table.type, "table");
  assert.deepEqual(
    table.content[0].content.map((/** @type {any} */ c) => c.type),
    ["tableHeader", "tableHeader"],
  );
});

test("behaviour:CONF-SEND-03 a version conflict on update writes nothing or fails conflict", async (t) => {
  const { plugin, ctx, requests } = await start(t, {
    first: [
      answer("PUT", `${V2}/pages/65777`, 409, {
        errors: [
          {
            status: 409,
            code: "CONFLICT",
            title:
              "Version must be incremented on update. Current version is: 6",
          },
        ],
      }),
    ],
  });
  const stale = await plugin.actions.send(
    { id: "a3", ...UPDATE, target: { id: "65777", version: 3 } },
    ctx,
  );
  assert.equal(stale.code, "conflict");
  assert.match(stale.reason, /version 3, now 4/);
  assert.deepEqual(writes(requests), [], "a stale version writes nothing");

  const raced = await plugin.actions.send(
    { id: "a4", ...UPDATE, target: { id: "65777", version: 4 } },
    ctx,
  );
  assert.equal(raced.code, "conflict");
  assert.match(raced.reason, /409: Version must be incremented/);
  assert.equal(writes(requests).length, 1, "no labels after a failed write");
});

test("behaviour:CONF-SEND-04 send maps failures; a label failure names the page it wrote", async (t) => {
  const { plugin, ctx } = await start(t, {
    first: [
      answer("POST", `${V2}/pages`, 400, {
        errors: [
          { status: 400, title: "A page with this title already exists" },
        ],
      }),
      answer("POST", `${V2}/pages`, 502, {}),
      answer("POST", `${SITE}/wiki/rest/api/content/66001/label`, 403, {
        message: "Not permitted to add labels",
      }),
    ],
  });
  const bad = await plugin.actions.send({ id: "a5", ...CREATE }, ctx);
  assert.equal(bad.code, "invalid");
  assert.match(bad.reason, /400: A page with this title already exists/);
  assert.equal(
    (await plugin.actions.send({ id: "a6", ...CREATE }, ctx)).code,
    "unavailable",
  );
  const labels = await plugin.actions.send({ id: "a7", ...CREATE }, ctx);
  assert.equal(labels.code, "unauthorized");
  assert.match(
    labels.reason,
    /^The page was written \(https:\/\/wiki\.example\.com\/wiki\/spaces\/ENG\/pages\/66001\/Payments\+PRD\), but adding the labels failed/,
  );
  const gone = await plugin.actions.send(
    { id: "a8", ...UPDATE, target: { id: "99999" } },
    ctx,
  );
  assert.deepEqual([gone.code, gone.field], ["invalid", "/target/id"]);
});

test("behaviour:CONF-SEND-05 malformed drafts are refused without a request", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  for (const [d, field] of [
    [{ ...CREATE, action: "page.delete" }, "/action"],
    [{ ...CREATE, target: { space: "ENG", parent: 5 } }, "/target/parent"],
    [{ ...CREATE, content: "text" }, "/content"],
    [{ ...UPDATE, target: { id: "65777", version: 1.5 } }, "/target/version"],
    [{ ...UPDATE, content: { ...UPDATE.content, extra: 1 } }, "/content/extra"],
  ]) {
    for (const m of ["validate", "preview", "send"]) {
      const r = await plugin.actions[m](d, ctx);
      assert.deepEqual(
        [r.code, r.field],
        ["invalid", field],
        `${m} ${JSON.stringify(d)}`,
      );
    }
  }
  assert.deepEqual(requests, []);
});
