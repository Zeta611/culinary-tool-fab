/**
 * Client-side agent loops. The model runs on the server (fab.remote.ts); its
 * tool calls run here: Manifold in a worker, renders with three.js. Results go
 * back to the model with the next step.
 *
 * Flow: one parts agent decomposes the dish; once it finishes, every accepted
 * part gets its own tool agent (a few run at a time).
 */
import { store } from '#lib/core.svelte.ts';

import { fabAgentStep, renderPrototype } from './fab.remote.ts';
import { runParts, runTools } from './geometry.ts';
import { assembleCode } from './kernel.ts';
import {
  partsToObjects,
  partThumbnail,
  renderFocus,
  renderParts,
  renderTools,
  snapshot,
  toolsThumbnail
} from './render.ts';
import {
  type Edits,
  type FabMode,
  type FabStage,
  MAX_RUNS,
  type PartResult,
  type PartsRun,
  type PartsSource,
  type Pt,
  type RenderImage,
  type ToolSpec,
  type ToolsRun
} from './types.ts';

const MAX_MODEL_STEPS = { parts: 14, tools: 8, edit: 8 };
/** each stage's run tool and finish tool */
const STAGE_TOOLS: Record<FabStage, [run: string, finish: string]> = {
  parts: ['run_parts_code', 'finish_parts'],
  tools: ['build_tools', 'finish_tools'],
  edit: ['run_part_patch', 'finish_edit']
};
const TOOL_AGENT_CONCURRENCY = 3;

export interface StepLog {
  kind: 'model' | 'run' | 'error';
  text?: string;
  reasoning?: string;
  notes?: string;
  code?: string;
  issues?: string[];
  warnings?: string[];
  images?: RenderImage[];
}

export interface AgentState {
  status: 'idle' | 'queued' | 'running' | 'done' | 'error';
  /** what the loop is waiting on right now */
  phase: string;
  steps: StepLog[];
  error: string | null;
  cost: number;
  summary: string;
}

export const blank = (status: AgentState['status'] = 'idle'): AgentState => ({
  status,
  phase: '',
  steps: [],
  error: null,
  cost: 0,
  summary: ''
});

export const fab = $state({
  mode: 'full' as FabMode,
  parts: blank(),
  /** one tool agent per accepted part, keyed by part id */
  tools: {} as Record<string, AgentState>,
  /** final photoreal render of the dish as modelled; queued until every tool agent settles */
  prototype: blank(),
  /** the dish was edited after the prototype was rendered */
  prototypeStale: false
});

/** Bumped on every parts run; tool agents from an older run stop quietly. */
let generation = 0;
/** Bumped on every saved edit; a prototype render started before it is out of date. */
let editVersion = 0;

// Heavy results are kept raw (typed arrays), outside deep reactivity.
let partsCode: string | null = $state.raw(null);
/** mode the accepted parts were built in; their tool agents follow it */
let partsMode: FabMode = 'full';
let partsRun: PartsRun | null = $state.raw(null);
/** AI rewrites of single parts (part id -> code block), on top of partsCode */
let patches: Record<string, string> = $state.raw({});
/** the chef's direct edits, on top of partsCode and patches */
let edits: Edits = $state.raw({});
let partsRenders: RenderImage[] = $state.raw([]);
let accepted: PartResult[] | null = $state.raw(null);
let partThumbs: Record<string, string> = $state.raw({});
interface ToolSet {
  run: ToolsRun;
  renders: RenderImage[];
  thumb: string;
  /** the specs the tools were built from, so edits can rebuild them without the model */
  specs: ToolSpec[];
}
let toolResults: Record<string, ToolSet> = $state.raw({});
/** generated prototype image, and the CAD render it was conditioned on */
let prototype: { url: string; file: File; cad: string } | null = $state.raw(null);

export const fabResults = {
  get partsCode() {
    return partsCode;
  },
  get partsMode() {
    return partsMode;
  },
  get patches() {
    return patches;
  },
  get edits() {
    return edits;
  },
  /** latest valid parts run (updates while the agent iterates) */
  get parts() {
    return partsRun;
  },
  get partsRenders() {
    return partsRenders;
  },
  /** the parts the agent finished with; each gets a part node and a tool agent */
  get accepted() {
    return accepted;
  },
  partThumb(id: string) {
    return partThumbs[id];
  },
  tools(id: string) {
    return toolResults[id];
  },
  get prototype() {
    return prototype;
  }
};

