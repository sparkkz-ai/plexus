// Every registry command that has no handler yet. A command leaves this list
// in the item that builds it; the stub test checks that every command of the
// registry other than a `client` command has a handler or is listed here.

/** The commands answered by `notImplemented`. */
export const NOT_IMPLEMENTED = Object.freeze([
  "outbox.approveFromChat",
  "config.applyProposal",
  "config.rejectProposal",
  "backup.create",
  "storage.compactHistory",
  "config.listProposals",
]);
