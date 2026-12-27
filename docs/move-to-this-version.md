# Move an older install to this version

A checklist for an install from before December 2026. An agent can follow it; give it this file. It is written for macOS with the layout in the [operations guide](operations-guide.md): the program in `~/plexus/app`, the data in `~/plexus/data`, the config in `~/Library/Application Support/plexus`. Use your own folders if they differ.

The new version upgrades both folders by itself the first time it starts, so nothing has to be copied. Part 2 is for a clean board: it archives the old data folder and brings over only the work in progress. Do part 1 first either way.

Stop at the first step that fails, and keep the backup until you are happy with the new version.

## 1. Upgrade

1. Finish or stop running agent sessions, and approve or reject what waits in the outbox. Open sessions keep their old instructions.
2. Check that `node --version` is 22.18 or later, both in the terminal and for the Node named in `~/Library/LaunchAgents/plexus.server.plist`.
3. Back up: `plexus backup <a folder outside ~/plexus>`. Also copy the whole `~/plexus/data` folder and the config folder there with the server stopped (`plexus stop`).
4. Update the program: `node ~/plexus/app/scripts/update-local.mjs`. This moves the checkout to `origin/main`, rebuilds the tray and restarts it.
5. Restart the server from the tray or with `plexus restart`. It upgrades the folders before it answers.
6. Run `plexus doctor` and act on what it reports. These come from the upgrade:
   - **Reviewer mode was removed.** Delete the keys it names from `plexus.yaml`. A policy of `review` now means `ask`.
   - **Files in `custom/overlays` are no longer read.** For each one, write the whole file you want as `custom/skills/<name>/SKILL.md` or `custom/roles/<name>.md`: copy the built-in file from `~/plexus/app/packages/plexus/content/`, apply the overlay's change, then delete the overlay.
   - **Packages** installed by npm name keep working, but can only be installed again from a folder or a git address.
7. Agents now push their own branches and open their own pull requests without asking. If a repository should still ask, change it in Settings > Send policy, and protect the default branch of every repository agents work in.
8. Start a new orchestrator session, so that it gets the new instructions.

If the server does not start, see [Roll back](operations-guide.md#roll-back).

## 2. Start with a clean board (optional)

The upgrade in part 1 must have finished: a new data folder only works with an upgraded config folder. Settings, skills, fragments and secrets stay, because they are not in the data folder.

1. List the work in progress: `plexus job list --status active`, then the same with `waiting`, `parked` and `todo`. Agree with the owner which jobs to keep. Keep a project's own job when you keep a job that belongs to it.
2. Note any reminders (`plexus reminder list`) and unfinished outbox items. They are in the database and do not come along.
3. End the remaining sessions, then `plexus stop`.
4. Archive the old folder: `mv ~/plexus/data ~/plexus/data-archive`. Do not change it after this. Its cards, journal and git history stay searchable as plain files.
5. Make the new one: `plexus init --data ~/plexus/data`, then `plexus stop`.
6. For each job to keep, copy its folder: `cp -R ~/plexus/data-archive/jobs/<id> ~/plexus/data/jobs/`. The card, notes, runs and links to pull requests are all in it.
7. In each copied `job.md`, delete the `## Sessions` section if there is one. It is no longer updated.
8. `plexus start`, then check `plexus board` and `plexus doctor`.
9. Add the reminders again. The first poll brings back open review requests and assigned issues; dismiss the ones whose job you copied if they appear twice.
