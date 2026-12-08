<script lang="ts">
  import '@xyflow/svelte/dist/style.css';

  import {
    Background,
    BackgroundVariant,
    Controls,
    type Edge,
    Panel,
    Position,
    SvelteFlow
  } from '@xyflow/svelte';
  import { untrack } from 'svelte';

  import AddInputNode from '#lib/components/AddInputNode.svelte';
  import DishEditor from '#lib/components/DishEditor.svelte';
  import FitViewOnChange, { FIT_PADDING } from '#lib/components/FitViewOnChange.svelte';
  import ImageInputNode from '#lib/components/ImageInputNode.svelte';
  import ImagePreviewNode from '#lib/components/ImagePreviewNode.svelte';
  import PartNode from '#lib/components/PartNode.svelte';
  import PartsNode from '#lib/components/PartsNode.svelte';
  import PartToolsNode from '#lib/components/PartToolsNode.svelte';
  import PlaceholderNode from '#lib/components/PlaceholderNode.svelte';
  import PrototypeNode from '#lib/components/PrototypeNode.svelte';
  import TextInputNode from '#lib/components/TextInputNode.svelte';
  import { hasInputs, isGeneratingImagePreview, store } from '#lib/core.svelte.ts';
  import { editor } from '#lib/fab/editor.svelte.ts';
  import {
    acceptPartsScript,
    buildToolsFromSpecs,
    fab,
    fabResults,
    runPartsAgent
  } from '#lib/fab/fab.svelte.ts';
  import { setGraphContext } from '#lib/graph-context.ts';

  const nodeTypes = {
    imageInputNode: ImageInputNode,
    textInputNode: TextInputNode,
    addInputNode: AddInputNode,
    imagePreviewNode: ImagePreviewNode,
    placeholderNode: PlaceholderNode,
    partsNode: PartsNode,
    partNode: PartNode,
    partToolsNode: PartToolsNode,
    prototypeNode: PrototypeNode
  };

  const STEPS = [
    'Inspirations',
    'Image Preview',
    'Tangible Parts',
    'Tool Design',
    'Culinary Prototype'
  ];
  /** a step is done when its result exists; the current step is the one after the last done */
  const done = $derived([
    hasInputs(),
    store.imagePreview !== null,
    fabResults.accepted !== null,
    !!fabResults.accepted?.every((p) => fabResults.tools(p.id)),
    fabResults.prototype !== null && !fab.prototypeStale
  ]);
  const current = $derived(done.findLastIndex(Boolean) + 1);

  const GAP_X = 400;
  const GAP_Y = 300;
  /** vertical spacing of the per-part columns */
  const PART_GAP_Y = 200;

  let nodes = $state.raw([
    ...store.imageInputs.entries().map(([id], i) => ({
      id,
      type: 'imageInputNode',
      position: { x: 0, y: i * GAP_Y },
      sourcePosition: Position.Right,
      data: {}
    })),
    ...store.textInputs.entries().map(([id], i) => ({
      id,
      type: 'textInputNode',
      position: { x: 0, y: (store.imageInputs.size + i) * GAP_Y },
      sourcePosition: Position.Right,
      data: {}
    })),
    {
      id: 'add-input',
      type: 'addInputNode',
      deletable: false,
      position: { x: 0, y: (store.imageInputs.size + store.textInputs.size) * GAP_Y },
      sourcePosition: Position.Right,
      data: {}
    },
    {
      id: 'preview',
      type: 'imagePreviewNode',
      deletable: false,
      position: { x: GAP_X, y: 150 },
      targetPosition: Position.Left,
      sourcePosition: Position.Right,
      data: {}
    },
    {
      id: 'parts',
      type: 'partsNode',
      deletable: false,
      position: { x: 2 * GAP_X, y: 150 },
      targetPosition: Position.Left,
      sourcePosition: Position.Right,
      data: {}
    },
    {
      id: 'prototype',
      type: 'prototypeNode',
      deletable: false,
      position: { x: 5 * GAP_X, y: 150 },
      targetPosition: Position.Left,
      sourcePosition: Position.Right,
      data: {}
    }
  ]);

  let edges: Edge[] = $state.raw([
    { id: 'add-input-preview', source: 'add-input', target: 'preview' },
    { id: 'preview-parts', source: 'preview', target: 'parts' }
  ]);

  // Only the edges into a node whose job is running march; every other edge stays still.
  const working = $derived(
    new Set([
      ...(isGeneratingImagePreview() ? ['preview'] : []),
      ...(fab.parts.status === 'running' ? ['parts'] : []),
      ...Object.entries(fab.tools)
        .filter(([, a]) => a.status === 'running')
        .map(([id]) => `tools:${id}`),
      ...(fab.prototype.status === 'running' ? ['prototype'] : [])
    ])
  );
  $effect(() => {
    const next = edges.map((e) =>
      !!e.animated === working.has(e.target) ? e : { ...e, animated: working.has(e.target) }
    );
    if (next.some((e, i) => e !== edges[i])) edges = next;
  });

  // One part node and one tool node per accepted part; placeholders until then.
  const PLACEHOLDER_ROWS = 3;
  $effect(() => {
    const parts = fabResults.accepted;
    untrack(() => {
      const rows = parts?.map((p) => p.id) ?? [];
      const n = rows.length || PLACEHOLDER_ROWS;
      const y = (i: number) => 150 + (i - (n - 1) / 2) * PART_GAP_Y;
      const column = (i: number, x: number, id: string, type: string, partId?: string) => ({
        id,
        type,
        deletable: false,
        position: { x, y: y(i) },
        targetPosition: Position.Left,
        sourcePosition: Position.Right,
        data: partId ? { partId } : {}
      });
      const fabNode = (id: string) => /^(part|tools|part-ph|tools-ph):/.test(id);
      const ids = rows.length ? rows : Array.from({ length: n }, (_, i) => String(i));
      nodes = [
        ...nodes.filter((nd) => !fabNode(nd.id)),
        ...ids.flatMap((id, i) =>
          rows.length
            ? [
                column(i, 3 * GAP_X, `part:${id}`, 'partNode', id),
                column(i, 4 * GAP_X, `tools:${id}`, 'partToolsNode', id)
              ]
            : [
                column(i, 3 * GAP_X, `part-ph:${id}`, 'placeholderNode'),
                column(i, 4 * GAP_X, `tools-ph:${id}`, 'placeholderNode')
              ]
        )
      ];
      const [part, tools] = rows.length ? ['part', 'tools'] : ['part-ph', 'tools-ph'];
      edges = [
        ...edges.filter((e) => !e.id.startsWith('fab:')),
        ...ids.flatMap((id) => [
          { id: `fab:parts-${id}`, source: 'parts', target: `${part}:${id}` },
          { id: `fab:${id}-tools`, source: `${part}:${id}`, target: `${tools}:${id}` },
          { id: `fab:${id}-prototype`, source: `${tools}:${id}`, target: 'prototype' }
        ])
      ];
    });
  });

  function insertInputNode(id: string, type: 'imageInputNode' | 'textInputNode') {
    const add = nodes.find((n) => n.id === 'add-input')!;
    nodes = [
      ...nodes.map((n) =>
        n === add ? { ...n, position: { ...n.position, y: n.position.y + GAP_Y } } : n
      ),
      {
        id,
        type,
        position: add.position,
        sourcePosition: Position.Right,
        data: {}
      }
    ];
    edges = [...edges, { id: `${id}-preview`, source: id, target: 'preview' }];
    return id;
  }

  // dev-only handle for driving the flow from the console / tests
  if (import.meta.env.DEV)
    Object.assign(globalThis, {
      __culinary: {
        store,
        fab,
        fabResults,
        editor,
        acceptPartsScript,
        buildToolsFromSpecs,
        runPartsAgent
      }
    });

  setGraphContext({
    addImageInput: (image) => insertInputNode(store.addImageInput(image), 'imageInputNode'),
    addTextInput: (text) => insertInputNode(store.addTextInput(text), 'textInputNode')
  });