/** What the accepted parts are built from. */
function source(): PartsSource {
  return { code: partsCode ?? '', mode: partsMode, patches, edits };
}

const hasInputs = () =>
  store.imagePreview !== null ||
  store.imageInputs.size > 0 ||
  store.textInputs.values().some((t) => t.trim() !== '');

export const canRunParts = () => fab.parts.status !== 'running' && hasInputs();

export const canRunTools = (id: string) =>
  accepted?.some((p) => p.id === id) === true &&
  fab.parts.status !== 'running' &&
  fab.tools[id]?.status !== 'running';

export const anyToolAgentBusy = () =>
  Object.values(fab.tools).some((s) => s.status === 'running' || s.status === 'queued');

// ------------------------------------------------------------------ messages
type Part = { type: 'text'; text: string } | { type: 'image'; image: string };
type Message = { role: string; content: unknown };

async function imageToDataURL(file: Blob, max = 1024): Promise<string> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * s);
  canvas.height = Math.round(bmp.height * s);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL('image/jpeg', 0.88);
}

interface Inputs {
  text: string;
  concept: Part[];
  images: Part[];
}

/** Inspirations and concept image, encoded once per parts run. */
let inputsCache: { gen: number; inputs: Promise<Inputs> } | null = null;

function inputs(): Promise<Inputs> {
  if (inputsCache?.gen === generation) return inputsCache.inputs;
  const load = async (): Promise<Inputs> => {
    const texts = store.textInputs
      .values()
      .map((t) => t.trim())
      .filter(Boolean)
      .toArray();
    const images: Part[] = [];
    for (const { image } of store.imageInputs.values()) {
      images.push({ type: 'image', image: await imageToDataURL(image) });
    }
    const concept: Part[] = store.imagePreview
      ? [{ type: 'image', image: await imageToDataURL(store.imagePreview.image) }]
      : [];
    const text = texts.length
      ? `Designer's text inspirations:\n${texts.map((t) => `- ${t}`).join('\n')}`
      : 'No text inspirations.';
    return { text, concept, images };
  };
  inputsCache = { gen: generation, inputs: load() };
  return inputsCache.inputs;
}

function partSummary(p: PartResult) {
  return {
    id: p.id,
    name: p.name,
    material: p.material,
    kind: p.kind,
    envelope: p.envelope || undefined,
    easy: p.easy || undefined,
    size_mm: p.stats.size,
    volume_mm3: p.stats.volume,
    undercut: p.stats.undercut,
    layers: p.layers.length
      ? p.layers.map(({ z0, height, area }) => ({ z0, height, area }))
      : undefined,
    instances: p.instances.length,
    notes: p.notes || undefined,
    warnings: p.warnings.length ? p.warnings : undefined
  };
}

async function partsMessage(): Promise<Message> {
  const { text, concept, images } = await inputs();
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text:
          `Design the edible parts for this dish.\n\n${text}\n\n` +
          (concept.length
            ? `The first image is the generated concept image (primary reference). ${images.length ? 'The remaining images are inspirations.' : ''}`
            : 'There is no concept image: work from the inspirations.')
      },
      ...concept,
      ...images
    ]
  };
}

async function toolsMessage(part: PartResult, all: PartResult[]): Promise<Message> {
  const { text, concept, images } = await inputs();
  const focus = renderFocus(all, part.id);
  const others = all
    .filter((p) => p.id !== part.id)
    .map((p) => `- ${p.id}: ${p.name} (${p.material}, ${p.kind}${p.envelope ? ', envelope' : ''})`)
    .join('\n');
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text:
          `Design the fabrication tools for this part only: ${part.id} (${part.name}).\n\n` +
          `Part (local frame, base on z = 0):\n${JSON.stringify(partSummary(part), null, 1)}\n\n` +
          `Other parts of the dish (they have their own tool designers):\n${others || '(none)'}\n\n` +
          `Dish summary from the CAD step: ${fab.parts.summary || '(none)'}\n\n` +
          `Images: first the 3D model renders of this part (primary): ${focus.map((r) => r.label).join(', ')}. ` +
          `Then${concept.length ? ' the concept image and' : ''} the inspiration images (secondary).\n\n${text}`
      },
      ...focus.map((r) => ({ type: 'image', image: r.url })),
      ...concept,
      ...images
    ]
  };
}

