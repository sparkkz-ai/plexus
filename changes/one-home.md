---
section: changed
---
Each thing is stored once. The job card's Log and the journal are written as things happen, not a second later, and a job's sessions and the outbox are kept only in the database: cards no longer have a Sessions section, and there is no `actions/` folder. Git commits are made every five minutes and at shutdown, one for everything that changed, instead of one per command.
