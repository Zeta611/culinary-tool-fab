/**
 * Direct-manipulation editing of the accepted parts. The editor works on a draft
 * (the chef's edits plus AI part patches) and re-checks it in the geometry worker
 * after every change; saving commits the draft to the dish.
 */
import {
  type AgentState,
  blank,
  checkDraft,
  commitEdits,
  type Draft,
  fab,
  fabResults,
  runPartEditAgent
} from './fab.svelte.ts';
import type { Instance, PartEdit, PartResult, PartsRun, PieceRef } from './types.ts';

export type DragTool = 'move' | 'turn' | 'lift';

const HISTORY = 100;
const CHECK_DELAY_MS = 120;

class Editor {
  open = $state(false);
  draft: Draft = $state.raw({ edits: {}, patches: {} });
  /** latest successful check (of the draft, or of an earlier draft while a check runs) */
  run: PartsRun | null = $state.raw(null);
  checking = $state(false);
  /** the draft failed to build; `run` still shows the last good state */
  error: string | null = $state(null);
  selected: PieceRef | null = $state(null);
  hovered: PieceRef | null = $state(null);
  tool: DragTool = $state('move');
  /** outline editor: which layer of the selected part, or null when closed */
  outlineLayer: number | null = $state(null);

  /** part-scoped AI edit */
  ai: AgentState = $state(blank());
  aiPart: string | null = $state(null);

  #undo: Draft[] = $state.raw([]);
  #redo: Draft[] = $state.raw([]);
  #seq = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pending: Promise<void> = Promise.resolve();
  #aiSession = 0;

  get canUndo() {
    return this.#undo.length > 0;
  }
  get canRedo() {
    return this.#redo.length > 0;
  }
  get dirty() {
    return this.draft.edits !== fabResults.edits || this.draft.patches !== fabResults.patches;
  }
  get aiBusy() {
    return this.ai.status === 'running';
  }

  /** Open the editor on the accepted dish, optionally with one part selected. */
  start(partId?: string) {
    if (!fabResults.accepted || !fabResults.parts) return;
    this.draft = { edits: fabResults.edits, patches: fabResults.patches };
    this.run = fabResults.parts;
    this.error = null;
    this.checking = false;
    this.#undo = [];
    this.#redo = [];
    this.selected = partId ? { partId, instance: 0 } : null;
    this.hovered = null;
    this.outlineLayer = null;
    this.ai = blank();
    this.aiPart = null;
    this.#pending = Promise.resolve();
    this.open = true;
  }