/** Keep images in the first message and the latest render message only. */
function prune(messages: Message[]): Message[] {
  let last = -1;
  messages.forEach((m, i) => {
    if (
      i > 0 &&
      m.role === 'user' &&
      Array.isArray(m.content) &&
      m.content.some((c) => c.type === 'image')
    )
      last = i;
  });
  return messages.map((m, i) => {
    if (i === 0 || i === last || m.role !== 'user' || !Array.isArray(m.content)) return m;
    const content = (m.content as Part[]).map((c) =>
      c.type === 'image' ? { type: 'text', text: '[earlier render omitted]' } : c
    );
    return { ...m, content };
  });
}

// ------------------------------------------------------------------ tool execution
type ToolOutput = { type: 'json'; value: unknown } | { type: 'error-text'; value: string };
type Exec = (
  input: Record<string, unknown>,
  log: StepLog
) => Promise<{ output: ToolOutput; images: RenderImage[] }>;

const execParts: Exec = async (input, log) => {
  const code = String(input.code ?? '');
  log.code = code;
  log.notes = input.notes as string | undefined;
  let run: PartsRun;
  try {
    run = await runParts({ code, mode: fab.mode });
  } catch (e) {
    run = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      logs: [],
      parts: [],
      issues: [],
      issueRefs: []
    };
  }
  if (!run.ok) {
    log.kind = 'error';
    log.text = run.error;
    const consoleOut = run.logs.length ? `\nconsole:\n${run.logs.join('\n')}` : '';
    return {
      output: { type: 'error-text', value: `Script failed: ${run.error}${consoleOut}` },
      images: []
    };
  }
  const images = renderParts(run.parts);
  partsCode = code;
  partsMode = fab.mode;
  partsRun = run;
  partsRenders = images;
  log.images = images;
  log.issues = run.issues;
  log.warnings = run.parts.flatMap((p) => p.warnings.map((w) => `${p.id}: ${w}`));
  return {
    output: {
      type: 'json',
      value: {
        parts: run.parts.map(partSummary),
        issues: run.issues,
        console: run.logs.length ? run.logs.slice(0, 50) : undefined
      }
    },
    images
  };
};

function execToolsFor(part: PartResult, src: PartsSource): Exec {
  const partId = part.id;
  return async (input, log) => {
    const raw = Array.isArray(input.tools) ? (input.tools as ToolSpec[]) : [];
    const specs = raw.map((t) => ({ ...t, partId }));
    log.notes = input.notes as string | undefined;
    log.code = JSON.stringify(raw, null, 1);
    let run: ToolsRun;
    try {
      run = await runTools(src, specs, partId);
    } catch (e) {
      run = { ok: false, error: e instanceof Error ? e.message : String(e), tools: [], issues: [] };
    }
    if (run.error) {
      log.kind = 'error';
      log.text = run.error;
      return { output: { type: 'error-text', value: run.error }, images: [] };
    }
    const images = renderTools(run.tools, part);
    const thumb = run.tools.length ? toolsThumbnail(run.tools, part) : '';
    toolResults = { ...toolResults, [partId]: { run, renders: images, thumb, specs } };
    log.images = images;
    log.issues = run.issues;
    log.warnings = run.tools.flatMap((t) => t.warnings.map((w) => `${t.id}: ${w}`));
    return {
      output: {
        type: 'json',
        value: {
          tools: run.tools.map((t) => ({
            id: t.id,
            name: t.name,
            kind: t.kind,
            size_mm: t.stats.size,
            warnings: t.warnings.length ? t.warnings : undefined
          })),
          issues: run.issues
        }
      },
      images
    };
  };
}

// ------------------------------------------------------------------ loop
interface Loop {
  stage: FabStage;
  mode: FabMode;
  state: AgentState;
  initial: () => Promise<Message>;
  exec: Exec;
  /** true once a newer parts run has superseded this loop */
  stale: () => boolean;
}

