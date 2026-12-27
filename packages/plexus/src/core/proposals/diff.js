// A unified diff of two texts, by lines, for showing a proposed config file
// against the config file it replaces.

const CONTEXT = 3;
// Above this many cells the middle of the texts is shown as removed and added
// whole rather than aligned.
const MAX_CELLS = 4_000_000;

/** @param {string} text */
function lines(text) {
  if (text === "") return [];
  const out = text.replace(/\r\n?/g, "\n").split("\n");
  if (out.at(-1) === "") out.pop();
  return out;
}

/**
 * @typedef {{ t: " " | "-" | "+", line: string }} Op
 */

/**
 * @param {string[]} a
 * @param {string[]} b
 * @returns {Op[]}
 */
function diffLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  /** @type {Op[]} */
  const ops = a.slice(0, start).map((line) => ({ t: " ", line }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > MAX_CELLS) {
    for (const line of midA) ops.push({ t: "-", line });
    for (const line of midB) ops.push({ t: "+", line });
  } else {
    // at(i, j): longest common subsequence of midA[i:] and midB[j:].
    const lcs = new Uint32Array((n + 1) * (m + 1));
    const at = (/** @type {number} */ i, /** @type {number} */ j) =>
      lcs[i * (m + 1) + j];
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * (m + 1) + j] =
          midA[i] === midB[j]
            ? at(i + 1, j + 1) + 1
            : Math.max(at(i + 1, j), at(i, j + 1));
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ t: " ", line: midA[i] });
        i++;
        j++;
      } else if (i < n && (j === m || at(i + 1, j) >= at(i, j + 1))) {
        ops.push({ t: "-", line: midA[i++] });
      } else {
        ops.push({ t: "+", line: midB[j++] });
      }
    }
  }
  for (const line of a.slice(endA)) ops.push({ t: " ", line });
  return ops;
}

/**
 * The unified diff from `before` to `after`, with three lines of context.
 * @param {string} file Path shown in the headers.
 * @param {string | null} before Null when the file does not exist.
 * @param {string | null} after Null when the file is deleted.
 * @returns {string}
 */
export function unifiedDiff(file, before, after) {
  const ops = diffLines(lines(before ?? ""), lines(after ?? ""));
  const out = [before === null ? "--- /dev/null" : `--- a/${file}`];
  out.push(after === null ? "+++ /dev/null" : `+++ b/${file}`);
  const changed = ops.flatMap((op, k) => (op.t === " " ? [] : [k]));
  let c = 0;
  while (c < changed.length) {
    let last = c;
    while (
      last + 1 < changed.length &&
      changed[last + 1] - changed[last] <= 2 * CONTEXT
    ) {
      last++;
    }
    const from = Math.max(0, changed[c] - CONTEXT);
    const to = Math.min(ops.length, changed[last] + CONTEXT + 1);
    let oldStart = 1;
    let newStart = 1;
    for (const op of ops.slice(0, from)) {
      if (op.t !== "+") oldStart++;
      if (op.t !== "-") newStart++;
    }
    const hunk = ops.slice(from, to);
    const oldCount = hunk.filter((op) => op.t !== "+").length;
    const newCount = hunk.filter((op) => op.t !== "-").length;
    // An empty side names the line before it, as diff -u does.
    const oldAt = oldCount === 0 ? oldStart - 1 : oldStart;
    const newAt = newCount === 0 ? newStart - 1 : newStart;
    out.push(`@@ -${oldAt},${oldCount} +${newAt},${newCount} @@`);
    for (const op of hunk) out.push(`${op.t}${op.line}`);
    c = last + 1;
  }
  return `${out.join("\n")}\n`;
}
