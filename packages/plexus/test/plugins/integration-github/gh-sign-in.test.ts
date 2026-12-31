// GH-SIGNIN: integration-github accounts whose token comes from the GitHub
// CLI's sign-in, driven through a fake ctx. No real gh, git or network.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { ghHost } from "../../../plugins/integration-github/src/gh-sign-in.ts";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";

const API = "https://api.github.com";
const PAT = "github-fake-token-b001";
const OLD = "github-fake-token-b002";
const NEW = "github-fake-token-b003";
const WT = "/w/work-app";
const H = "3f9c2a1e5b7d6c4f8a3b2c1d0e9f8a7b6c5d4e3f";
const CONFIG = {
  accounts: [
    { me: "octo-work", owners: ["work-lab"], token: "gh" },
    { me: "octo-me", owners: ["*"], token_secret: "github_token" },
  ],
};
const GH = "gh auth token --hostname github.com --user octo-work";

type Reply = { status: number; body?: any; headers?: Record<string, string> };
type Run = {
  exit?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
};

const printed = (token: string): Run => ({ stdout: `${token}\n` });
const NONE: Run = {
  exit: 1,
  stderr: "no oauth token found for github.com account octo-work\n",
};
const user = (login: string): Reply => ({ status: 200, body: { login } });
const DENIED: Reply = { status: 401, body: { message: "Bad credentials" } };

/**
 * `gh` holds what each call of gh gives, the last one repeating. Replies are
 * keyed "METHOD url" or "METHOD url @token"; `push` answers by token.
 */
function setup({
  gh,
  routes = {},
  push = {},
}: {
  gh: Run[];
  routes?: Record<string, Reply>;
  push?: Record<string, Run>;
}) {
  const s = { time: 0, gh: [...gh] };
  const requests: { key: string; token: string }[] = [];
  const runs: { argv: string[]; options: any }[] = [];
  const pushes: string[] = [];
  const warnings: { msg: string; fields: any }[] = [];
  const all: Record<string, Reply> = {
    [`GET ${API}/user @${PAT}`]: user("octo-me"),
    [`GET ${API}/user @${OLD}`]: user("octo-work"),
    [`GET ${API}/user @${NEW}`]: user("octo-work"),
    ...routes,
  };
  const ctx: any = {
    log: {
      warn: (msg: string, fields: any) => warnings.push({ msg, fields }),
    },
    async http(url: string, options: any = {}) {
      const token = options.headers.authorization.replace(/^Bearer /, "");
      const key = `${options.method} ${url}`;
      requests.push({ key, token });
      const reply = all[`${key} @${token}`] ?? all[key];
      if (!reply) throw new Error(`unexpected ${key} with ${token}`);
      return {
        status: reply.status,
        ok: reply.status < 300,
        headers: new Headers(reply.headers),
        json: async () => structuredClone(reply.body),
      };
    },
    async exec(argv: string[], options: any = {}) {
      let r: Run | undefined;
      if (argv[0] === "gh") {
        runs.push({ argv, options });
        r = s.gh.length > 1 ? s.gh.shift() : s.gh[0];
      } else {
        const basic = options.env.GIT_CONFIG_VALUE_0.split(" ").pop();
        const token = Buffer.from(basic, "base64").toString().split(":")[1];
        pushes.push(token);
        r = push[token];
      }
      return { exit: 0, stdout: "", stderr: "", ...r };
    },
  };
  const plugin = createPlugin({ now: () => s.time });
  const init = (config: any = CONFIG) =>
    plugin.init({ config, secrets: { github_token: PAT } }, ctx);
  return { s, ctx, plugin, init, requests, runs, pushes, warnings };
}

const COMMENTS = `POST ${API}/repos/work-lab/app/issues/9/comments`;
const comment = {
  action: "comment",
  target: { repo: "work-lab/app", number: 9 },
  content: "Done.",
};
const CREATED: Reply = { status: 201, body: { id: 1, html_url: "https://x" } };
const pushDraft = {
  action: "push",
  target: { repo: "work-lab/app", branch: "feature/x", worktree: WT, head: H },
  content: "",
};

