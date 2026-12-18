# Contract test kit and fake plugins

The contract kit checks one plugin against this unit without the real server or the real external system. CI runs it against every first-party plugin and every fake. A plugin author runs it before publishing.

## 1. Running the kit

- Package `plexus-plugin-testkit`, built on `node:test`, separate from the server and the registry. Command: `npx plexus-plugin-testkit <package dir>`. Option `--plugin <id>` limits the run to one plugin; `--record` records fixtures (section 3).
- The kit validates the manifest (group M), then starts each plugin exactly as the supervisor would (README 3), with:
  - config from `<package>/test/config.yaml` (`{<plugin id>: {...}}`), validated against the config schema;
  - fake secret values from `test/secrets.yaml`;
  - `init.test.replay_dir` = `test/fixtures/<plugin id>/`.
- Plugin-specific inputs and expected outputs come from `test/scenarios.yaml` (section 4). Generic assertions apply to every plugin without scenarios.
- `test/secrets.yaml` is a map `{<secret name>: <fake value>}`. An invalid test config fails P3. The kit uses a temporary folder for `PLEXUS_PLUGIN_DIR`.
- Output is the `node:test` TAP stream. Exit code 0 only when every test passes. A test with no scenario input is reported as skipped, never as passed.

## 2. Assertions on every call

Throughout the run the kit records every message and checks:

| # | Assertion |
|---|---|
| A1 | Every response matches `protocol.schema.json#/$defs/response` and the method's result schema |
| A2 | stdout carries nothing but protocol messages (README 3.8) |
| A3 | No value from `test/secrets.yaml` appears in stderr |
| A4 | In replay mode no request or command is made that is not in the fixtures. An unmatched one fails A4, and the failure names the test during which it was made |
| A5 | The process never writes inside `data_dir` and never reads its `.plexus/` (the kit gives a read-only copy with a `.plexus/agent.token` it watches, and compares the copy after) |

For `entry.node` plugins the kit observes requests, commands and file access in-process. For `entry.command` plugins P2 and A4 are reported skipped, and A5 uses the before/after comparison of the data folder copy only.

## 3. Fixture formats

`test/fixtures/<plugin id>/http.json`: recorded HTTP interactions, matched by method, URL and (when present) JSON body, consumed in order per match key.

```json
{"interactions": [
  {"request": {"method": "GET", "url": "https://api.github.com/search/issues?q=review-requested%3Aocto"},
   "response": {"status": 200, "headers": {"content-type": "application/json"}, "body": {"items": []}},
   "delay_ms": 0}
]}
```

`test/fixtures/<plugin id>/exec.json`: recorded commands, matched by argv.

```json
{"calls": [
  {"argv": ["orca", "orchestration", "worker-list", "--json"], "exit": 0, "stdout": "{\"workers\":[]}", "stderr": ""}
]}
```

In `exec.json` argv and in `http.json` URLs and bodies, the strings `{plugin_dir}`, `{data_dir}`, `{config_dir}`, `{cache_dir}` and `{placement}` stand for the paths of the run. The kit and the SDK replay substitute them before matching, and `--record` writes them back in place of the real paths.

Plugins built on the Node SDK get replay through `ctx.http` and `ctx.exec`. Other plugins must implement the same replay when `init.test.replay_dir` is set. Recording: with `init.test.record_dir`, the SDK writes real interactions in these formats, with secret values replaced by `[secret:<name>]`.

## 4. Scenarios file

```yaml
# test/scenarios.yaml
integration-github:
  refs.parse:
    - text: "See example-org/app#412 and https://github.com/example-org/app/pull/412"
      refs: [{system: github, kind: pr, id: "example-org/app#412"}]
  poll:
    - {fixture: first,  cursor: null}
    - {fixture: second, cursor: "$previous"}
  actions.valid:
    - {action: comment, target: {repo: example-org/app, number: 412}, content: "Rebased."}
  actions.invalid:
    - {action: comment, target: {repo: example-org/app}, content: "x", field: /target/number}
  actions.send:
    - {action: comment, target: {repo: example-org/app, number: 412}, content: "Rebased.", request: 0}
```

`request: <n>` names the fixture interaction whose body must contain the content unchanged.

A plugin that declares `watch: true` adds `refs.watch` entries, each the params of the call (`{watch: {children_of: <ref>} | {query: <text>}, max?}`), for I12:

```yaml
  refs.watch:
    - {watch: {children_of: {system: jira, kind: issue, id: ABC-1}}, max: 50}
    - {watch: {query: "project = ABC AND statusCategory != Done"}}
```

`fixture` in a scenario entry is a label for readers. Interactions are consumed in order per match key, so the second poll replays the next recorded interaction.

Host and runtime entries:

- A `spawn` entry with `takeover_of` may carry `expected_commands: [[argv…], …]`, the host commands H11 expects in order.
- A `release` entry may carry `expected_code`. H7 uses the entries with `children: keep` and `expected_code: refused`.
- A `permissions` entry may carry `policy`, which replaces the v1 policy for that call, and the expected result fields `launch`, `folder` and `unmapped`. R5 compares them exactly.

