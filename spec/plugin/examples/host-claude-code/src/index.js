// Skeleton: describe and method stubs. Mapping in host.md 7.
import { serve } from "plexus-plugin-sdk";
const todo = () => ({ ok: false, code: "unsupported", reason: "skeleton" });
serve({
  describe: { id: "host-claude-code", interface: "host", protocol: 1, version: "1.0.0",
              capabilities: { spawn: "cli", wake: "live", completion_push: false, runtime_launch: "argv", runtimes: ["claude-code"] } },
  async init() { return { ok: true }; },
  spawn: todo, send: todo, release: todo, list: todo, whoami: todo
});
