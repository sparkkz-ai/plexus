// Skeleton: describe and method stubs. Mapping in host.md 6.
import { serve } from "plexus-plugin-sdk";
const todo = () => ({ ok: false, code: "unsupported", reason: "skeleton" });
serve({
  describe: { id: "host-orca", interface: "host", protocol: 1, version: "1.0.0",
              capabilities: { spawn: "cli", wake: "live", completion_push: true, runtime_launch: "agent", runtimes: ["claude-code"] },
              timeouts: { spawn: 120000 } },
  async init() { return { ok: true }; },
  spawn: todo, send: todo, release: todo, list: todo, whoami: todo
});