## 5. Tests

### P: protocol and process (every plugin)

| # | Assertion |
|---|---|
| P1 | `describe` returns `protocol: 1`, `id` and `interface` equal to the manifest's, and schema-valid capabilities for the interface |
| P2 | `describe` before `init` makes no HTTP request or command |
| P3 | `init` with the test config returns `{ok:true}` within its timeout |
| P4 | An unknown method returns `-32601` or `{ok:false, code:"unsupported"}`, and the process keeps running |
| P5 | 20 calls with params of the wrong types return `invalid`, `-32602` or `unsupported`; none crashes the process |
| P6 | Methods of a capability group the plugin declares absent return `unsupported` |
| P7 | `ping` is answered within 5 s while a call whose fixture has `delay_ms: 10000` is outstanding. The kit calls, one at a time, each `scenarios.yaml` entry whose key is a method of the interface, with the entry (less `fixture`, `field`, `request`) as params, and sends `ping` alongside. P7 is skipped when there is no such fixture, or when no call is still outstanding when `ping` is answered |
| P8 | With `max_concurrency` > 1, two concurrent calls get responses matched by id, in any order. The kit sends `ping` and an unknown method in one write |
| P9 | `shutdown` returns `{ok:true}`; the process exits within 5 s of stdin closing |
| P10 | stdin closed without `shutdown`: the process exits within 5 s |
| P11 | No result has `code` `timeout`, `crashed` or `disabled` (server-only codes) |

### H: Host

| # | Assertion |
|---|---|
| H1 | `spawn` with a `folder` placement returns a schema-valid `ref` with `name` equal to the requested name, or the result shape for its declared `spawn` capability |
| H2 | The launched command (from `exec` fixtures or the fake host log) receives `env` exactly, and no variable with a session-identity prefix that was not in `env`. With `runtime_launch: argv` the launched command is the one containing `runtime.argv`; otherwise it is the last command whose environment has every name in `env`, else the spawn's last command |
| H3 | `spawn` with `new_worktree` and an existing branch returns `invalid` |
| H4 | With `runtime_launch: agent`, `folder_files` are written before the agent starts; an existing file whose hash is not in `replace_if` gives `conflict` and nothing is started |
| H5 | `send` to an unknown ref returns `not_found`; with `wake: none`, `unsupported` |
| H6 | `release` of an exited session returns `{ok:true}`; of an unknown ref, `not_found` |
| H7 | `release` with `children: keep` on a session with live children returns `refused`, and no stop command is issued |
| H8 | `release` with `worktree: remove` issues no command containing `--force` or a branch deletion |
| H9 | `list` includes a session `spawn` just returned, with `liveness` in the enum |
| H10 | `whoami` with the scenario's env returns that session's ref; with empty env and pids, `not_found` |
| H11 | `spawn` with `takeover_of` issues the scenario's expected host commands (skipped when the scenario has none) |

### R: Agent runtime

