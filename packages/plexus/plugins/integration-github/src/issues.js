// integration-github issues: the actions that create, edit, close and reopen
// one, and the query that a project's `watch` runs.

import { fail, invalid } from "plexus-plugin-sdk";

const WEB = "https://github.com";
const TITLE = {
  type: "string",
  minLength: 1,
  maxLength: 256,
  pattern: "^[^\\r\\n]*\\S[^\\r\\n]*$",
};
const NAMES = {
  type: "array",
  maxItems: 100,
  uniqueItems: true,
  items: { type: "string", minLength: 1, maxLength: 100 },
};
const FIELDS = {
  title: TITLE,
  body: { type: "string", maxLength: 65536 },
  labels: NAMES,
  assignees: { ...NAMES, maxItems: 10 },
};
const EMPTY = { type: "string", maxLength: 0 };
const REASONS = ["completed", "not_planned"];

/** What an issue's `labels` or `assignees` are called. @param {unknown} list */
const names = (list) =>
  (Array.isArray(list) ? list : []).map((x) =>
    String(typeof x === "string" ? x : (x?.name ?? x?.login ?? "")),
  );

/** @param {string[]} list */
const listed = (list) => (list.length > 0 ? list.join(", ") : "none");

/**
 * The search for a project's `watch` query: only issues, as pull requests are
 * followed by their jobs.
 * @param {string} query
 */
export const issueQuery = (query) =>
  /(^|\s)is:issue(\s|$)/i.test(query) ? query : `is:issue ${query}`;

/**
 * What a ref shows of an issue beyond its title and state.
 * @param {any} body @returns {{assignee?: string, blocked?: true}}
 */
export function issueExtra(body) {
  const assignee = names(body?.assignees).filter(Boolean).join(", ");
  const blocked = names(body?.labels).some((l) => /\bblocked\b/i.test(l));
  return {
    ...(assignee ? { assignee: assignee.slice(0, 120) } : {}),
    ...(blocked ? { blocked: true } : {}),
  };
}

/** @param {any} REPO @param {any} NUMBER The schemas shared with the others. */
export function issueActionList(REPO, NUMBER) {
  /** @param {string[]} required @param {Record<string, any>} properties */
  const object = (required, properties) => ({
    type: "object",
    required,
    additionalProperties: false,
    properties,
  });
  const one = { repo: REPO, number: NUMBER };
  return [
    {
      name: "issue.create",
      summary:
        "Open an issue; the content holds its title, body, labels and assignees",
      target_schema: object(["repo"], { repo: REPO }),
      content_schema: object(["title"], FIELDS),
    },
    {
      name: "issue.edit",
      summary:
        "Set fields of an issue; labels and assignees replace the ones it has",
      target_schema: object(["repo", "number"], one),
      content_schema: { ...object([], FIELDS), minProperties: 1 },
    },
    {
      name: "issue.close",
      summary: "Close an issue as completed or not_planned",
      target_schema: object(["repo", "number"], {
        ...one,
        reason: { type: "string", enum: REASONS },
      }),
      content_schema: EMPTY,
    },
    {
      name: "issue.reopen",
      summary: "Reopen a closed issue",
      target_schema: object(["repo", "number"], one),
      content_schema: EMPTY,
    },
  ];
}

/**
 * The issue actions' validate, preview and send.
 * @param {{
 *   get: (ctx: any, path: string, missing?: () => any) => Promise<any>,
 *   write: (ctx: any, verb: string, path: string, body?: unknown) => Promise<any>,
 *   notFound: (repo: string, number: number) => string,
 * }} deps
 */
