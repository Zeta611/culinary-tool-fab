// Paste into the console of the dev page started with the `dev-codex` launch config
// (FAB_BACKEND=codex). Then run:
//   __evalBatch(<contents of eval/benchmark.json>, ['full', '2.5d'])
// Each dish runs end to end (parts agent -> one tool agent per part). Results are kept
// in localStorage.evalResults (keyed "id|mode"), so a page reload loses at most the
// dish in progress: paste this file again and call __evalBatch again to resume.
// The prototype render is off with the CLI backend, so it is not part of a run.

window.__evalRun = async function ({ id, text, mode }) {
  const c = globalThis.__culinary;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const key of [...c.store.textInputs.keys()]) c.store.removeTextInput(key);
  c.store.addTextInput(text);
  c.fab.mode = mode;
  const t0 = Date.now();
  await c.runPartsAgent();
  const tParts = Date.now();
  // tool agents are dispatched after the parts are accepted
  const settled = () =>
    Object.values(c.fab.tools).every((t) => t.status === 'done' || t.status === 'error');
  while (c.fabResults.accepted && (!Object.keys(c.fab.tools).length || !settled()))
    await sleep(2000);
  const tEnd = Date.now();

  const runsOf = (s) => s.steps.filter((x) => x.kind !== 'model');
  const p = c.fab.parts;
  const accepted = c.fabResults.accepted ?? [];
  const finalRun = c.fabResults.parts;
  return {
    id,
    mode,
    text,
    status: 'done',
    parts: {
      status: p.status,
      error: p.error,
      finished: Boolean(p.summary),
      summary: p.summary,
      modelSteps: p.steps.filter((x) => x.kind === 'model').length,
      runs: runsOf(p).map((r) => ({
        error: r.kind === 'error',
        warnings: r.warnings?.length ?? 0,
        issues: r.issues?.length ?? 0,
        warningText: r.warnings ?? [],
        issueText: r.issues ?? []
      })),
      seconds: (tParts - t0) / 1000,
      accepted: accepted.map((x) => ({
        id: x.id,
        name: x.name,
        material: x.material,
        kind: x.kind,
        envelope: Boolean(x.envelope),
        layers: x.layers.length,
        warnings: x.warnings
      })),
      finalIssues: finalRun?.issues ?? []
    },
    tools: accepted.map((x) => {
      const s = c.fab.tools[x.id];
      const r = c.fabResults.tools(x.id);
      return {
        partId: x.id,
        status: s?.status,
        error: s?.error,
        finished: Boolean(s?.summary),
        runs: s ? runsOf(s).length : 0,
        tools: (r?.run.tools ?? []).map((t) => ({
          kind: t.kind,
          size: t.stats.size,
          warnings: t.warnings
        })),
        issues: r?.run.issues ?? []
      };
    }),
    // wall time here is only as precise as the 2 s poll (coarser in a background tab);
    // summarize.py takes the end time from the server step log instead
    seconds: (tEnd - t0) / 1000,
    startedAt: t0,
    endedAt: tEnd
  };
};

window.__evalBatch = async function (bench, modes) {
  const done = JSON.parse(localStorage.getItem('evalResults') || '{}');
  for (const mode of modes)
    for (const d of bench) {
      const key = d.id + '|' + mode;
      if (done[key]) continue;
      localStorage.setItem('evalCurrent', key);
      let r;
      try {
        r = await window.__evalRun({ id: d.id, text: d.text, mode });
      } catch (e) {
        r = { id: d.id, mode, status: 'crash', error: String(e) };
      }
      done[key] = r;
      localStorage.setItem('evalResults', JSON.stringify(done));
    }
  localStorage.setItem('evalCurrent', 'finished');
};

// Compact per-run rows, the shape of eval/runs.json:
//   copy(JSON.stringify(__evalRows()))
window.__evalRows = () =>
  Object.values(JSON.parse(localStorage.getItem('evalResults'))).map((x) => ({
    id: x.id,
    mode: x.mode,
    fin: x.parts.finished,
    parts: x.parts.accepted.length,
    layered: x.parts.accepted.filter((a) => a.kind === 'layers').length,
    env: x.parts.accepted.filter((a) => a.envelope).length,
    runs: x.parts.runs.map((q) => (q.error ? -1 : q.warnings + q.issues)),
    probs: x.parts.runs.flatMap((q) => [...q.warningText, ...q.issueText]),
    finalW:
      x.parts.accepted.reduce((s, a) => s + a.warnings.length, 0) + x.parts.finalIssues.length,
    tooled: x.tools.filter((t) => t.status === 'done' && t.tools.length).length,
    toolErr: x.tools.filter((t) => t.status === 'error').length,
    toolRuns: x.tools.map((t) => t.runs),
    kinds: x.tools.flatMap((t) => t.tools.map((k) => k.kind)),
    toolWarn: x.tools.flatMap((t) => t.tools.flatMap((k) => k.warnings)),
    toolIssues: x.tools.flatMap((t) => t.issues),
    maxTool: Math.max(...x.tools.flatMap((t) => t.tools.flatMap((k) => k.size))),
    partsSec: x.parts.seconds,
    t0: x.startedAt,
    t1: x.endedAt
  }));
