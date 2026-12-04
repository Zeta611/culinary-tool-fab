<script lang="ts">
  import { Handle, type NodeProps, Position } from '@xyflow/svelte';

  import AgentLog from '#lib/components/AgentLog.svelte';
  import ModelViewer from '#lib/components/ModelViewer.svelte';
  import { download, toSTL } from '#lib/fab/export.ts';
  import { canRunTools, fab, fabResults, runToolAgent } from '#lib/fab/fab.svelte.ts';
  import { needsMaster, toolsToObjects } from '#lib/fab/render.ts';

  let { data }: NodeProps = $props();
  const partId = $derived(data.partId as string);
  const part = $derived(fabResults.accepted?.find((p) => p.id === partId));
  const agent = $derived(fab.tools[partId]);
  const result = $derived(fabResults.tools(partId));
  const busy = $derived(agent?.status === 'running' || agent?.status === 'queued');
  const fresh = $derived(!result && (!agent || agent.status === 'idle'));
  const master = $derived(part && result && needsMaster(result.run.tools) ? part : null);
  const objects = $derived(
    result?.run.tools.length ? toolsToObjects(result.run.tools, part) : null
  );
  const caption = $derived(
    result?.run.tools.length
      ? [
          ...new Set(result.run.tools.map((t) => kindLabel(t.kind))),
          ...(master ? ['master'] : [])
        ].join(' · ')
      : ''
  );

  let dialog: HTMLDialogElement;
  /** viewers (one WebGL context each) only live while the dialog is open */
  let open = $state(false);

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return () => node.remove();
  }

  const fmt = (s: number[]) => s.map((v) => v.toFixed(1)).join(' × ');

  const kindLabel = (kind: string) => kind.replace('_', ' ');
  /**
   * The kernel names tools "Cutter: Moss (layer 0)". The kind tag already says "cutter", so
   * the row shows "Moss (layer 1)"; a prefix that says more than the kind (e.g. an
   * encapsulating mould) stays. Display only.
   */
  function toolTitle(name: string, kind: string) {
    const [, prefix, rest] = name.match(/^([^:]+): (.+)$/) ?? [];
    const words = (prefix ?? '')
      .toLowerCase()
      .replaceAll('mould', 'mold')
      .split(/[\s-]+/);
    const said = !!rest && kind.split('_').every((w) => words.includes(w));
    return (said ? rest : name).replace(/\(layer (\d+)\)$/, (_, n) => `(layer ${Number(n) + 1})`);
  }
</script>

