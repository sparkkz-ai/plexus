// The subset of npm semver range syntax that `requires.plexus` needs (plugin
// README 2.2). Same rules as plexus-plugin-testkit/src/semver.js: the core
// cannot depend on the kit at run time, so this is a copy; change both.

const VERSION =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL =
  /^v?(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*])(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?)?)?$/;

/**
 * @typedef {{major: number, minor: number, patch: number, pre: string[]}} Version
 * @typedef {{op: string, v: Version}} Comparator
 */

/**
 * @param {string} text
 * @returns {Version | null}
 */
export function parseVersion(text) {
  const m = VERSION.exec(text.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split(".") : [],
  };
}

/** @param {string[]} a @param {string[]} b */
function comparePre(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    if (a[i] === b[i]) continue;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) return Number(a[i]) < Number(b[i]) ? -1 : 1;
    if (an) return -1;
    if (bn) return 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** @param {Version} a @param {Version} b */
export function compareVersions(a, b) {
  for (const key of /** @type {const} */ (["major", "minor", "patch"])) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return comparePre(a.pre, b.pre);
}

/**
 * @param {number} major @param {number} minor @param {number} patch
 * @param {string[]} [pre]
 * @returns {Version}
 */
function v(major, minor, patch, pre = []) {
  return { major, minor, patch, pre };
}

/** @param {string | undefined} part */
function isWild(part) {
  return part === undefined || part === "x" || part === "X" || part === "*";
}

/**
 * @param {string} text
 * @returns {{major?: number, minor?: number, patch?: number, pre: string[]} | null}
 */
function parsePartial(text) {
  const m = PARTIAL.exec(text);
  if (!m) return null;
  const major = isWild(m[1]) ? undefined : Number(m[1]);
  const minor = major === undefined || isWild(m[2]) ? undefined : Number(m[2]);
  const patch = minor === undefined || isWild(m[3]) ? undefined : Number(m[3]);
  return {
    major,
    minor,
    patch,
    pre: patch !== undefined && m[4] ? m[4].split(".") : [],
  };
}

/**
 * Expands one space-separated token into comparators.
 * @param {string} op
 * @param {string} rest
 * @returns {Comparator[] | null}
 */
function expand(op, rest) {
  const p = parsePartial(rest);
  if (!p) return null;
  const { major, minor, patch, pre } = p;
  if (op === "~") {
    if (major === undefined) return [];
    if (minor === undefined) {
      return [
        { op: ">=", v: v(major, 0, 0) },
        { op: "<", v: v(major + 1, 0, 0, ["0"]) },
      ];
    }
    return [
      { op: ">=", v: v(major, minor, patch ?? 0, pre) },
      { op: "<", v: v(major, minor + 1, 0, ["0"]) },
    ];
  }
  if (op === "^") {
    if (major === undefined) return [];
    const lower = { op: ">=", v: v(major, minor ?? 0, patch ?? 0, pre) };
    let upper;
    if (major > 0 || minor === undefined) upper = v(major + 1, 0, 0, ["0"]);
    else if (minor > 0 || patch === undefined)
      upper = v(0, minor + 1, 0, ["0"]);
    else upper = v(0, 0, patch + 1, ["0"]);
    return [lower, { op: "<", v: upper }];
  }
  if (major === undefined) {
    return op === "<" || op === ">" ? [{ op: "<", v: v(0, 0, 0, ["0"]) }] : [];
  }
  if (minor === undefined || patch === undefined) {
    const low = v(major, minor ?? 0, 0);
    const high =
      minor === undefined
        ? v(major + 1, 0, 0, ["0"])
        : v(major, minor + 1, 0, ["0"]);
    switch (op) {
      case "":
      case "=":
        return [
          { op: ">=", v: low },
          { op: "<", v: high },
        ];
      case ">=":
        return [{ op: ">=", v: low }];
      case ">":
        return [{ op: ">=", v: high }];
      case "<":
        return [{ op: "<", v: v(low.major, low.minor, 0, ["0"]) }];
      case "<=":
        return [{ op: "<", v: high }];
      default:
        return null;
    }
  }
  return [{ op: op || "=", v: v(major, minor, patch, pre) }];
}

/**
 * Parses an npm range into a list of comparator sets (any set may match).
 * @param {string} range
 * @returns {Comparator[][] | null}
 */
export function parseRange(range) {
  if (typeof range !== "string") return null;
  /** @type {Comparator[][]} */
  const sets = [];
  for (const alt of range.split("||")) {
    const text = alt.trim();
    /** @type {Comparator[]} */
    const set = [];
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
    if (hyphen) {
      const from = expand(">=", hyphen[1]);
      const to = parsePartial(hyphen[2]);
      if (!from || !to) return null;
      set.push(...from);
      if (to.major !== undefined) {
        const upper =
          to.minor === undefined
            ? [{ op: "<", v: v(to.major + 1, 0, 0, ["0"]) }]
            : to.patch === undefined
              ? [{ op: "<", v: v(to.major, to.minor + 1, 0, ["0"]) }]
              : [{ op: "<=", v: v(to.major, to.minor, to.patch, to.pre) }];
        set.push(...upper);
      }
      sets.push(set);
      continue;
    }
    const tokens = text
      .replace(/(>=|<=|>|<|=|~|\^)\s+/g, "$1")
      .split(/\s+/)
      .filter(Boolean);
    for (const token of tokens) {
      const m = /^(>=|<=|>|<|=|~>?|\^)?(.*)$/.exec(token);
      if (!m) return null;
      const op = m[1] === "~>" ? "~" : (m[1] ?? "");
      const parts = expand(op, m[2]);
      if (!parts) return null;
      set.push(...parts);
    }
    sets.push(set);
  }
  return sets;
}

/** @param {Version} version @param {Comparator} c */
function test(version, c) {
  const cmp = compareVersions(version, c.v);
  switch (c.op) {
    case ">=":
      return cmp >= 0;
    case ">":
      return cmp > 0;
    case "<=":
      return cmp <= 0;
    case "<":
      return cmp < 0;
    default:
      return cmp === 0;
  }
}

/**
 * Whether `version` satisfies the npm range. Prerelease versions match only a
 * comparator with a prerelease on the same major.minor.patch, as npm does.
 * Returns null when either the version or the range is invalid.
 * @param {string} version
 * @param {string} range
 * @returns {boolean | null}
 */
export function satisfiesRange(version, range) {
  const parsed = parseVersion(version);
  const sets = parseRange(range);
  if (!parsed || !sets) return null;
  return sets.some((set) => {
    if (!set.every((c) => test(parsed, c))) return false;
    if (parsed.pre.length === 0) return true;
    return set.some(
      (c) =>
        c.v.pre.length > 0 &&
        c.v.pre[0] !== "0" &&
        c.v.major === parsed.major &&
        c.v.minor === parsed.minor &&
        c.v.patch === parsed.patch,
    );
  });
}