/** Returns true when the agent called its finish tool (or ran out of steps) without error. */
async function agentLoop({ stage, mode, state: s, initial, exec, stale }: Loop): Promise<boolean> {
  const [runName, finishName] = STAGE_TOOLS[stage];
  let runs = 0;
  let nudged = false;
  try {
    const messages: Message[] = [await initial()];
    for (let step = 0; step < MAX_MODEL_STEPS[stage]; step++) {
      s.phase = `Model is thinking (step ${step + 1})…`;
      const res = await fabAgentStep({ stage, mode, messages: prune(messages) });
      if (stale()) return false;
      s.cost += res.cost ?? 0;
      messages.push(...(res.responseMessages as Message[]));
      if (res.text.trim() || res.reasoning.trim()) {
        s.steps.push({ kind: 'model', text: res.text.trim(), reasoning: res.reasoning.trim() });
      }

      if (!res.toolCalls.length) {
        if (nudged) break;
        nudged = true;
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: `Continue: call ${runName}, or ${finishName} if you are done.` }
          ]
        });
        continue;
      }

      const results: unknown[] = [];
      let images: RenderImage[] = [];
      let finished = false;
      for (const call of res.toolCalls) {
        let output: ToolOutput;
        if (call.toolName === finishName) {
          finished = true;
          s.summary = String(call.input.summary ?? call.input.plan ?? '');
          output = { type: 'json', value: { accepted: true } };
        } else if (call.toolName === runName) {
          runs++;
          s.phase = `Building ${stage === 'tools' ? 'tools' : 'parts'} (run ${runs})…`;
          const log: StepLog = { kind: 'run' };
          const r = await exec(call.input, log);
          if (stale()) return false;
          s.steps.push(log);
          output = r.output;
          images = r.images;
        } else {
          output = { type: 'error-text', value: `Unknown tool ${call.toolName}` };
        }
        results.push({
          type: 'tool-result',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          output
        });
      }
      messages.push({ role: 'tool', content: results });
      if (finished) break;

      const content: Part[] = [];
      if (images.length) {
        content.push({
          type: 'text',
          text: `Renders of run ${runs}: ${images.map((i) => i.label).join(', ')}.`
        });
        content.push(...images.map((i) => ({ type: 'image' as const, image: i.url })));
      }
      if (runs >= MAX_RUNS[stage]) {
        content.push({ type: 'text', text: `Run budget reached. Call ${finishName} now.` });
      }
      if (content.length) messages.push({ role: 'user', content });
    }
    s.status = 'done';
    return true;
  } catch (e) {
    if (stale()) return false;
    s.error = e instanceof Error ? e.message : String(e);
    s.status = 'error';
    return false;
  } finally {
    s.phase = '';
  }
}

export async function runPartsAgent() {
  if (!canRunParts()) return;
  const gen = ++generation;
  fab.parts = blank('running');
  fab.tools = {};
  resetPrototype();
  partsCode = null;
  patches = {};
  edits = {};
  fab.prototypeStale = false;
  partsRun = null;
  partsRenders = [];
  accepted = null;
  partThumbs = {};
  toolResults = {};

  const ok = await agentLoop({
    stage: 'parts',
    mode: fab.mode,
    state: fab.parts,
    initial: partsMessage,
    exec: execParts,
    stale: () => gen !== generation
  });
  if (gen !== generation) return;
  // set by execParts during the loop (TS narrowed it to null above)
  const final = partsRun as PartsRun | null;
  if (ok && !final) {
    fab.parts.status = 'error';
    fab.parts.error = 'The agent produced no valid parts.';
    return;
  }
  if (!ok || !final) return;
  const parts = final.parts;
  accepted = parts;
  partThumbs = Object.fromEntries(parts.map((p) => [p.id, partThumbnail(p)]));
  void afterAccept();
}

/**
 * Skip the parts agent: run a saved parts script, accept it, and dispatch the tool
 * agents and prototype render (unless `dispatch` is false).
 */
