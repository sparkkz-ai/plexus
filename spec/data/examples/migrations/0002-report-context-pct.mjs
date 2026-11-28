// Worked example of a migration step (hypothetical format_version 2).
// Change 1 (documents): report front matter context.used "40%" becomes context.used_pct 40;
//   values that are not a percentage are kept in context.used_note.
// Change 2 (state.db): messages gains priority INTEGER NOT NULL DEFAULT 0.
// The step is idempotent: a second run finds nothing to change and returns no changes.

export default {
  id: '0002-report-context-pct',
  from: 1,
  to: 2,
  describe: 'Report context use as a number; add message priority',

  // ctx.docs and ctx.db are the migration API (operations.md, section 1.3).
  async apply({ dryRun, docs, db }) {
    const changes = [];

    for (const path of await docs.list('{jobs,archive/*}/**/runs/*/report.md')) {
      const doc = await docs.read(path);
      const ctx = doc.frontMatter.context;
      if (!ctx || !('used' in ctx)) continue;            // already migrated
      const m = /^(\d{1,3})%$/.exec(ctx.used);
      const next = m
        ? { used_pct: Number(m[1]), fresh_recommended: ctx.fresh_recommended }
        : { used_note: ctx.used, fresh_recommended: ctx.fresh_recommended };
      changes.push({ target: `file:${path}`, op: 'update', detail: `context.used ${JSON.stringify(ctx.used)} → ${JSON.stringify(next)}` });
      if (!dryRun) await docs.write(path, { ...doc, frontMatter: { ...doc.frontMatter, context: next } });
    }

    const cols = db.prepare("SELECT name FROM pragma_table_info('messages')").all().map(r => r.name);
    if (!cols.includes('priority')) {
      changes.push({ target: 'table:messages', op: 'ddl', detail: 'ADD COLUMN priority INTEGER NOT NULL DEFAULT 0' });
      if (!dryRun) db.exec('ALTER TABLE messages ADD COLUMN priority INTEGER NOT NULL DEFAULT 0');
    }

    return { changes };
  },
};