describe("GH-SIGNIN config schema", () => {
  const check = compileCustomSchema(
    JSON.parse(
      fs.readFileSync(
        new URL(
          "../../../plugins/integration-github/config.schema.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const accepts = (config: any) => check(config).ok;

  test("GH-SIGNIN-01 token: gh works in both forms, and an account has one source", () => {
    assert.equal(accepts(CONFIG), true);
    assert.equal(accepts({ me: "octo-me", token: "gh" }), true);
    assert.equal(accepts({ me: "octo-me", token: "Not a name" }), false);
    assert.equal(accepts({ ...CONFIG, token: "gh" }), false);
    const both = { me: "a", token: "gh", token_secret: "github_token" };
    assert.equal(accepts({ accounts: [both] }), false);
    assert.equal(accepts({ accounts: [{ me: "a" }] }), false);
  });
});

describe("GH-SIGNIN reading the token", () => {
  test("GH-SIGNIN-02 the gh host follows api_url", () => {
    assert.equal(ghHost(API), "github.com");
    assert.equal(
      ghHost("https://github.example.com/api/v3"),
      "github.example.com",
    );
    assert.equal(ghHost("https://api.octo.ghe.com"), "octo.ghe.com");
  });

  test("GH-SIGNIN-03 init asks gh for the account's login, as secret output with a time limit", async () => {
    const f = setup({ gh: [printed(OLD)] });
    assert.deepEqual(await f.init(), { ok: true });
    assert.deepEqual(
      f.runs.map((r) => r.argv.join(" ")),
      [GH],
    );
    assert.deepEqual(f.runs[0].options, {
      secretOutput: "gh:octo-work",
      timeoutMs: 10000,
    });
    assert.deepEqual(
      f.requests.map((r) => r.token),
      [OLD, PAT],
    );
  });

  test("GH-SIGNIN-04 the single form takes its token from gh and needs no secret", async () => {
    const f = setup({ gh: [printed(OLD)] });
    const r = await f.plugin.init(
      { config: { me: "octo-work", token: "gh" }, secrets: {} },
      f.ctx,
    );
    assert.deepEqual(r, { ok: true });
    assert.equal(f.requests[0].token, OLD);
  });

  test("GH-SIGNIN-05 a token is used for 60 s, then gh is asked again", async () => {
    const f = setup({
      gh: [printed(OLD), printed(NEW)],
      routes: { [COMMENTS]: CREATED },
    });
    await f.init();
    f.requests.length = 0;
    f.s.time = 59_999;
    await f.plugin.actions.send(comment, f.ctx);
    f.s.time = 60_000;
    await f.plugin.actions.send(comment, f.ctx);
    assert.deepEqual(
      f.requests.map((r) => r.token),
      [OLD, NEW],
    );
    assert.equal(f.runs.length, 2);
  });

  test("GH-SIGNIN-06 lookups at the same time ask gh once", async () => {
    const issue = { status: 404, body: {} };
    const f = setup({
      gh: [printed(OLD)],
      routes: {
        [`GET ${API}/repos/work-lab/app/issues/1`]: issue,
        [`GET ${API}/repos/work-lab/app/issues/2`]: issue,
      },
    });
    await f.init();
    f.s.time = 60_000;
    const ref = (n: number) => ({
      system: "github",
      kind: "issue",
      id: `work-lab/app#${n}`,
    });
    await f.plugin.refs.get({ refs: [ref(1), ref(2)] }, f.ctx);
    assert.equal(f.runs.length, 2);
  });
});

describe("GH-SIGNIN without a usable sign-in", () => {
  const cases: [string, Run, RegExp][] = [
    [
      "signed out",
      NONE,
      /no sign-in for octo-work on github\.com; run gh auth login/,
    ],
    [
      "missing",
      { exit: 1, stderr: "\nspawn gh ENOENT" },
      /gh command was not found/,
    ],
    ["silent", { exit: 1, timedOut: true }, /did not answer in 10 s/],
    ["old", { exit: 1, stderr: "unknown flag: --user" }, /2\.40 or later/],
  ];
  for (const [name, run, text] of cases) {
    test(`GH-SIGNIN-07 gh ${name}: the plugin starts, warns, and an action says what to do`, async () => {
      const f = setup({ gh: [run] });
      const started: any = await f.init();
      assert.equal(started.ok, true);
      assert.equal(started.problems.length, 1);
      assert.match(started.problems[0], /^octo-work: /);
      assert.match(started.problems[0], text);
      assert.equal(f.warnings.length, 1);
      assert.equal(f.warnings[0].fields.gh, "octo-work");
      assert.match(f.warnings[0].fields.reason, text);
      const r = await f.plugin.actions.send(comment, f.ctx);
      assert.equal(r.code, "unauthorized");
      assert.match(r.reason, text);
      const p = await f.plugin.actions.send(pushDraft, f.ctx);
      assert.equal(p.code, "unauthorized");
      assert.match(p.reason, text);
      assert.deepEqual(f.pushes, []);
      assert.equal(f.runs.length, 1);
    });
  }

  test("GH-SIGNIN-08 the other account still polls, and a sign-in recovers without a restart", async () => {
    const found: Reply = {
      status: 200,
      body: { total_count: 0, incomplete_results: false, items: [] },
      headers: { date: "Sun, 29 Nov 2026 09:15:00 GMT" },
    };
    const search = (who: string) =>
      `GET ${API}/search/issues?q=${encodeURIComponent(
        `is:pr is:open review-requested:${who}`,
      )}&sort=updated&order=desc&per_page=100`;
    const f = setup({
      gh: [NONE, printed(NEW)],
      routes: { [search("octo-work")]: found, [search("octo-me")]: found },
    });
    await f.init();
    const poll = () =>
      f.plugin.poll(
        {
          config: { ...CONFIG, watch: ["review_requested"] },
          cursor: null,
          jobs: [],
        },
        f.ctx,
      );
    const first = await poll();
    assert.equal(first.ok, true);
    assert.deepEqual(first.sets, {});
    assert.equal(first.problems.length, 1);
    assert.match(first.problems[0], /^octo-work: gh has no sign-in/);
    f.s.time = 60_000;
    const second = await poll();
    assert.deepEqual(second.sets, { review_requested: [] });
    assert.equal("problems" in second, false);
  });

  test("GH-SIGNIN-09 a poll fails with what to do when no account can sign in", async () => {
    const f = setup({ gh: [NONE] });
    const config = { me: "octo-work", token: "gh" };
    await f.init(config);
    const r = await f.plugin.poll({ config, cursor: null, jobs: [] }, f.ctx);
    assert.equal(r.code, "unauthorized");
    assert.match(String(r.reason), /run gh auth login --hostname github\.com/);
  });
});

describe("GH-SIGNIN refusals", () => {
  test("GH-SIGNIN-15 a stored token GitHub refuses is named in the poll's problems, an outage is not", async () => {
    const search = (who: string) =>
      `GET ${API}/search/issues?q=${encodeURIComponent(
        `is:pr is:open review-requested:${who}`,
      )}&sort=updated&order=desc&per_page=100`;
    const found: Reply = {
      status: 200,
      body: { total_count: 0, incomplete_results: false, items: [] },
    };
    for (const [reply, problems] of [
      [
        DENIED,
        [
          "octo-me: GitHub refused the token in github_token; it may have expired or been revoked",
        ],
      ],
      [{ status: 502 }, undefined],
    ] as [Reply, string[] | undefined][]) {
      const f = setup({
        gh: [printed(OLD)],
        routes: { [search("octo-work")]: found, [search("octo-me")]: reply },
      });
      await f.init();
      const config = { ...CONFIG, watch: ["review_requested"] };
      const r = await f.plugin.poll({ config, cursor: null, jobs: [] }, f.ctx);
      assert.equal(r.ok, true);
      assert.deepEqual(r.problems, problems);
    }
  });

  test("GH-SIGNIN-10 a 401 is tried once more with gh's newer token", async () => {
    const f = setup({
      gh: [printed(OLD), printed(NEW)],
      routes: {
        [`${COMMENTS} @${OLD}`]: DENIED,
        [`${COMMENTS} @${NEW}`]: CREATED,
      },
    });
    await f.init();
    f.requests.length = 0;
    const r = await f.plugin.actions.send(comment, f.ctx);
    assert.equal(r.ok, true);
    assert.deepEqual(
      f.requests.map((q) => q.token),
      [OLD, NEW],
    );
  });

  test("GH-SIGNIN-11 a 401 to gh's current token is reported, and gh is not asked each time", async () => {
    const f = setup({ gh: [printed(OLD)], routes: { [COMMENTS]: DENIED } });
    await f.init();
    f.requests.length = 0;
    for (let i = 0; i < 3; i++) {
      const r = await f.plugin.actions.send(comment, f.ctx);
      assert.equal(r.code, "unauthorized");
      assert.match(
        r.reason,
        /refused gh's sign-in for octo-work; run gh auth login/,
      );
    }
    assert.equal(f.requests.length, 3);
    assert.equal(f.runs.length, 2);
  });

  test("GH-SIGNIN-12 a 403 for SSO says how to authorise, by the account's source", async () => {
    const sso: Reply = {
      status: 403,
      body: { message: "Resource protected by organization SAML enforcement." },
      headers: { "x-github-sso": "required; url=https://github.com/x?y=z" },
    };
    const other = `POST ${API}/repos/example-org/app/issues/9/comments`;
    const f = setup({
      gh: [printed(OLD)],
      routes: { [COMMENTS]: sso, [other]: sso },
    });
    await f.init();
    const a = await f.plugin.actions.send(comment, f.ctx);
    assert.equal(a.code, "unauthorized");
    assert.match(
      a.reason,
      /^work-lab needs SSO authorisation: .*gh auth refresh/,
    );
    const b = await f.plugin.actions.send(
      { ...comment, target: { repo: "example-org/app", number: 9 } },
      f.ctx,
    );
    assert.match(b.reason, /^example-org needs SSO .*token settings$/);
  });

  test("GH-SIGNIN-13 a refused push is tried once more with gh's newer token", async () => {
    const f = setup({
      gh: [printed(OLD), printed(NEW)],
      push: {
        [OLD]: { exit: 128, stderr: "fatal: Authentication failed" },
        [NEW]: {},
      },
    });
    await f.init();
    const r = await f.plugin.actions.send(pushDraft, f.ctx);
    assert.equal(r.ok, true);
    assert.deepEqual(f.pushes, [OLD, NEW]);
  });

  test("GH-SIGNIN-14 a push git refuses says which gh command puts it right", async () => {
    const cases: [string, RegExp][] = [
      [
        "! [remote rejected] x -> x (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)",
        /gh auth refresh --hostname github\.com --scopes workflow/,
      ],
      [
        "remote: The 'work-lab' organization has enabled or enforced SAML SSO.\nfatal: The requested URL returned error: 403",
        /^work-lab needs SSO authorisation/,
      ],
      [
        "remote: Permission to work-lab/app.git denied\nfatal: The requested URL returned error: 403",
        /octo-work may write to repositories of work-lab/,
      ],
    ];
    for (const [stderr, text] of cases) {
      const f = setup({
        gh: [printed(OLD)],
        push: { [OLD]: { exit: 1, stderr } },
      });
      await f.init();
      const r = await f.plugin.actions.send(pushDraft, f.ctx);
      assert.equal(r.code, "unauthorized");
      assert.match(r.reason, text);
      assert.deepEqual(f.pushes, [OLD]);
    }
  });
});
