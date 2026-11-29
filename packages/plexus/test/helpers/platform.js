import test from "node:test";

/**
 * Checks whether the current platform matches the specified platform or platforms.
 *
 * @param {NodeJS.Platform | NodeJS.Platform[]} platforms
 * @param {NodeJS.Platform} [currentPlatform]
 * @returns {boolean}
 */
export function isPlatformMatch(platforms, currentPlatform = process.platform) {
  if (Array.isArray(platforms)) {
    return platforms.includes(currentPlatform);
  }
  return platforms === currentPlatform;
}

/**
 * Runs a test only on the specified platform or platforms; skips on all others.
 *
 * @param {NodeJS.Platform | NodeJS.Platform[]} platforms
 * @param {string} name
 * @param {((t?: any) => any) | Record<string, any>} optionsOrFn
 * @param {((t?: any) => any) | NodeJS.Platform} [fnOrPlatform]
 * @param {NodeJS.Platform} [explicitPlatform]
 * @returns {Promise<any> | any}
 */
export function onlyOn(
  platforms,
  name,
  optionsOrFn,
  fnOrPlatform,
  explicitPlatform,
) {
  let options = {};
  /** @type {any} */
  let fn;
  /** @type {NodeJS.Platform} */
  let currentPlatform = explicitPlatform ?? process.platform;

  if (typeof optionsOrFn === "function") {
    fn = optionsOrFn;
    if (typeof fnOrPlatform === "string") {
      currentPlatform = /** @type {NodeJS.Platform} */ (fnOrPlatform);
    }
  } else {
    options = optionsOrFn || {};
    fn = /** @type {(t?: any) => any} */ (fnOrPlatform);
  }

  const matches = isPlatformMatch(platforms, currentPlatform);
  const platDesc = Array.isArray(platforms) ? platforms.join(", ") : platforms;

  if (matches) {
    return test(name, options, fn);
  }

  return test(
    name,
    {
      ...options,
      skip: `Only runs on ${platDesc}`,
    },
    fn,
  );
}

/**
 * Skips a test on the specified platform or platforms; runs on all others.
 *
 * @param {NodeJS.Platform | NodeJS.Platform[]} platforms
 * @param {string} name
 * @param {((t?: any) => any) | Record<string, any>} optionsOrFn
 * @param {((t?: any) => any) | NodeJS.Platform} [fnOrPlatform]
 * @param {NodeJS.Platform} [explicitPlatform]
 * @returns {Promise<any> | any}
 */
export function skipOn(
  platforms,
  name,
  optionsOrFn,
  fnOrPlatform,
  explicitPlatform,
) {
  let options = {};
  /** @type {any} */
  let fn;
  /** @type {NodeJS.Platform} */
  let currentPlatform = explicitPlatform ?? process.platform;

  if (typeof optionsOrFn === "function") {
    fn = optionsOrFn;
    if (typeof fnOrPlatform === "string") {
      currentPlatform = /** @type {NodeJS.Platform} */ (fnOrPlatform);
    }
  } else {
    options = optionsOrFn || {};
    fn = /** @type {(t?: any) => any} */ (fnOrPlatform);
  }

  const matches = isPlatformMatch(platforms, currentPlatform);
  const platDesc = Array.isArray(platforms) ? platforms.join(", ") : platforms;

  if (!matches) {
    return test(name, options, fn);
  }

  return test(
    name,
    {
      ...options,
      skip: `Skipped on ${platDesc}`,
    },
    fn,
  );
}
