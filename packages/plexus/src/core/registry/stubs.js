// Every registry command that has no handler yet. A command leaves this list
// in the item that builds it; the stub test checks that every command of the
// registry other than a `client` command has a handler or is listed here.

/** The commands answered by `notImplemented`. */
export const NOT_IMPLEMENTED = Object.freeze([
  "file.open",
  "session.done",
  "session.release",
  "session.list",
  "session.takeover",
  "role.show",
  "state.set",
  "mail.send",
  "mail.read",
  "mail.ack",
  "outbox.approveFromChat",
  "outbox.retry",
  "config.show",
  "config.set",
  "host.status",
  "host.use",
  "custom.list",
  "custom.propose",
  "config.propose",
  "config.applyProposal",
  "config.rejectProposal",
  "config.listProposals",
  "backup.create",
  "storage.report",
  "storage.compactHistory",
  "doctor.run",
  "auth.pairingLink",
  "event.list",
  "server.stop",
  "server.restart",
]);