export async function acceptPartsScript(code: string, { dispatch = true } = {}) {
  if (fab.parts.status === 'running') return;
  const gen = ++generation;
  patches = {};
  edits = {};
  fab.prototypeStale = false;
  fab.parts = blank('running');
  fab.parts.phase = 'Building parts from the script…';
  fab.tools = {};
  resetPrototype();
  accepted = null;
  partThumbs = {};
  toolResults = {};
  const log: StepLog = { kind: 'run', notes: 'Loaded from a saved script.' };
  const r = await execParts({ code }, log);
  if (gen !== generation) return;
  fab.parts.steps.push(log);
  fab.parts.phase = '';
  if (r.output.type === 'error-text') {
    fab.parts.status = 'error';
    fab.parts.error = r.output.value;
    return;
  }
  fab.parts.status = 'done';
  fab.parts.summary = 'Parts loaded from a saved script.';
  const parts = (partsRun as PartsRun | null)!.parts;
  accepted = parts;
  partThumbs = Object.fromEntries(parts.map((p) => [p.id, partThumbnail(p)]));
  if (dispatch) void afterAccept();
}

/** Design tools for one accepted part. */
export async function runToolAgent(partId: string) {
  if (!canRunTools(partId) || !accepted || !partsCode) return;
  const gen = generation;
  const all = accepted;
  const part = all.find((p) => p.id === partId)!;
  fab.tools[partId] = blank('running');
  const { [partId]: _old, ...rest } = toolResults;
  void _old;
  toolResults = rest;
  await agentLoop({
    stage: 'tools',
    mode: partsMode,
    state: fab.tools[partId],
    initial: () => toolsMessage(part, all),
    exec: execToolsFor(part, source()),
    stale: () => gen !== generation
  });
  const after = fab.tools[partId];
  if (gen === generation && after?.status === 'done' && !toolResults[partId]) {
    after.status = 'error';
    after.error = 'The agent produced no tools.';
  }
}

function resetPrototype() {
  fab.prototype = blank();
  if (prototype) URL.revokeObjectURL(prototype.url);
  prototype = null;
}

/** Accepted parts: render the prototype and design every part's tools, side by side. */
async function afterAccept() {
  await Promise.all([runPrototypeRender(), runAllToolAgents()]);
}

export const canRunPrototype = () =>
  accepted !== null && fab.parts.status !== 'running' && fab.prototype.status !== 'running';

/** Photoreal render of the dish as modelled: CAD renders of the parts are the ground truth. */
export async function runPrototypeRender() {
  if (!canRunPrototype() || !accepted) return;
  const gen = generation;
  const version = editVersion;
  const parts = accepted;
  fab.prototype = blank('running');
  fab.prototype.phase = 'Rendering the prototype…';
  try {
    const cad = snapshot(
      partsToObjects(parts),
      [
        { label: 'front-right', azimuth: -55, elevation: 22 },
        { label: 'front', azimuth: -90, elevation: 10 }
      ],
      1024
    ).map((r) => r.url);
    const brief = store.textInputs
      .values()
      .map((t) => t.trim())
      .filter(Boolean)
      .toArray()
      .join('\n');
    const res = await renderPrototype({
      cad,
      parts: parts
        .map(
          (p) =>
            `- ${p.name}${p.instances.length > 1 ? ` (x${p.instances.length})` : ''}: ${p.material}, colour ${p.color}`
        )
        .join('\n'),
      brief: brief || undefined
    });
    if (gen !== generation) return;
    fab.prototypeStale = version !== editVersion;
    const file = new File([res.bytes], 'prototype', { type: res.mediaType });
    if (prototype) URL.revokeObjectURL(prototype.url);
    prototype = { url: URL.createObjectURL(file), file, cad: cad[0] };
    fab.prototype.cost = res.cost ?? 0;
    fab.prototype.status = 'done';
  } catch (e) {
    if (gen !== generation) return;
    fab.prototype.status = 'error';
    fab.prototype.error = e instanceof Error ? e.message : String(e);
  } finally {
    fab.prototype.phase = '';
  }
}

/** Dispatch a tool agent for every accepted part, a few at a time. */
export async function runAllToolAgents() {
  if (!accepted) return;
  const ids = accepted.map((p) => p.id).filter((id) => fab.tools[id]?.status !== 'running');
  for (const id of ids) fab.tools[id] = blank('queued');
  const queue = [...ids];
  const gen = generation;
  await Promise.all(
    Array.from({ length: Math.min(TOOL_AGENT_CONCURRENCY, queue.length) }, async () => {
      while (queue.length && gen === generation) await runToolAgent(queue.shift()!);
    })
  );
}

