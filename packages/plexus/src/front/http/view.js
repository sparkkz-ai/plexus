// The `/view` page: one `.md` or `.txt` file of the data folder rendered as a
// standalone HTML page, for a new browser tab. The file is external content:
// HTML in a Markdown source is escaped, the page has no script, and the
// response carries a Content-Security-Policy that allows no script, image,
// frame or form target other than this server.

import MarkdownIt from "markdown-it";

/** Largest file the page renders. */
export const MAX_VIEW_BYTES = 2 * 1024 * 1024;

/** The extensions `/view` renders. */
export const VIEW_EXTENSIONS = new Set([".md", ".txt"]);

export const VIEW_CSP = [
  "default-src 'none'",
  "style-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
const defaultLink = md.renderer.rules.link_open;
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i].attrSet("rel", "noopener noreferrer");
  tokens[i].attrSet("target", "_blank");
  return defaultLink
    ? defaultLink(tokens, i, options, env, self)
    : self.renderToken(tokens, i, options);
};

/** @param {string} text */
const escapeHtml = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * A leading `---` block of a Markdown file, apart from the text after it.
 * @param {string} text
 * @returns {{ front: string | null, body: string }}
 */
function splitFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m
    ? { front: m[1], body: text.slice(m[0].length) }
    : { front: null, body: text };
}

/**
 * The page for a file.
 * @param {{ path: string, text: string, markdown: boolean }} file `path` is
 *   relative to the data folder, with `/`.
 * @returns {string}
 */
export function viewPage(file) {
  const split = file.markdown ? splitFrontMatter(file.text) : null;
  const body = split
    ? `<main class="md">${
        split.front === null
          ? ""
          : `<details><summary>Front matter</summary><pre>${escapeHtml(split.front)}</pre></details>\n`
      }${md.render(split.body)}</main>`
    : `<main><pre>${escapeHtml(file.text)}</pre></main>`;
  const path = escapeHtml(file.path);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${path}</title>
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/custom/ui/tokens.css">
<link rel="stylesheet" href="/assets/view.css">
<header>
<span class="path">${path}</span>
<form method="post" action="/view/edit"><input type="hidden" name="path" value="${path}"><button type="submit">Edit</button></form>
<a href="" class="reload">Reload</a>
</header>
${body}
<footer>Opens in your editor with Edit. A change shows here after you reload.</footer>
</html>
`;
}

/**
 * A short page for a refusal.
 * @param {string} message
 */
export function viewMessage(message) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plexus</title>
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/custom/ui/tokens.css">
<link rel="stylesheet" href="/assets/view.css">
<main><p>${escapeHtml(message)}</p></main>
</html>
`;
}
