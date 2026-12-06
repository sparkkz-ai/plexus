# Commands: inbox

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `inbox.list` | `plexus inbox list` | read: agent, reviewer, user | yes | `status`?: new \| accepted \| dismissed[]<br>`source`?: string<br>`limit`?: Limit<br>`cursor`?: Cursor | page of InboxItem |
| `inbox.show` | `plexus inbox show <id>` | read: agent, reviewer, user | yes | `id`: IdIn | InboxItem |
| `inbox.add` | `plexus inbox add` | local: agent, user | keyed | `source`: string<br>`key`: string<br>`title`: string<br>`kind`?: string<br>`url`?: string<br>`summary`?: string<br>`body`?: string<br>`refs`?: Ref[] | {item, created} |
| `cursor.set` | `plexus cursor set` | local: agent, user | yes | `source`: string<br>`cursor`: string<br>`set`?: string[] | {source, cursor, left} |
| `inbox.accept` | `plexus inbox accept <id>` | local: agent, user | no | `id`: IdIn<br>`job`?: JobId<br>`create`?: {id, title, type, labels} | {item, job} |
| `inbox.dismiss` | `plexus inbox dismiss <id>` | local: agent, user | yes | `id`: IdIn<br>`reason`?: string | InboxItem |
| `inbox.restore` | `plexus inbox restore <id>` | local: agent, user | yes | `id`: IdIn | InboxItem |

## inbox.list

List inbox items, newest update first.

Default status: new. Item text reaches agents inside <external source="…" id="…">…</external> in the CLI and MCP text output.

Example:

```json
{ "input": {}, "output": { "items": [], "next_cursor": null } }
```

## inbox.show

One inbox item with its events.

Errors:

- `not_found`: The item does not exist.

Example:

```json
{ "input": { "id": "7Q3W1Z6Y" }, "output": "(InboxItem)" }
```

## inbox.add

Add or update an item from an agent-run source (restricted poll command).

Keyed on (source, key): a repeat updates the item and appends an event only when a field changed. A dismissed item that changes stays dismissed.

Errors:

- `invalid`: The source is not an agent-run source of an installed package.
- `forbidden`: From the agent credential, the caller is not the poll session of this source.

Example:

```json
{ "input": { "source": "example-team-pack/mentions", "key": "C01:1709.1", "title": "Question about the release" }, "output": { "item": "(InboxItem, status new)", "created": true } }
```

## cursor.set

Store an agent-run source's cursor and, optionally, its current set membership (restricted poll command).

Errors:

- `invalid`: The source is not an agent-run source of an installed package.
- `forbidden`: From the agent credential, the caller is not the poll session of this source.

Example:

```json
{ "input": { "source": "example-team-pack/mentions", "cursor": "1709.9" }, "output": { "source": "example-team-pack/mentions", "cursor": "1709.9", "left": [] } }
```

## inbox.accept

Accept an item: create a job from it or link it to an existing job.

create.title defaults to the item title. The item's refs are added to the job; the first becomes primary when the job has none. An item with a url and no refs gets a ref {system: source, kind, id: key}. The item's url is kept for the first ref as a cached link (ref.get has not fetched it yet), so the job's title can link to it at once.

Errors:

- `not_found`: The item or job does not exist.
- `usage`: Neither or both of job and create are given.
- `conflict`: The item is not new.
- `conflict`: create.id is taken.

Example:

```json
{ "input": { "id": "7Q3W1Z6Y", "create": { "id": "release-question" } }, "output": "(item accepted, job created)" }
```

## inbox.dismiss

Dismiss an item.

Errors:

- `not_found`: The item does not exist.
- `conflict`: The item is accepted.

Example:

```json
{ "input": { "id": "7Q3W1Z6Y" }, "output": "(InboxItem, status dismissed)" }
```

## inbox.restore

Bring a dismissed item back to new.

Errors:

- `not_found`: The item does not exist.
- `conflict`: The item is accepted.

Example:

```json
{ "input": { "id": "7Q3W1Z6Y" }, "output": "(InboxItem, status new)" }
```