  close() {
    this.#aiSession++;
    clearTimeout(this.#timer);
    this.#seq++;
    this.#pending = Promise.resolve();
    this.checking = false;
    this.open = false;
  }

  /** The parts as shown: the checked run, with the draft's instant changes (placement, colour, name) on top. */
  part(id: string): PartResult | undefined {
    return this.run?.parts.find((p) => p.id === id);
  }

  edit(id: string): PartEdit {
    return this.draft.edits[id] ?? {};
  }

  instances(p: PartResult): Instance[] {
    return this.edit(p.id).instances ?? p.instances;
  }

  /** Record a new draft (one undo step) and re-check it. */
  apply(next: Draft) {
    if (this.aiBusy) return;
    this.#undo = [...this.#undo.slice(-HISTORY + 1), this.draft];
    this.#redo = [];
    this.#set(next);
  }

  /** Change one part's edit. */
  editPart(id: string, change: (e: PartEdit) => PartEdit) {
    const e = change({ ...this.edit(id) });
    const edits = { ...this.draft.edits, [id]: e };
    if (!Object.values(e).some((v) => v !== undefined)) delete edits[id];
    this.apply({ ...this.draft, edits });
  }

  setInstance(ref: PieceRef, inst: Instance) {
    const p = this.part(ref.partId);
    if (!p) return;
    const list = [...this.instances(p)];
    list[ref.instance ?? 0] = inst;
    this.editPart(ref.partId, (e) => ({ ...e, instances: list }));
  }

  duplicate(ref: PieceRef) {
    const p = this.part(ref.partId);
    if (!p) return;
    const list = [...this.instances(p)];
    const src = list[ref.instance ?? 0];
    // beside the original, clear of its footprint
    list.push({ ...src, x: src.x + Math.max(p.stats.size[0], p.stats.size[1]) + 2 });
    this.editPart(ref.partId, (e) => ({ ...e, instances: list }));
    this.selected = { partId: ref.partId, instance: list.length - 1 };
  }

  /** Remove one piece; removing the last piece removes the part. */
  remove(ref: PieceRef) {
    const p = this.part(ref.partId);
    if (!p) return;
    const list = this.instances(p).filter((_, k) => k !== (ref.instance ?? 0));
    if (!list.length) return this.removePart(ref.partId);
    this.editPart(ref.partId, (e) => ({ ...e, instances: list }));
    this.selected = { partId: ref.partId, instance: Math.min(ref.instance ?? 0, list.length - 1) };
  }

  removePart(id: string) {
    this.editPart(id, (e) => ({ ...e, removed: true }));
    if (this.selected?.partId === id) this.selected = null;
  }

  /** Drop the chef's hand edits on one part (an AI patch stays). */
  resetPart(id: string) {
    const { [id]: _drop, ...edits } = this.draft.edits;
    void _drop;
    this.apply({ ...this.draft, edits });
  }

  undo() {
    if (this.aiBusy) return;
    const prev = this.#undo.at(-1);
    if (!prev) return;
    this.#undo = this.#undo.slice(0, -1);
    this.#redo = [...this.#redo, this.draft];
    this.#set(prev);
  }

  redo() {
    if (this.aiBusy) return;
    const next = this.#redo.at(-1);
    if (!next) return;
    this.#redo = this.#redo.slice(0, -1);
    this.#undo = [...this.#undo, this.draft];
    this.#set(next);
  }

  #set(next: Draft) {
    this.draft = next;
    this.#clampSelection();
    clearTimeout(this.#timer);
    const seq = ++this.#seq;
    this.checking = true;
    this.#pending = new Promise((resolve) => {
      this.#timer = setTimeout(async () => {
        try {
          const run = await checkDraft(next);
          if (seq !== this.#seq) return;
          if (run.ok) {
            this.run = run;
            this.error = null;
          } else this.error = run.error ?? 'The edited dish could not be built.';
        } catch (e) {
          if (seq === this.#seq) this.error = e instanceof Error ? e.message : String(e);
        } finally {
          if (seq === this.#seq) this.checking = false;
          resolve();
        }
      }, CHECK_DELAY_MS);
    });
  }

  /** Keep the selection pointing at a piece that exists (after undo, redo or removal). */
  #clampSelection() {
    const s = this.selected;
    if (!s) return;
    const p = this.part(s.partId);
    if (!p || this.draft.edits[s.partId]?.removed) {
      this.selected = null;
      return;
    }
    const n = this.instances(p).length;
    if ((s.instance ?? 0) >= n) this.selected = { partId: s.partId, instance: n - 1 };
  }

  /** Commit the draft to the dish once its check has finished. */
  async save() {
    await this.#pending;
    if (this.error || !this.run) return false;
    if (this.dirty) await commitEdits(this.draft, this.run);
    this.close();
    return true;
  }

  /** Ask the model to change one part; its patch becomes one undo step. */
  async askAI(partId: string, request: string) {
    if (this.aiBusy || !this.run || !request.trim()) return;
    await this.#pending;
    if (this.error || !this.run) return;
    const session = ++this.#aiSession;
    this.aiPart = partId;
    this.ai = blank('running');
    const result = await runPartEditAgent({
      partId,
      request: request.trim(),
      state: this.ai,
      draft: this.draft,
      current: this.run,
      stale: () => session !== this.#aiSession
    });
    if (session !== this.#aiSession || !result) return;
    this.#undo = [...this.#undo.slice(-HISTORY + 1), this.draft];
    this.#redo = [];
    this.#seq++;
    this.draft = result.draft;
    this.run = result.run;
    this.error = null;
    this.checking = false;
    this.#clampSelection();
  }

  stopAI() {
    this.#aiSession++;
    if (this.ai.status === 'running') {
      this.ai.status = 'idle';
      this.ai.phase = '';
    }
  }

  /** Shape edits are blocked while that part's tool agent works from the old shape. */
  toolsBusy(id: string) {
    const s = fab.tools[id]?.status;
    return s === 'running' || s === 'queued';
  }
}

export const editor = new Editor();

export const pieceKey = (r: PieceRef) => `${r.partId}#${r.instance ?? 0}`;
