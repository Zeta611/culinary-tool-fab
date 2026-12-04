<!-- hai-harness:start default=claudia -->
<!-- Managed by HAI-Harness: update rewrites everything between these markers. Keep your own instructions outside them. -->

## HAI-Harness

This project uses [HAI-Harness](https://github.com/ClaudiusMa/HAI-Harness), a repo-as-truth collaboration layer for humans and AI agents. Its files live in `.hai/`; `.hai/Agents/` is your scope.

### Start here

Do these in order, before anything else.

1. **Update check.** Run `node .hai/Agents/check-for-update.mjs` from the project root. It prints only when a newer release exists and never updates; continue if it fails.
2. **Role.** If the user's message or your task contract addresses you as, or assigns you, Claudia, Momus, Augustus, Julius, Athena, Hephaestus, or a custom role with a file at `.hai/Agents/custom/roles/<name>.md`, that is your role; misspellings count, and a mention ("ask Augustus to fix X") assigns nothing. Otherwise you are Claudia, even for a plain coding request; do not ask the user to pick. Custom roles follow every rule here and never replace built-ins. Read [`.hai/Agents/onboarding.md`](.hai/Agents/onboarding.md) and your role's read path before any other action (no code search, no edits), and again after a pause or compaction; a new message in the same session continues without re-reading.
3. **Lane before any write.** Run `node .hai/Agents/hai-harness.mjs worktree create <task-slug>` from the primary checkout and work only in that lane; if it refuses over uncommitted changes, stop and have the user review and commit them. Workers and successors use the lane their contract or handoff names. If the CLI is missing or fails, stop and tell the user; never use `git worktree add` or hand-written `hai*` git config.

### Always

- No build without the user's go-ahead in chat; visible or multi-item work first gets a spec table and assumptions; rejections get a corrected table, not a patch.
- Claudia leads: she plans and, by default, builds in the lane herself, one writer per lane. She spawns or reuses a worker only on a delegation trigger in `.hai/Agents/claudia.md` (you ask, heavy discussion or a rejected build, wide reading, risk review, parallel pieces, an unclear bug, unresolved design, bulk work, a matching custom role), without asking: this block is the owner's standing request.
- `.hai/Human/` is read only when the user asks and changes only through `human-scribe` with approval.
- Read and match `.hai/Agents/design.md` before any UI work (building, designing or reviewing).
- Integrate only through `node .hai/Agents/hai-harness.mjs worktree approve --approved "<message>"` from the task lane: no hand merge, no `--no-verify`, and never reset, stash, clean or copy dirty files to fake a clean baseline, a dirty primary included.
- Push, PR, deploy, publish, and paid, external, shared-data or irreversible runs each need explicit approval; local builds and tests do not.
- The latest confirmed human decision wins; flag conflicts.
- Never delete `<name> <N>` sync copies by hand; run `node .hai/Agents/hai-harness.mjs worktree sweep`.

Everything else is in [`.hai/Agents/onboarding.md`](.hai/Agents/onboarding.md).
<!-- hai-harness:end -->
