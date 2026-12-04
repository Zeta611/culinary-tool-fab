<script lang="ts">
  import AgentLog from '#lib/components/AgentLog.svelte';
  import EditViewport, { type Piece } from '#lib/components/EditViewport.svelte';
  import OutlineEditor from '#lib/components/OutlineEditor.svelte';
  import { type DragTool, editor, pieceKey } from '#lib/fab/editor.svelte.ts';
  import type { Instance, PartResult, PieceRef } from '#lib/fab/types.ts';
  import { shortcut } from '#lib/keys.ts';

  let dialog: HTMLDialogElement;
  let viewport: EditViewport | undefined = $state();
  /** what the chef asked the AI, per part: a request is about the part it was typed for */
  const requests: Record<string, string> = $state({});
  /** the issue the chef is pointing at in the list: its pieces turn red in the view */
  let focusedIssue: number | null = $state(null);

  $effect(() => {
    if (editor.open && !dialog.open) {
      for (const id in requests) delete requests[id];
      dialog.showModal();
    } else if (!editor.open && dialog.open) dialog.close();
  });

  const run = $derived(editor.run);
  const visible = $derived(run?.parts.filter((p) => !editor.edit(p.id).removed) ?? []);
  const clampScale = (v: number) => Math.min(5, Math.max(0.2, v));
  const wantScale = (id: string) => editor.edit(id).scale ?? [1, 1, 1];
  /** the Turn slider while it is being dragged: shown live, committed on release */
  let turning: number | null = $state(null);

  const pieces = $derived<Piece[]>(
    visible.flatMap((p) => {
      const e = editor.edit(p.id);
      const want = wantScale(p.id);
      const stretch = [0, 1, 2].map((k) => clampScale(want[k]) / p.scale[k]) as [
        number,
        number,
        number
      ];
      return editor.instances(p).map((placement, k) => {
        const ref = { partId: p.id, instance: k };
        const key = pieceKey(ref);
        const live = turning !== null && editor.selected && pieceKey(editor.selected) === key;
        return {
          key,
          ref,
          mesh: p.mesh,
          color: e.color ?? p.color,
          envelope: p.envelope,
          placement: live ? { ...placement, rotZ: turning! } : placement,
          stretch
        };
      });
    })
  );

  const flagged = $derived(new Set(run?.issueRefs.flat().map(pieceKey) ?? []));
  const focused = $derived(
    new Set(focusedIssue == null ? [] : (run?.issueRefs[focusedIssue] ?? []).map(pieceKey))
  );
  const nameOf = (p: PartResult) => editor.edit(p.id).name ?? p.name;
  const aiPart = $derived(run?.parts.find((p) => p.id === editor.aiPart));

  /** A piece as the chef knows it: its part's name, and which piece when there are several. */
  function pieceName(key: string) {
    const [id, k] = key.split('#');
    const p = run?.parts.find((x) => x.id === id);
    if (!p) return key;
    return editor.instances(p).length > 1 ? `${nameOf(p)} piece ${Number(k) + 1}` : nameOf(p);
  }

  /** The kernel words issues for the parts agent (ids, mm3); say them in the chef's terms. */
  function describe(text: string) {
    const env = run?.parts.find((p) => p.envelope);
    const box = env ? nameOf(env) : 'the envelope';
    const mm3 = (v: string) => `${fmt(Number(v))} mm³`;
    let m;
    if ((m = text.match(/^overlap (\S+) x (\S+): ([\d.]+) mm3$/))) {
      const [a, b] = [m[1].split('#'), m[2].split('#')];
      const same = a[0] === b[0] && run?.parts.find((p) => p.id === a[0]);
      const who = same
        ? `${nameOf(same)} pieces ${Number(a[1]) + 1} and ${Number(b[1]) + 1}`
        : `${pieceName(m[1])} and ${pieceName(m[2])}`;
      return `${who} overlap by ${mm3(m[3])}`;
    }
    if ((m = text.match(/^(\S+) pokes out of the envelope by ([\d.]+) mm3$/)))
      return `${pieceName(m[1])} pokes out of ${box} by ${mm3(m[2])}`;
    if ((m = text.match(/^(\S+) is (-?[\d.]+) mm from an envelope face \(margin ([\d.]+) mm\)$/)))
      return `${pieceName(m[1])} is ${fmt(Math.max(0, Number(m[2])))} mm from the edge of ${box} (needs ${m[3]} mm)`;
    return text.replace(/\b\w+#\d+\b/g, pieceName);
  }
  /** part warnings count layers from 0; the inspector counts them from 1 */
  const describeWarning = (w: string) =>
    w.replace(/\blayer (\d+)\b/, (_, n) => `Layer ${Number(n) + 1}`);
  const issueCount = (id: string) =>
    (run?.issueRefs.filter((refs) => refs.some((r) => r.partId === id)).length ?? 0) +
    (run?.parts.find((p) => p.id === id)?.warnings.length ?? 0);

  const sel = $derived(editor.selected);
  const part = $derived(sel ? visible.find((p) => p.id === sel.partId) : undefined);
  const edit = $derived(part ? editor.edit(part.id) : {});
  const instances = $derived(part ? editor.instances(part) : []);
  const piece = $derived(part && sel ? instances[sel.instance ?? 0] : undefined);
  const shapeLocked = $derived(part ? editor.toolsBusy(part.id) : false);
  /** removing the last piece removes the part, which its running tool agent still needs */
  const deleteLocked = $derived(shapeLocked && instances.length === 1);
  /** size as shown: the checked size, stretched by any scale edit still being checked */
  const size = $derived.by(() => {
    if (!part) return [0, 0, 0];
    const want = wantScale(part.id);
    return part.stats.size.map((v, k) => (v * clampScale(want[k])) / part.scale[k]);
  });

  const TOOLS: { id: DragTool; label: string; icon: string; key: string }[] = [
    { id: 'move', label: 'Move', icon: 'icon-[hugeicons--move]', key: 'M' },
    { id: 'turn', label: 'Turn', icon: 'icon-[hugeicons--rotate-clockwise]', key: 'T' },
    { id: 'lift', label: 'Lift', icon: 'icon-[hugeicons--arrow-up-down]', key: 'L' }
  ];

  /** A turn in the slider's range (-180..180]: 200° shows and edits as -160°, the same pose. */
  const inRange = (deg: number) => {
    const d = (((deg % 360) + 360) % 360) - 360;
    return d <= -180 ? d + 360 : d;
  };

  let keepProportions = $state(true);

  function setSize(axis: number, value: number) {
    if (!part || !(value > 0)) return;
    const want = wantScale(part.id).map(clampScale);
    const base = part.stats.size[axis] / part.scale[axis];
    const s = clampScale(value / base);
    const next = keepProportions
      ? want.map((w) => clampScale((w * s) / want[axis]))
      : want.map((w, k) => (k === axis ? s : w));
    const id = part.id;
    editor.editPart(id, (e) => ({
      ...e,
      scale: next.every((v) => Math.abs(v - 1) < 1e-4)
        ? undefined
        : (next as [number, number, number])
    }));
  }

  function setPlacement(change: Partial<Instance>) {
    if (!sel || !piece) return;
    editor.setInstance(sel, { ...piece, ...change });
  }

  function rest() {
    if (!sel || !piece || !viewport || !run) return;
    const env = run.parts.find((p) => p.envelope && !editor.edit(p.id).removed);
    const floor = env ? env.stats.bounds.min[2] + editor.instances(env)[0].z + 4 : 0;
    const z = viewport.restZ(pieceKey(sel), floor);
    if (z != null && Math.abs(z - piece.z) > 0.01) setPlacement({ z });
  }

  function layerHeight(p: PartResult, i: number) {
    return p.layers[i].height;
  }

  function setLayerHeight(i: number, shown: number) {
    if (!part || !(shown > 0)) return;
    const sz = clampScale(wantScale(part.id)[2]);
    const height = Math.round((shown / sz) * 100) / 100;
    editor.editPart(part.id, (e) => ({
      ...e,
      layers: { ...e.layers, [i]: { ...e.layers?.[i], height } }
    }));
  }

  function setContours(i: number, contours: [number, number][][]) {
    if (!part) return;
    editor.editPart(part.id, (e) => ({
      ...e,
      layers: { ...e.layers, [i]: { ...e.layers?.[i], contours } }
    }));
  }

  function resetContours(i: number) {
    if (!part) return;
    editor.editPart(part.id, (e) => {
      const { contours: _c, ...rest } = e.layers?.[i] ?? {};
      void _c;
      const layers = { ...e.layers, [i]: rest };
      if (!Object.keys(rest).length) delete layers[i];
      return { ...e, layers: Object.keys(layers).length ? layers : undefined };
    });
  }

  const contoursOf = (p: PartResult, i: number) =>
    editor.edit(p.id).layers?.[i]?.contours ?? p.layers[i].contours;

  function select(ref: PieceRef | null) {
    if (ref?.partId !== editor.selected?.partId) editor.outlineLayer = null;
    turning = null;
    editor.selected = ref;
  }

  const canAsk = (id: string) =>
    !!requests[id]?.trim() && !editor.aiBusy && !editor.toolsBusy(id) && !editor.error;

  async function ask(id: string) {
    if (!canAsk(id)) return;
    await editor.askAI(id, requests[id]);
    if (editor.ai.status === 'done' && editor.aiPart === id) requests[id] = '';
  }

  function cancel() {
    if (editor.dirty && !confirm('Discard your changes to the dish?')) return;
    editor.stopAI();
    editor.close();
  }

  function keydown(e: KeyboardEvent) {
    if (!editor.open || editor.aiBusy) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      editor.redo();
    } else if (mod && e.key.toLowerCase() === 'd' && sel) {
      e.preventDefault();
      editor.duplicate(sel);
    } else if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      sel &&
      !deleteLocked &&
      // a focused control (a problem link, a button) is not the piece: the key is not for it
      !t.closest('button, a[href], summary, [role="button"]')
    ) {
      e.preventDefault();
      editor.remove(sel);
    } else if (!mod && !e.altKey) {
      const tool = TOOLS.find((x) => x.key === e.key.toUpperCase());
      if (tool) editor.tool = tool.id;
    }
  }

  const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
  const num = (e: Event) => Number((e.currentTarget as HTMLInputElement).value);