{#snippet placeholder(cls: string)}
  <div class={['grid place-items-center bg-base-300 text-base-content/30', cls]}>
    <span class="icon-[hugeicons--wrench-01] text-4xl" aria-hidden="true"></span>
  </div>
{/snippet}

{#snippet generate()}
  <button
    class={['btn w-full btn-sm', fresh && 'btn-primary']}
    disabled={!canRunTools(partId)}
    onclick={() => runToolAgent(partId)}
  >
    {#if busy}
      <span class="loading loading-xs loading-spinner" aria-hidden="true"></span>
      Working…
    {:else}
      <span
        class={[
          fresh ? 'icon-[hugeicons--sparkles]' : 'icon-[hugeicons--ai-auto-rotate]',
          'text-base'
        ]}
        aria-hidden="true"
      ></span>
      {fresh ? 'Generate' : 'Regenerate'}
    {/if}
  </button>
{/snippet}

<div
  class={[
    'card overflow-hidden bg-base-100 shadow-sm card-border in-[.selected]:border-primary in-[.selected]:ring-3 in-[.selected]:ring-primary/20 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary',
    agent?.status === 'error' ? 'border-error/60' : 'border-base-content/20'
  ]}
>
  <button
    class="relative block cursor-pointer outline-hidden"
    title={`Tools for ${part?.name ?? partId}`}
    aria-label={`Open tools for ${part?.name ?? partId}`}
    onclick={() => {
      open = true;
      dialog.showModal();
    }}
  >
    {#if result?.thumb}
      <img src={result.thumb} alt="" class="size-40 object-cover" />
    {:else}
      {@render placeholder('size-40')}
    {/if}
    {#if busy}
      <span
        class="absolute inset-0 grid place-items-center bg-base-100/60 transition-opacity duration-200 starting:opacity-0"
      >
        {#if agent?.status === 'queued'}
          <span class="icon-[hugeicons--hourglass] text-2xl text-base-content/60" title="Queued"
          ></span>
        {:else}
          <span class="loading loading-spinner"></span>
        {/if}
      </span>
    {/if}
    {#if caption}
      <span class="absolute inset-x-0 bottom-0 truncate bg-base-100/80 px-2 py-1 text-left text-xs">
        {caption}
      </span>
    {/if}
  </button>

  <dialog bind:this={dialog} class="modal" onclose={() => (open = false)} {@attach portal}>
    <div
      class={[
        'modal-box flex flex-col gap-4',
        fresh ? 'max-w-lg' : 'max-h-[90vh] w-11/12 max-w-6xl'
      ]}
    >
      <h3 class="pr-8 text-lg font-semibold wrap-anywhere">Tools · {part?.name}</h3>

      {#if fresh}
        {@render placeholder('aspect-[4/3] w-full rounded-box')}
        {@render generate()}
      {:else}
        <div class="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div class="flex min-h-0 flex-col gap-4">
            {#if objects && open}
              <ModelViewer {objects} class="aspect-[4/3] w-full" />
            {:else}
              {@render placeholder('aspect-[4/3] w-full rounded-box')}
            {/if}

            {#if result?.run.issues.length}
              <div role="alert" class="alert alert-soft text-xs alert-warning">
                <ul class="list-disc pl-4 wrap-anywhere">
                  {#each result.run.issues as issue (issue)}<li>{issue}</li>{/each}
                </ul>
              </div>
            {/if}
          </div>

          <div class="flex min-h-0 flex-col gap-4 overflow-y-auto">
            {#if result}
              <ul class="list shrink-0 rounded-box border border-base-content/10">
                {#each result.run.tools as t (t.id)}
                  <li class="list-row items-center py-2">
                    <div class="list-col-grow text-sm">
                      <div class="font-medium">
                        {toolTitle(t.name, t.kind)}
                        <span class="badge badge-ghost badge-sm">{kindLabel(t.kind)}</span>
                      </div>
                      <div class="text-xs text-base-content/60">
                        {fmt(t.stats.size)} mm{t.purpose ? ` · ${t.purpose}` : ''}
                      </div>
                      {#each t.warnings as w (w)}<div class="text-xs text-warning">{w}</div>{/each}
                    </div>
                    <div class="flex gap-1">
                      {#if t.svg}
                        <button
                          class="btn btn-ghost btn-xs"
                          onclick={() =>
                            download(new Blob([t.svg!], { type: 'image/svg+xml' }), `${t.id}.svg`)}
                        >
                          SVG
                        </button>
                      {/if}
                      <button
                        class="btn btn-ghost btn-xs"
                        onclick={() => download(toSTL(t.mesh), `${t.id}.stl`)}
                      >
                        STL
                      </button>
                    </div>
                  </li>
                {/each}
                {#if master}
                  <li class="list-row items-center py-2">
                    <div class="list-col-grow text-sm">
                      <div class="font-medium">
                        {master.name}
                        <span class="badge badge-ghost badge-sm">master</span>
                      </div>
                      <div class="text-xs text-base-content/60">
                        {fmt(master.stats.size)} mm · Print the part itself, seat it in the silicone box
                        and pour silicone around it. The cured silicone is the mould.
                      </div>
                    </div>
                    <button
                      class="btn btn-ghost btn-xs"
                      onclick={() => download(toSTL(master.mesh), `${master.id}_master.stl`)}
                    >
                      STL
                    </button>
                  </li>
                {/if}
              </ul>
            {/if}
            {@render generate()}
            {#if agent}
              <AgentLog
                {agent}
                runLabel="Tools run"
                codeLabel="Tool specs"
                note={fabResults.partsMode === '2.5d' ? '2.5D mode' : ''}
              />
            {/if}
          </div>
        </div>
      {/if}

      <form method="dialog">
        <button
          class="btn absolute top-3 right-3 btn-circle btn-ghost btn-sm"
          aria-label="Close"
          title="Close"
        >
          <span class="icon-[hugeicons--cancel-01] text-lg" aria-hidden="true"></span>
        </button>
      </form>
    </div>
    <form method="dialog" class="modal-backdrop">
      <button>close</button>
    </form>
  </dialog>
</div>
<Handle type="target" position={Position.Left} />
<Handle type="source" position={Position.Right} />
