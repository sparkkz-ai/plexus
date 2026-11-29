// Skeleton: model and launch shown; permissions and installSkills stubbed. Mapping in runtime.md 6.
import { serve } from "plexus-plugin-sdk";
let cfg;
const todo = () => ({ ok: false, code: "unsupported", reason: "skeleton" });
serve({
  describe: { id: "runtime-claude-code", interface: "runtime", protocol: 1, version: "1.0.0",
              capabilities: { interactive: true, agent: "claude" } },
  async init({ config }) { cfg = config; return { ok: true }; },
  async model({ tier }) {
    const id = cfg.models?.[tier];
    return id ? { id } : { ok: false, code: "invalid", reason: `unknown tier ${tier}`, field: "/tier" };
  },
  async launch({ prompt, model, name, interactive, permission_argv = [], output = "text" }) {
    const long = prompt.length > 8000;
    const argv = interactive
      ? [cfg.claude_bin, "--bg", "--name", name, "--model", model, ...permission_argv, ...(long ? [] : ["--", prompt])]
      : [cfg.claude_bin, ...(long ? ["-p"] : ["-p", prompt]), "--model", model, "--output-format", output, "--permission-prompts", "none", ...permission_argv];
    return { argv, env: {}, ...(long ? { stdin: prompt } : {}) };
  },
  permissions: todo,
  installSkills: todo
});
