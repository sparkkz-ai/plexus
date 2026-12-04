// SP-11: can the server talk to the Slack MCP endpoint directly (OAuth PKCE, no model)?
// Usage: node spike.mjs [channelId]. Tokens stay in memory; nothing is written to disk.
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { execFile } from "node:child_process";

const CLIENT_ID = "145809127170.11947028122935";
const MCP = "https://mcp.slack.com/mcp";
const AUTHZ = "https://slack.com/oauth/v2_user/authorize";
const TOKEN = "https://slack.com/api/oauth.v2.user.access";
const SCOPES = ["search:read.public", "search:read.private", "channels:history", "channels:read", "groups:history", "groups:read", "users:read"];
const b64u = (b) => b.toString("base64url");

const verifier = b64u(randomBytes(32));
const challenge = b64u(createHash("sha256").update(verifier).digest());
const state = b64u(randomBytes(16));

const code = await new Promise((resolve, reject) => {
  let redirectUri;
  const srv = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.searchParams.get("state") !== state) { res.end("state mismatch"); return; }
    res.end("Plexus spike: you can close this tab.");
    srv.close();
    u.searchParams.get("code") ? resolve({ code: u.searchParams.get("code"), redirect: redirectUri }) : reject(new Error(u.search));
  });
  srv.listen(0, "127.0.0.1", () => {
    redirectUri = `http://127.0.0.1:${srv.address().port}/`;
    const url = `${AUTHZ}?${new URLSearchParams({ client_id: CLIENT_ID, response_type: "code", redirect_uri: redirectUri, scope: SCOPES.join(" "), code_challenge: challenge, code_challenge_method: "S256", state })}`;
    console.log("Open:", url);
    execFile("open", [url]);
  });
  setTimeout(() => reject(new Error("timeout")), 300000).unref();
});

const tr = await (await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: CLIENT_ID, code: code.code, redirect_uri: code.redirect, code_verifier: verifier }) })).json();
console.log("token ok:", tr.ok, "keys:", Object.keys(tr), "scope:", tr.scope, "has refresh:", !!tr.refresh_token, "expires_in:", tr.expires_in);
const access = tr.access_token ?? tr.authed_user?.access_token;
if (!access) { console.log("token error:", tr.error); process.exit(1); }

let id = 0, session;
async function rpc(method, params, notify = false) {
  const body = { jsonrpc: "2.0", method, params, ...(notify ? {} : { id: ++id }) };
  const r = await fetch(MCP, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${access}`, ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
  session ??= r.headers.get("mcp-session-id");
  const text = await r.text();
  if (notify) return null;
  const data = text.startsWith("event") || text.startsWith("data") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text;
  return JSON.parse(data);
}
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "plexus-spike", version: "0" } });
console.log("initialize:", init.result?.serverInfo, init.error);
await rpc("notifications/initialized", {}, true);
const tools = await rpc("tools/list", {});
console.log("tools:", (tools.result?.tools ?? []).map((t) => t.name).join(", "), tools.error ?? "");
async function call(name, args) {
  const out = await rpc("tools/call", { name, arguments: args });
  return { structured: out.result?.structuredContent, text: out.result?.content?.[0]?.text ?? JSON.stringify(out) };
}
const list = await call("slack_list_user_channels", { limit: 3, format: "full" });
console.log("list_user_channels: structured =", !!list.structured, "\n", list.text.slice(0, 700));
const ch = process.argv[2] ?? list.text.match(/\b[CG][A-Z0-9]{8,}\b/)?.[0];
if (ch) {
  const r = await call("slack_read_channel", { channel_id: ch, limit: 3, response_format: "concise" });
  console.log("read_channel", ch, ": structured =", !!r.structured, "\n", r.text.slice(0, 900));
}
const refresh = await (await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: tr.refresh_token }) })).json();
console.log("refresh ok:", refresh.ok, refresh.error ?? "", "new access token:", !!refresh.access_token, "rotated refresh:", refresh.refresh_token !== tr.refresh_token);

async function web(method, params) {
  const r = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${refresh.access_token ?? access}` } });
  return { status: r.status, body: await r.json() };
}
if (ch) {
  const h = await web("conversations.history", { channel: ch, limit: "2" });
  console.log("web conversations.history:", h.status, "ok:", h.body.ok, h.body.error ?? "", "needed:", h.body.needed ?? "", "ts:", h.body.messages?.map((m) => m.ts));
}
const sr = await web("search.messages", { query: "plexus", count: "1" });
console.log("web search.messages:", sr.status, "ok:", sr.body.ok, sr.body.error ?? "", sr.body.needed ?? "");
const au = await web("auth.test", {});
console.log("web auth.test:", au.body.ok, au.body.error ?? "", "user:", au.body.user_id);
