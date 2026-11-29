// runtime-fake (contract-tests.md section 6): runtime name `fake`, agent
// `fake`. launch runs the configured script with the server's own Node.
import fs from "node:fs";
import path from "node:path";
import { invalid, isObject, runFake } from "../lib/fake.js";

const TIERS = Object.freeze(["cheap", "default", "deep"]);

runFake({
  id: "runtime-fake",
  interface: "runtime",
  capabilities: { interactive: true, agent: "fake" },
  methods: {
    model: {
      params: "runtime.schema.json#/$defs/modelParams",
      run(p, state) {
        if (!TIERS.includes(p.tier)) {
          return invalid({ reason: "unknown tier", field: "/tier" });
        }
        const models = isObject(state.config.models) ? state.config.models : {};
        const override = models[p.tier];
        return {
          id: typeof override === "string" ? override : `fake-${p.tier}`,
        };
      },
    },
    launch: {
      params: "runtime.schema.json#/$defs/launchParams",
      run(p, state) {
        const caps = state.config.capabilities;
        if (p.interactive && isObject(caps) && caps.interactive === false) {
          return {
            ok: false,
            code: "unsupported",
            reason: "interactive launch with capability interactive: false",
          };
        }
        const script = state.config.script;
        if (typeof script !== "string" || script.length === 0) {
          return {
            ok: false,
            code: "unavailable",
            reason: "config script is not set",
          };
        }
        return {
          argv: [process.execPath, script, ...(p.permission_argv ?? [])],
          env: {},
          stdin: p.prompt,
        };
      },
    },
    permissions: {
      params: "runtime.schema.json#/$defs/permissionsParams",
      run(p) {
        return {
          launch: {
            files: [
              {
                name: "policy.json",
                content: `${JSON.stringify(p.policy, null, 2)}\n`,
              },
            ],
            argv: ["--policy", "{file:policy.json}"],
          },
          folder: [],
          unmapped: [],
        };
      },
    },
    installSkills: {
      params: "runtime.schema.json#/$defs/installSkillsParams",
      run(p, state) {
        const dir = /** @type {string} */ (state.pluginDir);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, "skills.json"),
          `${JSON.stringify(p.skills, null, 2)}\n`,
        );
        return {
          installed: p.skills.map((/** @type {any} */ s) => s.name),
        };
      },
    },
  },
});