// ------------------------------------------------------------------ direct edits
/** A dish state the editor works on: the chef's edits and the AI part patches. */
export interface Draft {
  edits: Edits;
  patches: Record<string, string>;
}

/** Re-check a draft of the accepted parts (no renders, no agent state). */
export function checkDraft(draft: Draft): Promise<PartsRun> {
  return runParts({ code: partsCode ?? '', mode: partsMode, ...draft });
}

/** What a part's tools depend on: everything except where its pieces sit. */
function toolKey(d: Draft, id: string) {
  const { instances: _i, ...rest } = d.edits[id] ?? {};
  void _i;
  return JSON.stringify([rest, d.patches[id] ?? null]);
}

/**
 * Make an edited draft the accepted dish. Parts whose shape changed get their tools
 * rebuilt from the saved specs (no model call); parts the AI rewrote need their
 * tools designed again. The prototype render is marked out of date.
 */
export async function commitEdits(next: Draft, run: PartsRun) {
  if (!accepted || !run.ok) return;
  const before: Draft = { edits, patches };
  edits = next.edits;
  patches = next.patches;
  accepted = run.parts;
  partsRun = run;
  partsRenders = renderParts(run.parts);
  partThumbs = Object.fromEntries(run.parts.map((p) => [p.id, partThumbnail(p)]));
  editVersion++;
  if (prototype || fab.prototype.status === 'done' || fab.prototype.status === 'running')
    fab.prototypeStale = true;

  const ids = new Set(run.parts.map((p) => p.id)); // eslint-disable-line svelte/prefer-svelte-reactivity
  for (const id of Object.keys(fab.tools)) if (!ids.has(id)) delete fab.tools[id];
  toolResults = Object.fromEntries(Object.entries(toolResults).filter(([id]) => ids.has(id)));

  const src = source();
  await Promise.all(
    run.parts
      .filter((p) => toolKey(before, p.id) !== toolKey(next, p.id))
      .map(async (part) => {
        const id = part.id;
        if (fab.tools[id]?.status === 'running' || fab.tools[id]?.status === 'queued') return;
        if ((before.patches[id] ?? null) !== (next.patches[id] ?? null)) {
          const { [id]: _old, ...rest } = toolResults;
          void _old;
          toolResults = rest;
          fab.tools[id] = {
            ...blank('error'),
            error: 'The part was redesigned: design its tools again.'
          };
          return;
        }
        const specs = toolResults[id]?.specs;
        if (!specs?.length) return;
        const tools = await runTools(src, specs, id);
        if (src.edits !== edits) return;
        toolResults = {
          ...toolResults,
          [id]: {
            run: tools,
            renders: renderTools(tools.tools, part),
            thumb: tools.tools.length ? toolsThumbnail(tools.tools, part) : '',
            specs
          }
        };
      })
  );
}

/** Build tools for a part from given specs, without the model (used by the dev handle). */
export async function buildToolsFromSpecs(partId: string, specs: ToolSpec[]) {
  const part = accepted?.find((p) => p.id === partId);
  if (!part) return;
  const full = specs.map((t) => ({ ...t, partId }));
  const run = await runTools(source(), full, partId);
  toolResults = {
    ...toolResults,
    [partId]: {
      run,
      renders: renderTools(run.tools, part),
      thumb: run.tools.length ? toolsThumbnail(run.tools, part) : '',
      specs: full
    }
  };
  fab.tools[partId] = { ...blank('done'), summary: 'Built from saved specs.' };
}

/** Douglas–Peucker, so outlines sent to the model stay short. */
function simplify(points: Pt[], tol: number): Pt[] {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay) || 1e-9;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const round1 = (pts: Pt[]) =>
  pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);

/** The chef's edits to one part, folded into the patch the model writes (so they are dropped). */
function withoutPartEdits(e: Edits, id: string): Edits {
  const { [id]: _drop, ...rest } = e;
  void _drop;
  return rest;
}

/**
 * Rewrite one part on the chef's request. The model writes a code block that
 * re-registers only that part (the kernel rejects anything else), and bakes the
 * chef's current edits of that part into it. Returns the accepted patch and the
 * checked run, or null if the agent gave up.
 */
