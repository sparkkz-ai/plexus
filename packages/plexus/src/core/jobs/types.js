// `jobType.list`: the job types of the layer resolver (api
// `commands/jobs.md`; data `job-type.schema.json`).

/**
 * @typedef {import("./read.js").JobsDeps} JobsDeps
 * @typedef {import("../registry/handlers.js").Handler} Handler
 */

const HEAD = ["Card", "Summary", "Where I am", "Next steps"];
const TAIL = ["Decisions", "Sessions", "Log"];

/**
 * @param {JobsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createTypeCommands(deps) {
  return {
    "jobType.list": () => ({
      types: (deps.listJobTypes?.() ?? [{ name: "task", layer: "core" }]).map(
        (t) => ({
          name: t.name,
          layer: t.layer ?? "core",
          fields_schema: t.fields ?? {},
          sections: [
            ...HEAD,
            ...(t.sections ?? []).map((s) => s.name),
            ...TAIL,
          ],
        }),
      ),
    }),
  };
}