export function createIssueActions({ get, write, notFound }) {
  /** @typedef {Record<string, any>} T */
  const pathOf = (/** @type {T} */ t) => `/repos/${t.repo}/issues/${t.number}`;
  const urlOf = (/** @type {T} */ t) => `${WEB}/${t.repo}/issues/${t.number}`;
  const labelOf = (/** @type {T} */ t) => `${t.repo}#${t.number}`;

  /** The issue, or the failure. @param {any} ctx @param {T} t */
  async function issueOf(ctx, t) {
    const gone = () => invalid(notFound(t.repo, t.number), "/target/number");
    const r = await get(ctx, pathOf(t), gone);
    if ("failed" in r) return r;
    if (r.body?.pull_request) {
      return {
        failed: invalid(`${labelOf(t)} is a pull request`, "/target/number"),
      };
    }
    return r;
  }

  /**
   * Null when the repository has every label, else the refusal. GitHub would
   * quietly make a label it does not have.
   * @param {any} ctx @param {T} t @param {string[] | undefined} labels
   */
  async function labelsExist(ctx, t, labels) {
    for (const [i, name] of (labels ?? []).entries()) {
      const r = await get(
        ctx,
        `/repos/${t.repo}/labels/${encodeURIComponent(name)}`,
        () => invalid(`${t.repo} has no label ${name}`, `/content/labels/${i}`),
      );
      if ("failed" in r) return r.failed;
    }
    return null;
  }

  /** @param {any} ctx @param {T} t @param {"open" | "closed"} from */
  async function stateFrom(ctx, t, from) {
    const r = await issueOf(ctx, t);
    if ("failed" in r) return r.failed;
    if (r.body?.state !== from) {
      return fail("conflict", `${labelOf(t)} is not ${from}`);
    }
    return null;
  }

  /** @param {any} ctx @param {T} t @param {unknown} body */
  async function patch(ctx, t, body) {
    const r = await write(ctx, "PATCH", pathOf(t), body);
    return "failed" in r
      ? r.failed
      : { ok: true, url: urlOf(t), external_id: externalId(t.repo, t.number) };
  }

  /** @param {string} repo @param {number} number */
  const externalId = (repo, number) => `${repo.toLowerCase()}#${number}`;

  /** @param {any} ctx @param {T} t @param {string} verb @param {string[]} [lines] */
  async function statePreview(ctx, t, verb, lines = []) {
    const r = await issueOf(ctx, t);
    if ("failed" in r) return r;
    const title = String(r.body?.title ?? "");
    return {
      title: `${verb} ${labelOf(t)}: ${title}`.slice(0, 200),
      target_label: labelOf(t),
      url: urlOf(t),
      lines: [title.slice(0, 400), ...lines],
    };
  }

  return {
    validators: {
      async "issue.create"(
        /** @type {any} */ ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) {
        const gone = () =>
          invalid(
            `${t.repo} was not found, or the token cannot see it`,
            "/target/repo",
          );
        const r = await get(ctx, `/repos/${t.repo}`, gone);
        if ("failed" in r) return r.failed;
        if (r.body?.has_issues === false) {
          return invalid(`${t.repo} has issues turned off`, "/target/repo");
        }
        return (
          (await labelsExist(ctx, t, content.labels)) ?? { ok: true, target: t }
        );
      },
      async "issue.edit"(
        /** @type {any} */ ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) {
        const r = await issueOf(ctx, t);
        if ("failed" in r) return r.failed;
        return (
          (await labelsExist(ctx, t, content.labels)) ?? { ok: true, target: t }
        );
      },
      async "issue.close"(/** @type {any} */ ctx, /** @type {T} */ t) {
        return (
          (await stateFrom(ctx, t, "open")) ?? {
            ok: true,
            target: { ...t, reason: t.reason ?? "completed" },
          }
        );
      },
      async "issue.reopen"(/** @type {any} */ ctx, /** @type {T} */ t) {
        return (await stateFrom(ctx, t, "closed")) ?? { ok: true, target: t };
      },
    },

    previews: {
      async "issue.create"(
        /** @type {any} */ _ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) {
        return {
          title: `Open issue: ${content.title}`.slice(0, 200),
          target_label: t.repo,
          url: `${WEB}/${t.repo}/issues`,
          text: content.body ?? "",
          lines: [
            `Labels: ${listed(content.labels ?? [])}`,
            `Assignees: ${listed(content.assignees ?? [])}`,
          ],
        };
      },
      async "issue.edit"(
        /** @type {any} */ ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) {
        const r = await issueOf(ctx, t);
        if ("failed" in r) return r;
        const now = r.body;
        /** @type {string[]} */
        const lines = [];
        if (content.title !== undefined) {
          lines.push(`Title: ${now?.title ?? ""} → ${content.title}`);
        }
        for (const [key, word] of [
          ["labels", "Labels"],
          ["assignees", "Assignees"],
        ]) {
          if (content[key] === undefined) continue;
          lines.push(
            `${word}: ${listed(names(now?.[key]))} → ${listed(content[key])}`,
          );
        }
        if (content.body !== undefined) lines.push("Body: replaced");
        return {
          title: `Edit ${labelOf(t)}: ${String(now?.title ?? "")}`.slice(
            0,
            200,
          ),
          target_label: labelOf(t),
          url: urlOf(t),
          ...(content.body === undefined ? {} : { text: content.body }),
          lines: lines.map((l) => l.slice(0, 400)),
        };
      },
      "issue.close": (/** @type {any} */ ctx, /** @type {T} */ t) =>
        statePreview(ctx, t, "Close", [
          t.reason === "not_planned" ? "As not planned" : "As completed",
        ]),
      "issue.reopen": (/** @type {any} */ ctx, /** @type {T} */ t) =>
        statePreview(ctx, t, "Reopen"),
    },

    senders: {
      async "issue.create"(
        /** @type {any} */ ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) {
        const r = await write(ctx, "POST", `/repos/${t.repo}/issues`, content);
        if ("failed" in r) return r.failed;
        return {
          ok: true,
          url: String(r.body?.html_url ?? ""),
          external_id: externalId(t.repo, Number(r.body?.number)),
        };
      },
      "issue.edit": (
        /** @type {any} */ ctx,
        /** @type {T} */ t,
        /** @type {any} */ content,
      ) => patch(ctx, t, content),
      "issue.close": (/** @type {any} */ ctx, /** @type {T} */ t) =>
        patch(ctx, t, {
          state: "closed",
          state_reason: t.reason ?? "completed",
        }),
      "issue.reopen": (/** @type {any} */ ctx, /** @type {T} */ t) =>
        patch(ctx, t, { state: "open" }),
    },
  };
}