export async function runPartEditAgent(opts: {
  partId: string;
  request: string;
  state: AgentState;
  draft: Draft;
  /** the checked run of the draft */
  current: PartsRun;
  stale: () => boolean;
}): Promise<{ draft: Draft; run: PartsRun } | null> {
  const { partId, request, state, draft, current, stale } = opts;
  const part = current.parts.find((p) => p.id === partId);
  if (!part || !partsCode) return null;
  const ids = current.parts
    .map((p) => p.id)
    .sort()
    .join(',');
  const baseEdits = withoutPartEdits(draft.edits, partId);
  let good: { draft: Draft; run: PartsRun } | null = null;

  const exec: Exec = async (input, log) => {
    const code = String(input.code ?? '');
    log.code = code;
    log.notes = input.notes as string | undefined;
    const next: Draft = { edits: baseEdits, patches: { ...draft.patches, [partId]: code } };
    let run: PartsRun;
    try {
      run = await checkDraft(next);
    } catch (e) {
      run = { ok: false, error: String(e), logs: [], parts: [], issues: [], issueRefs: [] };
    }
    if (
      run.ok &&
      run.parts
        .map((p) => p.id)
        .sort()
        .join(',') !== ids
    )
      run = { ...run, ok: false, error: `the patch may only redefine part ${partId}` };
    if (!run.ok) {
      log.kind = 'error';
      log.text = run.error;
      return { output: { type: 'error-text', value: `Patch failed: ${run.error}` }, images: [] };
    }
    good = { draft: next, run };
    const mine = run.parts.find((p) => p.id === partId)!;
    const images = renderFocus(run.parts, partId);
    log.images = images;
    log.issues = run.issues;
    log.warnings = mine.warnings;
    return {
      output: {
        type: 'json',
        value: {
          part: partSummary(mine),
          issues: run.issues,
          console: run.logs.length ? run.logs.slice(0, 50) : undefined
        }
      },
      images
    };
  };

  const initial = async (): Promise<Message> => {
    const { concept } = await inputs();
    const e = draft.edits[partId] ?? {};
    const reshaped = Object.entries(e.layers ?? {}).filter(([, l]) => l.contours?.length);
    const outlines = reshaped
      .map(
        ([k]) =>
          `Layer ${k} outline as the chef reshaped it (part-local mm, before stretch): ` +
          JSON.stringify(part.layers[+k].contours.map((c) => round1(simplify(c, 0.15))))
      )
      .join('\n');
    const handEdited =
      e.scale || reshaped.length || Object.values(e.layers ?? {}).some((l) => l.height != null);
    const focus = renderFocus(current.parts, partId);
    const script = assembleSource({ ...draft, edits: {} });
    return {
      role: 'user',
      content: [
        {
          type: 'text',
          text:
            `The chef wants to change one part of the dish: ${partId} (${part.name}).\n` +
            `Request: ${request}\n\n` +
            `This part as it is now, after the chef's hand edits:\n${JSON.stringify(
              {
                ...partSummary(part),
                color: part.color,
                stretch: part.scale.some((v) => v !== 1) ? part.scale : undefined,
                instances: part.instances
              },
              null,
              1
            )}\n\n` +
            (handEdited
              ? `The chef resized or reshaped it by hand; the renders and the stats above show the result. ` +
                `Your patch replaces those hand edits, so build the part at this size and shape unless the request says otherwise.\n` +
                (outlines ? `${outlines}\n` : '') +
                '\n'
              : '') +
            `Keep its name, material, colour and instances (placements) exactly as given above unless the request asks to change them.\n\n` +
            `The dish script, for context. Its top-level constants are in scope in your patch:\n\`\`\`js\n${script}\n\`\`\`\n\n` +
            `Images: renders of the part now: ${focus.map((r) => r.label).join(', ')}` +
            (concept.length ? ', then the concept image (secondary).' : '.')
        },
        ...focus.map((r) => ({ type: 'image', image: r.url })),
        ...concept
      ]
    };
  };

  const ok = await agentLoop({ stage: 'edit', mode: partsMode, state, initial, exec, stale });
  if (!ok || stale()) return null;
  if (!good) {
    state.status = 'error';
    state.error = 'The agent produced no working patch.';
  }
  return good;
}

/** Script text with the patches appended, as the kernel runs it. */
function assembleSource(d: Draft) {
  return assembleCode({ code: partsCode ?? '', mode: partsMode, ...d });
}
