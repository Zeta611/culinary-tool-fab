# Pipeline benchmark (poster evaluation)

A technical benchmark of the agent pipeline: **text brief → parts agent → one tool agent per part**.
It is not a user study. The numbers on the poster's Evaluation section come from these files.

## What was run

- 10 dish briefs (`benchmark.json`) covering the poster's Material Space rows: nerikiri, cookie
  dough, fondant, agar, royal icing, chocolate.
- Each brief in **full 3D** and **2.5D** mode: 20 runs. Text input only (no concept image), no
  human edits, one run per configuration.
- Agents ran through the Codex CLI (GPT-6.2, reasoning effort medium) via `FAB_BACKEND=codex`
  (`src/lib/fab/cli-backend.server.ts`), with the app's own prompts, tools, budgets and
  makeability checks unchanged. The shipped OpenRouter/Kimi path was not evaluated.

## Files

| File             | What it is                                                                     |
| ---------------- | ------------------------------------------------------------------------------ |
| `benchmark.json` | the 10 briefs                                                                  |
| `runner.js`      | paste into the dev page console; runs the batch and extracts per-run rows      |
| `runs.json`      | per-run rows read from the app state after each run                            |
| `steps.jsonl`    | server log, one line per model call (stage, mode, tokens, seconds, tool calls) |
| `summarize.py`   | joins the two and prints the per-mode table; writes `summary.json`             |
| `summary.json`   | the numbers used on the poster                                                 |

`steps.jsonl` starts with one line from an attempt that a page reload cut off; `summarize.py`
attributes model calls to runs by time window, so that line is not counted.

## Reproduce

1. Start the `dev-codex` configuration in `.claude/launch.json` (or run
   `FAB_BACKEND=codex FAB_NO_WATCH=1 FAB_CLI_EFFORT=medium FAB_STEP_LOG=eval/steps.jsonl pnpm dev --port 5179`).
   Needs the Codex CLI signed in; set `FAB_CODEX_BIN` if it is not at the ChatGPT app path.
2. Open the page, paste `runner.js` into the console, then
   `__evalBatch(<benchmark.json contents>, ['full', '2.5d'])`. About 25 minutes.
3. `copy(JSON.stringify(__evalRows()))` into `runs.json`, then `python3 eval/summarize.py`.

`FAB_NO_WATCH=1` turns off Vite's file watcher: in a synced folder (iCloud `~/Documents`) sync
events reload the page and kill the run in progress.

## Metric definitions

- **Completed**: the parts agent called `finish_parts` and every accepted part has at least one
  tool built.
- **Clean on first CAD run**: the first `run_parts_code` returned no part warnings and no
  assembly issues (watertight, flat base, undercut, ≥ 1.5 mm, overlap, margin).
- **Problems left**: part warnings + assembly issues on the accepted parts.
- **Tools without warnings**: kernel warnings on built tools (print-bed fit included).
- **Time**: from the parts agent start to the last model call of the run (server log).