| # | Assertion |
|---|---|
| R1 | `model` returns a non-empty id for each tier; a configured override is returned; an unknown tier gives `invalid` |
| R2 | `launch` output contains `permission_argv` unchanged and in order; `env` has no `PLEXUS_TOKEN` |
| R3 | `launch` with a 20 000-character prompt delivers it exactly, in argv or `stdin` |
| R4 | `permissions` returns a schema-valid result for every role; the same input gives byte-identical output |
| R5 | Every rule in the v1 policy (runtime.md 4.1) appears either in the output (per the scenario's expected mapping) or in `unmapped` with a note; no `allow` rule reaches roles `poll` or `reviewer`; for a path that both an allow and a deny rule cover, the output denies it |
| R6 | `permissions` and `launch` make no command or write |
| R7 | `installSkills` twice with the same list gives the same result and the same harness state; with a subset, the removed skills are gone. The fakes' recording files (`calls.jsonl`, `config.json`, `env.json`) are not harness state |
| R8 | `installSkills` with an empty list leaves no Plexus skill registered |

### I: Integration

| # | Assertion |
|---|---|
| I1 | `refs.parse` returns exactly the scenario's refs, in order, without duplicates, at most 100 |
| I2 | `refs.get` returns one item per input ref in input order; a scenario ref with a 404 fixture gives an item with `ok:false, code:"not_found"` and the call still succeeds |
| I3 | `poll` with a null cursor returns no item with an `event`, and returns a cursor |
| I4 | `poll` with the returned cursor uses the next fixture; item keys for the same object are equal across the two polls |
| I5 | A 429 fixture gives `rate_limited` with `retry_after_s` |
| I6 | `actions.list` returns schemas that compile as JSON Schema 2020-12 |
| I7 | Each `actions.valid` draft validates; each `actions.invalid` draft gives `invalid` with the scenario's `field` |
| I8 | `actions.validate` and `actions.preview` make no request other than GET or HEAD |
| I9 | Validating a draft whose target is the previous normalised target returns the same target |
| I10 | `actions.send` puts the content unchanged in the scenario's request |
| I11 | A 401 fixture at `init` gives `unauthorized`; a connection failure at `init` still gives `{ok:true}` |
| I12 | `refs.watch` returns, for each `refs.watch` scenario, `{ok:true, items, complete}` with every item an `ok:true` refInfo, at most `max` items (200 when absent) and `complete` a boolean. Skipped when the plugin does not declare `watch: true`; a plugin that declares `watch: false` gets `refs.watch` called by P6 and must return `unsupported` |

### M: Manifest

M1 to M12 are the rules in README 2.5. Each has one passing and one failing fixture manifest in the kit.

### S: Supervisor (core acceptance tests, run with the fakes)

| # | Assertion |
|---|---|
| S1 | A fake that exits mid-call fails the call with `crashed` and is restarted after 1 s (injected clock) |
| S2 | Restart delays double to a 60 s ceiling; the third crash in 10 minutes moves it to `disabled`; `plugin.restart` clears the count |
| S3 | A call past its timeout returns `timeout`; the fake receives `ping`; the fake's late response for that id is discarded and is not a crash |
| S4 | A fake reporting `protocol: 2` is `disabled`; the server still starts and doctor reports it |
| S5 | The fake's recorded environment holds only the allow-listed names |
| S6 | `init.secrets` holds only the declared, resolved secrets; a secret change restarts the fake |
| S7 | A secret value printed to stderr appears as `[secret:<name>]` in the log file |
| S8 | A non-JSON line on stdout counts as a crash |

### L: Layer resolver (core acceptance tests)

| # | Assertion |
|---|---|
| L-1 | The worked example in layers.md 2.4 gives exactly the stated output |
| L-2 | Each of L1 to L6 in layers.md 3 refuses its fixture |
| L-3 | A changed base marks the overlay drifted and still applies it; a renamed heading is reported as no longer existing |
| L-4 | A plugin's config subtree set in every settings layer (data spec, `config.md` section 1) gives the documented value and layer, and is validated by the plugin's schema |
| L-5 | `config.propose` with an overlay that touches a protected heading fails with `invalid`; one containing `custom/ui/tokens.css` has tier `protected` and stays `proposed` with `proposals.custom: auto` |

## 6. Fake plugins

Each fake is a package in the kit, passes the kit, and records every call as a JSON line `{ts, method, params}` (secrets redacted) in `<plugin_dir>/calls.jsonl`. Each fake writes its effective config at `init` to `<plugin_dir>/config.json` and reads it at start, so keys that affect `describe` apply from the next start. Each fake writes the names (not values) of its environment to `<plugin_dir>/env.json` at start. Their behaviour is controlled by config:

| Key | Effect |
|---|---|
| `fail: {<method>: <code>}` | That method returns `{ok:false, code}` |
| `delay_ms: {<method>: <n>}` | Delay before responding |
| `crash_on: <method>` | Exit with code 1 when the method arrives |
| `hang_on: <method>` | Never respond to the method, and stop answering `ping` |
| `garbage_on: <method>` | Write a non-JSON line to stdout |
| `protocol: <n>` | Report this protocol version |
| `capabilities: {...}` | Override declared capabilities |

| Fake | Behaviour |
|---|---|
| `host-fake` | Host name `fake`. Capabilities `spawn: cli, wake: live, completion_push: false, runtime_launch: argv, runtimes: [fake]`. `spawn` records the session in memory and, when config `run: true`, runs `runtime.argv` with `env` (end-to-end tests use a scripted worker). `send` appends the text to `<plugin_dir>/sessions/<id>.inbox`. `list` reports `running` until the process exits, then `exited`. Config `children: {<session id>: [ids]}` makes `release` with `keep` return `refused` |
| `runtime-fake` | Runtime name `fake`, agent `fake`. `model` returns `fake-<tier>`. `launch` returns `[process.execPath, <config script>]` plus `permission_argv`, and passes the prompt on stdin; config `script` names the launch script (absent: `launch` returns `unavailable`). `permissions` returns one launch file `policy.json` holding the policy and `--policy {file:policy.json}`. `installSkills` writes the list to `<plugin_dir>/skills.json` |
| `integration-fake` | Integration name `fake`. Declares one secret, `token`. Refs `FAKE-<n>`, kind `item`. `poll` returns the next entry of config `pages` and cursor `"<page index>"`. `pages` entries are `{items, sets?, more?}` (a bare array is `items`); the cursor is the index of the last page returned (`"-1"` before the first); past the end, `items` is empty and the cursor unchanged. Actions `note.post {channel}` and `item.create {project}`; `validate` fails when `channel` is `forbidden`; `send` appends to `<plugin_dir>/sent.jsonl` and returns `https://fake.invalid/<id>` |
