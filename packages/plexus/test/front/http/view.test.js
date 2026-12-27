// UI-6: `GET /view?path=` renders a `.md` or `.txt` file of the data folder as
// a page for a browser tab, and `POST /view/edit` opens it in the editor.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { loadRegistry } from "../../../src/core/registry/index.js";
import { createHttpHandler } from "../../../src/front/http/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
  linkFile,
  startTestServer,
} from "../../helpers/index.js";

const LOADED = loadRegistry();
const COOKIE = "plexus_session=cookie-user";

/**
 * @param {import("node:test").TestContext} t
 */
async function open(t) {
  const folders = await createTempFolders();
  t.after(() => folders.cleanup());
  const clock = createClock("2027-03-03T10:02:00.000Z");
  const idGen = createIdGenerator({ clock });
  const credentials = {
    authenticate: (/** @type {any} */ p) =>
      p.cookie === "cookie-user"
        ? { credential: "user" }
        : p.token === "agent-token"
          ? { credential: "agent", session: "S", role: "worker" }
          : null,
    session: () => null,
  };
  /** @type {any[]} */
  const invoked = [];
  const handler = createHttpHandler({
    invoke: async (name, input, request) => {
      invoked.push({ name, input, request });
      return { ok: true, result: { path: "x" }, rev: 1 };
    },
    registry: LOADED,
    credentials: /** @type {any} */ (credentials),
    ids: () => idGen.next(),
    rev: () => 1,
    health: { version: "1.0.0", api: 1, pid: 1, started: "x" },
    log: () => {},
    dataDir: folders.dataDir,
  });
  const { port } = await startTestServer(handler, t);
  /**
   * @param {string} method
   * @param {string} pathname
   * @param {Record<string, string>} [headers]
   * @param {string} [body]
   * @returns {Promise<{status: number, headers: http.IncomingHttpHeaders, text: string}>}
   */
  const send = (method, pathname, headers = {}, body) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: pathname,
          headers: { host: `127.0.0.1:${port}`, ...headers },
          agent: false,
          setHost: false,
        },
        (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  /** @param {string} p @param {Record<string, string>} [headers] */
  const get = (p, headers = { cookie: COOKIE }) => send("GET", p, headers);
  /** @param {string} rel @param {string} text */
  const put = async (rel, text) => {
    const abs = path.join(folders.dataDir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  };
  return { ...folders, get, send, put, invoked, port };
}

const view = (/** @type {string} */ p) => `/view?path=${encodeURIComponent(p)}`;

test("plan:UI6-view a Markdown file is rendered with its HTML escaped, links that open safely and a strict CSP", async (t) => {
  const h = await open(t);
  await h.put(
    "jobs/a/runs/1/report.md",
    "# Report\n\n<script>alert(1)</script> <img src=x onerror=alert(2)>\n\n[ok](https://example.com) [bad](javascript:alert(3))\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
  );
  const res = await h.get(view("jobs/a/runs/1/report.md"));
  assert.equal(res.status, 200);
  assert.match(String(res.headers["content-type"]), /^text\/html/);
  assert.match(res.text, /<h1>Report<\/h1>/);
  assert.match(res.text, /<table>/);
  assert.doesNotMatch(res.text, /<script|<img/);
  assert.match(res.text, /&lt;script&gt;/);
  assert.doesNotMatch(res.text, /href="javascript:/);
  assert.match(
    res.text,
    /<a href="https:\/\/example.com" rel="noopener noreferrer" target="_blank">ok<\/a>/,
  );
  assert.match(res.text, /<title>jobs\/a\/runs\/1\/report.md<\/title>/);
  assert.match(res.text, /<form method="post" action="\/view\/edit">/);
  const csp = String(res.headers["content-security-policy"]);
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /script-src|unsafe/);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
});

test("plan:UI6-view a .txt file is shown as escaped plain text", async (t) => {
  const h = await open(t);
  await h.put("jobs/a/notes/n.txt", "a <b>bold</b> & more\n");
  const res = await h.get(view("jobs/a/notes/n.txt"));
  assert.equal(res.status, 200);
  assert.match(res.text, /<pre>a &lt;b&gt;bold&lt;\/b&gt; &amp; more/);
});

test("plan:UI6-view refuses another extension, traversal, a folder link out, .plexus and .git, a missing file and a large file", async (t) => {
  const h = await open(t);
  await h.put("jobs/a/data.json", "{}");
  await h.put(".plexus/log.md", "x");
  await h.put(".git/notes.md", "x");
  await h.put("jobs/a/runs/1/attachments/a.md", "x");
  await h.put("../outside-view.md", "secret");
  await h.put("jobs/a/big.md", "x".repeat(2 * 1024 * 1024 + 1));
  await h.put("../outside/deep.md", "secret");
  await fs.symlink(
    path.join(h.dataDir, "..", "outside"),
    path.join(h.dataDir, "jobs/a/out"),
    "junction",
  );
  const cases = /** @type {[string, number][]} */ ([
    ["jobs/a/data.json", 415],
    ["jobs/a/README", 415],
    ["../outside-view.md", 403],
    ["jobs/../../outside-view.md", 403],
    ["/etc/hosts.md", 403],
    ["jobs/a/out/deep.md", 403],
    [".plexus/log.md", 403],
    [".git/notes.md", 403],
    ["jobs/a/runs/1/attachments/a.md", 403],
    ["jobs/a/missing.md", 404],
    ["jobs/a/big.md", 413],
    ["", 400],
  ]);
  for (const [p, status] of cases) {
    const res = await h.get(view(p));
    assert.equal(res.status, status, `${p}: ${res.status} ${res.text}`);
    assert.doesNotMatch(res.text, /secret/);
    assert.match(String(res.headers["content-security-policy"]), /default-src/);
  }
});

test("plan:UI6-view refuses a file link out and one to another extension", async (t) => {
  const h = await open(t);
  await h.put("../outside-view.md", "secret");
  await h.put("jobs/a/real.json", "{}");
  const abs = (/** @type {string} */ p) => path.join(h.dataDir, p);
  if (!(await linkFile(t, abs("../outside-view.md"), abs("jobs/a/link.md"))))
    return;
  await linkFile(t, abs("jobs/a/real.json"), abs("jobs/a/json.md"));
  const out = await h.get(view("jobs/a/link.md"));
  assert.equal(out.status, 403);
  assert.doesNotMatch(out.text, /secret/);
  assert.equal((await h.get(view("jobs/a/json.md"))).status, 415);
});

test("plan:UI6-view needs the user's credential", async (t) => {
  const h = await open(t);
  await h.put("jobs/a/n.md", "# N\n");
  assert.equal((await h.get(view("jobs/a/n.md"), {})).status, 401);
  const agent = await h.get(view("jobs/a/n.md"), {
    authorization: "Bearer agent-token",
  });
  assert.equal(agent.status, 403);
  assert.doesNotMatch(agent.text, /<h1>N/);
  const wrongHost = await h.get(view("jobs/a/n.md"), {
    cookie: COOKIE,
    host: "evil.example",
  });
  assert.equal(wrongHost.status, 403);
});

test("plan:UI6-view the Edit form calls file.open with the user's credential and goes back to the page; a cookie POST needs an Origin", async (t) => {
  const h = await open(t);
  const form = {
    "content-type": "application/x-www-form-urlencoded",
    cookie: COOKIE,
  };
  const body = `path=${encodeURIComponent("jobs/a/n.md")}`;
  const noOrigin = await h.send("POST", "/view/edit", form, body);
  assert.equal(noOrigin.status, 403);
  assert.equal(h.invoked.length, 0);
  const res = await h.send(
    "POST",
    "/view/edit",
    { ...form, origin: `http://127.0.0.1:${h.port}` },
    body,
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, view("jobs/a/n.md"));
  assert.equal(h.invoked[0].name, "file.open");
  assert.deepEqual(h.invoked[0].input, { path: "jobs/a/n.md" });
  assert.equal(h.invoked[0].request.cookie, "cookie-user");
});

test("plan:UI6-view a Markdown front matter block is shown apart from the text", async (t) => {
  const h = await open(t);
  await h.put("jobs/a/r.md", "---\nresult: done\n---\n## Result\n\ndone\n");
  const res = await h.get(view("jobs/a/r.md"));
  assert.match(
    res.text,
    /<details><summary>Front matter<\/summary><pre>result: done<\/pre><\/details>/,
  );
  assert.match(res.text, /<h2>Result<\/h2>/);
  assert.doesNotMatch(res.text, /<hr>/);
});