</script>

<svelte:window onkeydown={keydown} />

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(e) => {
    e.preventDefault();
    cancel();
  }}
  onclose={() => {
    // The browser may force-close the dialog (a repeated Escape) without asking.
    // Unsaved changes are only discarded on a yes, so bring the editor back.
    if (!editor.open) return;
    if (!editor.dirty) return editor.close();
    setTimeout(() => editor.open && !dialog.open && dialog.showModal());
  }}
>
  <div class="modal-box flex h-[92vh] w-[96vw] max-w-[96rem] flex-col gap-4 p-4">
    <header class="flex flex-wrap items-center gap-2">
      <h3 class="mr-2 text-lg font-semibold">Edit dish</h3>
      <div class="join" role="radiogroup" aria-label="Drag to">
        {#each TOOLS as t (t.id)}
          <input
            class="btn join-item btn-sm"
            type="radio"
            name="drag-tool"
            aria-label={t.label}
            title={`${t.label} (${t.key})`}
            value={t.id}
            bind:group={editor.tool}
          />
        {/each}
      </div>
      <div class="join">
        <button
          class="btn join-item btn-square btn-ghost btn-sm"
          title={`Undo (${shortcut('Z')})`}
          aria-label="Undo"
          disabled={!editor.canUndo || editor.aiBusy}
          onclick={() => editor.undo()}
        >
          <span class="icon-[hugeicons--undo-02] text-base" aria-hidden="true"></span>
        </button>
        <button
          class="btn join-item btn-square btn-ghost btn-sm"
          title={`Redo (${shortcut('Z', { shift: true })})`}
          aria-label="Redo"
          disabled={!editor.canRedo || editor.aiBusy}
          onclick={() => editor.redo()}
        >
          <span class="icon-[hugeicons--redo-02] text-base" aria-hidden="true"></span>
        </button>
      </div>
      <button
        class="btn btn-square btn-ghost btn-sm"
        title="Fit view"
        aria-label="Fit view"
        onclick={() => viewport?.fit()}
      >
        <span class="icon-[hugeicons--center-focus] text-base" aria-hidden="true"></span>
      </button>
      {#if editor.aiBusy && aiPart}
        <!-- everything is locked while the AI works: say why, wherever the chef is looking -->
        <span class="flex min-w-0 items-center gap-1 text-xs text-base-content/60">
          <span class="loading loading-xs loading-dots" aria-hidden="true"></span>
          <span class="shrink-0">AI is changing</span>
          <button
            class="link truncate link-hover"
            onclick={() => select({ partId: aiPart.id, instance: 0 })}
          >
            {nameOf(aiPart)}
          </button>
        </span>
      {:else if run}
        <!-- A re-check usually takes ~300 ms: the last verdict holds still, and only a slow
           check (over 500 ms) dims it and shows the spinner. -->
        <span
          class={[
            'text-xs transition-opacity duration-150',
            run.issues.length ? 'text-warning' : 'text-success',
            editor.checking && 'opacity-50 delay-500'
          ]}
          title="Makeability check"
        >
          {run.issues.length
            ? `${run.issues.length} issue${run.issues.length > 1 ? 's' : ''}`
            : 'Makeable'}
        </span>
      {/if}
      {#if editor.checking && !editor.aiBusy}
        <span
          class="loading loading-xs loading-spinner text-base-content/60 transition-opacity delay-500 duration-150 starting:opacity-0"
          aria-label="Checking"
        ></span>
      {/if}
      <div class="ml-auto flex gap-2">
        <button class="btn btn-ghost btn-sm" onclick={cancel}>Cancel</button>
        <button
          class="btn min-w-28 btn-primary btn-sm"
          disabled={!!editor.error || editor.aiBusy}
          onclick={() => editor.save()}
        >
          {editor.dirty ? 'Save changes' : 'Done'}
        </button>
      </div>
    </header>

    <div class="grid min-h-0 flex-1 grid-cols-[13rem_1fr_22rem] gap-4">
      <!-- parts -->
      <ul class="menu w-full flex-nowrap overflow-y-auto p-0">
        {#each visible as p (p.id)}
          {@const n = editor.instances(p).length}
          {@const issues = issueCount(p.id)}
          <li class="w-full flex-nowrap">
            <button
              class={[
                'flex w-full min-w-0 items-center gap-2',
                sel?.partId === p.id && 'bg-primary/10 text-primary',
                editor.hovered?.partId === p.id && sel?.partId !== p.id && 'bg-base-200'
              ]}
              onclick={() => select({ partId: p.id, instance: 0 })}
              onmouseenter={() => (editor.hovered = { partId: p.id })}
              onmouseleave={() => (editor.hovered = null)}
            >
              <span
                class="size-4 shrink-0 rounded-full border border-base-content/20"
                style:background={editor.edit(p.id).color ?? p.color}
              ></span>
              <span class="min-w-0 flex-1 truncate" title={nameOf(p)}>{nameOf(p)}</span>
              {#if n > 1}<span class="text-xs text-base-content/60">×{n}</span>{/if}
              {#if editor.draft.patches[p.id]}
                <span class="badge badge-ghost badge-sm" title="Redesigned by AI">AI</span>
              {/if}
              {#if issues}
                <span class="flex items-center gap-1 text-xs" title="Issues">
                  <span class="icon-[hugeicons--alert-02]" aria-hidden="true"></span>{issues}
                </span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>

      <!-- viewport; problems float on it, so the view does not jump when they come and go -->
      <div class="relative flex min-h-0 flex-col">
        {#if editor.open}
          <EditViewport
            bind:this={viewport}
            {pieces}
            selected={sel ? pieceKey(sel) : null}
            hovered={editor.hovered?.partId ?? null}
            {flagged}
            {focused}
            tool={editor.tool}
            onpick={select}
            onhover={(r) => (editor.hovered = r)}
            onplace={(ref, p) => editor.setInstance(ref, p)}
            locked={editor.aiBusy}
            class="min-h-0 w-full flex-1"
          />
        {/if}
        {#if editor.error}
          <div
            role="alert"
            class="absolute inset-x-2 bottom-2 alert alert-soft text-xs alert-error shadow-sm"
          >
            <span class="icon-[hugeicons--alert-circle] text-base" aria-hidden="true"></span>
            <span>This change cannot be built: {editor.error}. Undo it or change it back.</span>
          </div>
        {:else if run?.issues.length}
          <div
            role="status"
            class="absolute bottom-2 left-2 alert max-w-md items-start alert-soft py-2 text-xs alert-warning shadow-sm"
          >
            <span class="icon-[hugeicons--alert-02] text-base" aria-hidden="true"></span>
            <ul class="max-h-32 overflow-y-auto" aria-label="Makeability issues">
              {#each run.issues as issue, i (issue)}
                {@const refs = run.issueRefs[i] ?? []}
                <li>
                  <button
                    class="link text-left link-hover"
                    disabled={!refs.length}
                    onclick={() => select(refs[0])}
                    onmouseenter={() => (focusedIssue = i)}
                    onmouseleave={() => (focusedIssue = null)}
                    onfocus={() => (focusedIssue = i)}
                    onblur={() => (focusedIssue = null)}
                  >
                    {describe(issue)}
                  </button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>

      <!-- properties -->
      <aside class="flex min-h-0 flex-col gap-4 overflow-y-auto p-1 text-sm">
        {#if part && sel && piece}
          {@const id = part.id}
          <!-- locked while the AI rewrites the dish: its result replaces the draft -->
          <fieldset class="contents" disabled={editor.aiBusy}>
            <section class="flex flex-col gap-2">
              <div class="flex items-center gap-2">
                <input
                  type="color"
                  class="size-8 shrink-0 cursor-pointer rounded-field border border-base-content/20"
                  value={edit.color ?? part.color}
                  aria-label="Colour"
                  onchange={(e) => {
                    const color = e.currentTarget.value;
                    editor.editPart(id, (x) => ({ ...x, color }));
                  }}
                />
                <input
                  class="input flex-1 font-medium input-sm"
                  value={edit.name ?? part.name}
                  aria-label="Name"
                  onchange={(e) => {
                    const name = e.currentTarget.value.trim();
                    if (name) editor.editPart(id, (x) => ({ ...x, name }));
                  }}
                />
              </div>
              <label class="input w-full input-sm">
                <span class="label">Material</span>
                <input
                  value={edit.material ?? part.material}
                  onchange={(e) => {
                    const material = e.currentTarget.value.trim();
                    editor.editPart(id, (x) => ({ ...x, material }));
                  }}
                />
              </label>
              {#each part.warnings as w (w)}
                <p class="text-xs text-warning">{describeWarning(w)}</p>
              {/each}
            </section>

            <section class="flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <h4 class="font-medium">Size</h4>
                <label class="label text-xs">
                  <input
                    type="checkbox"
                    class="checkbox checkbox-xs"
                    bind:checked={keepProportions}
                  />
                  Keep proportions
                </label>
              </div>
              <div class="grid grid-cols-3 gap-2">
                {#each ['Width', 'Depth', 'Height'] as axis, k (axis)}
                  <label class="input px-2 input-sm">
                    <span class="label text-xs">{axis[0]}</span>
                    <input
                      type="number"
                      min="1"
                      step="0.5"
                      value={fmt(size[k])}
                      disabled={shapeLocked}
                      aria-label={`${axis} (mm)`}
                      onchange={(e) => setSize(k, num(e))}
                    />
                  </label>
                {/each}
              </div>
              {#if shapeLocked}
                <p class="text-xs text-base-content/60">
                  Its tools are being designed. Shape changes unlock when they finish.
                </p>
              {/if}
            </section>

            {#if part.kind === 'layers'}
              <section class="flex flex-col gap-2">
                <h4 class="font-medium">Layers</h4>
                {#each part.layers.keys() as i (i)}
                  <div class="flex items-center gap-2">
                    <span class="w-14 text-xs text-base-content/60">Layer {i + 1}</span>
                    <label class="input flex-1 px-2 input-sm">
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={fmt(layerHeight(part, i))}
                        disabled={shapeLocked}
                        aria-label={`Layer ${i + 1} thickness (mm)`}
                        onchange={(e) => setLayerHeight(i, num(e))}
                      />
                      <span class="label text-xs">mm</span>
                    </label>
                    <button
                      class={['btn btn-sm', editor.outlineLayer === i ? 'btn-active' : 'btn-ghost']}
                      disabled={shapeLocked}
                      aria-pressed={editor.outlineLayer === i}
                      onclick={() => (editor.outlineLayer = editor.outlineLayer === i ? null : i)}
                    >
                      Reshape
                    </button>
                  </div>
                  {#if editor.outlineLayer === i && !shapeLocked}
                    <OutlineEditor
                      contours={contoursOf(part, i)}
                      ghosts={part.layers
                        .map((_, j) => j)
                        .filter((j) => j !== i)
                        .map((j) => contoursOf(part, j))}
                      scale={[clampScale(wantScale(id)[0]), clampScale(wantScale(id)[1])]}
                      color={edit.color ?? part.color}
                      onchange={(c) => setContours(i, c)}
                    />
                    {#if edit.layers?.[i]?.contours}
                      <button
                        class="btn self-start btn-ghost btn-xs"
                        onclick={() => resetContours(i)}
                      >
                        Restore original outline
                      </button>
                    {/if}
                  {/if}
                {/each}
              </section>
            {/if}

            <section class="flex flex-col gap-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                {#if instances.length > 1}
                  <h4 class="font-medium whitespace-nowrap">
                    Piece {(sel.instance ?? 0) + 1}
                    <span class="font-normal text-base-content/60">of {instances.length}</span>
                  </h4>
                  <div class="flex flex-wrap gap-1" role="radiogroup" aria-label="Piece">
                    {#each instances.keys() as k (k)}
                      <input
                        class="btn btn-xs"
                        type="radio"
                        name="piece"
                        aria-label={`${k + 1}`}
                        checked={k === (sel.instance ?? 0)}
                        onchange={() => select({ partId: id, instance: k })}
                      />
                    {/each}
                  </div>
                {:else}
                  <h4 class="font-medium">Position</h4>
                {/if}
              </div>
              <div class="grid grid-cols-3 gap-2">
                {#each [['x', 'X'], ['y', 'Y'], ['z', 'Lift']] as const as [k, label] (k)}
                  <label class="input px-2 input-sm">
                    <span class="label text-xs">{label}</span>
                    <input
                      type="number"
                      step="0.5"
                      value={fmt(piece[k])}
                      aria-label={`${label} (mm)`}
                      onchange={(e) => setPlacement({ [k]: num(e) })}
                    />
                  </label>
                {/each}
              </div>
              <div class="flex items-center gap-2">
                <span class="w-14 text-xs text-base-content/60">Turn</span>
                <!-- no fill: 0° sits in the middle of this slider -->
                <input
                  type="range"
                  class="range flex-1 [--range-fill:0] range-xs"
                  min="-180"
                  max="180"
                  step="5"
                  value={turning ?? inRange(piece.rotZ)}
                  aria-label="Turn (degrees)"
                  oninput={(e) => (turning = num(e))}
                  onchange={(e) => {
                    turning = null;
                    setPlacement({ rotZ: num(e) });
                  }}
                />
                <span class="w-10 text-right text-xs tabular-nums">
                  {fmt(turning ?? inRange(piece.rotZ))}°
                </span>
              </div>
              <!-- the envelope holds the dish: it does not rest on it, stand up or come twice -->
              {#if !part.envelope}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="btn btn-sm"
                    onclick={rest}
                    title="Lower it onto what is underneath"
                  >
                    <span class="icon-[hugeicons--download-04] text-base" aria-hidden="true"></span>
                    Rest on surface
                  </button>
                  <label class="label text-xs">
                    <input
                      type="checkbox"
                      class="toggle toggle-xs"
                      checked={piece.rotX === 90}
                      onchange={(e) => setPlacement({ rotX: e.currentTarget.checked ? 90 : 0 })}
                    />
                    Stand upright
                  </label>
                </div>
              {/if}
              {#if !part.envelope || instances.length > 1}
                <div class="flex gap-2">
                  {#if !part.envelope}
                    <button
                      class="btn flex-1 btn-sm"
                      onclick={() => editor.duplicate(sel)}
                      title={shortcut('D')}
                    >
                      <span class="icon-[hugeicons--copy-01] text-base" aria-hidden="true"></span>
                      Duplicate
                    </button>
                  {/if}
                  <!-- with one piece this is "Remove part" below -->
                  {#if instances.length > 1}
                    <button
                      class="btn flex-1 btn-sm"
                      onclick={() => editor.remove(sel)}
                      title="Delete"
                    >
                      <span class="icon-[hugeicons--delete-02] text-base" aria-hidden="true"></span>
                      Remove piece
                    </button>
                  {/if}
                </div>
              {/if}
            </section>
          </fieldset>

          <section class="flex flex-col gap-2">
            <h4 class="font-medium">Ask AI to change this part</h4>
            <textarea
              class="textarea w-full textarea-sm"
              rows="3"
              placeholder={editor.aiBusy && editor.aiPart !== id && aiPart
                ? `Available when the AI has finished ${nameOf(aiPart)}`
                : 'e.g. make the peaks sharper, add a second ridge'}
              value={requests[id] ?? ''}
              oninput={(e) => (requests[id] = e.currentTarget.value)}
              onkeydown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  ask(id);
                }
              }}
              aria-label={`Ask AI to change ${nameOf(part)}`}
              disabled={editor.aiBusy}></textarea>
            {#if editor.aiBusy && editor.aiPart === id}
              <button class="btn btn-sm" onclick={() => editor.stopAI()}>Stop</button>
            {:else}
              <button
                class="btn btn-primary btn-sm"
                disabled={!canAsk(id)}
                title={`Change with AI (${shortcut('Enter')})`}
                onclick={() => ask(id)}
              >
                <span class="icon-[hugeicons--ai-magic] text-base" aria-hidden="true"></span>
                Change with AI
              </button>
            {/if}
            {#if editor.aiPart === id && editor.ai.status !== 'idle'}
              <AgentLog agent={editor.ai} runLabel="Patch run" codeLabel="Patch" />
            {/if}
          </section>

          <section class="mt-auto flex gap-2">
            <button
              class="btn flex-1 btn-ghost btn-sm"
              disabled={!editor.draft.edits[id] || editor.aiBusy}
              onclick={() => editor.resetPart(id)}
            >
              Undo all hand edits
            </button>
            <!-- red only while it can act: a disabled button keeps daisyUI's disabled look -->
            <button
              class={[
                'btn flex-1 btn-ghost btn-sm',
                !(shapeLocked || editor.aiBusy) && 'text-error'
              ]}
              disabled={shapeLocked || editor.aiBusy}
              title={shapeLocked ? 'Its tools are being designed' : undefined}
              onclick={() => editor.removePart(id)}
            >
              Remove part
            </button>
          </section>
        {:else}
          <p class="text-base-content/60">
            Click a part to edit it, then drag it in the view to {editor.tool === 'move'
              ? 'move it on the plate'
              : editor.tool === 'turn'
                ? 'turn it'
                : 'lift or lower it'}.
          </p>
        {/if}
      </aside>
    </div>
  </div>
</dialog>
