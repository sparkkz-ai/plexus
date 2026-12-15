---
section: added
---

Dashboard: the Sessions view shows `<run> · interactive` or `<run> · yolo` in the Run column, the card's Sessions line names the mode and the session, and a board tile carries an Interactive or Yolo tag while such a session is live (Yolo in the warning colour). The card `⋯` menu has Start interactive run… (brief required) and Start yolo session… (brief optional, with a warning that it bypasses the outbox); each calls `run.create --mode` and then `session.start --role worker`.