</script>

<div class="h-screen w-screen">
  <SvelteFlow
    bind:nodes
    bind:edges
    ondelete={({ nodes }) => nodes.forEach((n) => store.removeInput(n.id))}
    {nodeTypes}
    nodeOrigin={[0.5, 0.5]}
    fitView
    fitViewOptions={{ padding: FIT_PADDING }}
    minZoom={0.2}
    proOptions={{ hideAttribution: true }}
    class="motion-reduce:[&_.animated_path]:animate-none!"
  >
    <Background variant={BackgroundVariant.Dots} gap={20} size={1} />

    <!-- w-max: the labels keep one line at any width -->
    <Panel position="bottom-center" class="w-max">
      <ul
        class="steps rounded-box border border-base-content/10 bg-base-200 px-4 py-2 text-xs shadow-sm"
      >
        {#each STEPS as label, i (label)}
          <li
            class={[
              'step',
              i <= current ? 'step-neutral' : 'text-base-content/50',
              i === current && 'font-medium'
            ]}
            aria-current={i === current ? 'step' : undefined}
          >
            {label}
          </li>
        {/each}
      </ul>
    </Panel>
    <Controls position="top-left" showLock={false} />
    <FitViewOnChange key={fabResults.accepted?.map((p) => p.id).join() ?? ''} />
  </SvelteFlow>
</div>

<DishEditor />
