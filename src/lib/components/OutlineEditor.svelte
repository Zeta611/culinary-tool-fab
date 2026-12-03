<script lang="ts" module>
  import type { Pt } from '#lib/fab/types.ts';

  /** Even spacing along each closed contour, so a soft drag bends it smoothly. */
  function resample(contour: Pt[]): Pt[] {
    const n = contour.length;
    let perimeter = 0;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = contour[i];
      const [bx, by] = contour[(i + 1) % n];
      perimeter += Math.hypot(bx - ax, by - ay);
    }
    const step = Math.min(2, Math.max(0.4, perimeter / 240));
    const out: Pt[] = [];
    let carry = 0;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = contour[i];
      const [bx, by] = contour[(i + 1) % n];
      const len = Math.hypot(bx - ax, by - ay);
      let t = carry;
      while (t < len) {
        out.push([ax + ((bx - ax) * t) / len, ay + ((by - ay) * t) / len]);
        t += step;
      }
      carry = t - len;
    }
    return out.length >= 3 ? out : contour;
  }

  /** A few rounds of neighbour averaging: irons out kinks and dents. */
  function smooth(contour: Pt[], rounds = 4): Pt[] {
    let p = contour;
    for (let k = 0; k < rounds; k++) {
      p = p.map(([x, y], i) => {
        const [ax, ay] = p[(i - 1 + p.length) % p.length];
        const [bx, by] = p[(i + 1) % p.length];
        return [x * 0.5 + (ax + bx) * 0.25, y * 0.5 + (ay + by) * 0.25];
      });
    }
    return p;
  }
</script>

<script lang="ts">
  let {
    contours,
    ghosts = [],
    scale,
    color,
    onchange
  }: {
    /** the layer outline, part-local mm before scale */
    contours: Pt[][];
    /** the part's other layers, drawn faintly */
    ghosts?: Pt[][][];
    scale: [number, number];
    color: string;
    onchange: (contours: Pt[][]) => void;
  } = $props();

  /** the outline while a drag is in progress */
  let work: Pt[][] | null = $state.raw(null);
  let pointer: [number, number] | null = $state(null);
  let svg: SVGSVGElement;

  const [sx, sy] = $derived(scale);
  const shown = (c: Pt[]) => c.map(([x, y]) => [x * sx, y * sy] as Pt);

  // Frame: bounds of the props (not the drag), so the view holds still while dragging.
  const frame = $derived.by(() => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const c of [...contours, ...ghosts.flat()])
      for (const [x, y] of shown(c)) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    if (!Number.isFinite(x0)) [x0, y0, x1, y1] = [-10, -10, 10, 10];
    const size = Math.max(x1 - x0, y1 - y0);
    const pad = Math.max(4, size * 0.18);
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad, w: x1 - x0, h: y1 - y0, size };
  });

  /** brush radius in mm; follows the outline size until the chef picks one */
  let chosenBrush: number | null = $state(null);
  const brush = $derived(chosenBrush ?? Math.round(Math.max(2, frame.size * 0.2)));

  const sampled = $derived(contours.map(resample));
  /** the brush would catch the outline here: a press will bend it */
  const reach = $derived(
    work !== null ||
      (pointer !== null &&
        sampled.some((c) =>
          c.some(([x, y]) => Math.hypot(x * sx - pointer![0], y * sy - pointer![1]) < brush)
        ))
  );

  const path = (cs: Pt[][]) =>
    cs
      .map(
        (c) =>
          'M' +
          shown(c)
            .map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`)
            .join('L') +
          'Z'
      )
      .join(' ');

  const gridLines = $derived.by(() => {
    const lines: number[] = [];
    for (let v = Math.ceil(frame.x0 / 10) * 10; v <= frame.x1; v += 10) lines.push(v);
    return {
      xs: lines,
      ys: Array.from(
        { length: Math.floor(frame.y1 / 10) - Math.ceil(frame.y0 / 10) + 1 },
        (_, i) => (Math.ceil(frame.y0 / 10) + i) * 10
      )
    };
  });

  /** pointer in shown mm (y up) */
  function at(e: PointerEvent): [number, number] {
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(svg.getScreenCTM()!.inverse());
    return [q.x, -q.y];
  }

  let drag: { start: [number, number]; base: Pt[][]; weights: number[][] } | null = null;

  function pointerdown(e: PointerEvent) {
    if (e.button !== 0) return;
    const p0 = at(e);
    const base = sampled;
    let any = false;
    const weights = base.map((c) =>
      c.map(([x, y]) => {
        const d = Math.hypot(x * sx - p0[0], y * sy - p0[1]);
        if (d >= brush) return 0;
        any = true;
        return (1 - (d / brush) ** 2) ** 2;
      })
    );
    if (!any) return;
    drag = { start: p0, base, weights };
    work = base;
    svg.setPointerCapture(e.pointerId);
  }

  function pointermove(e: PointerEvent) {
    pointer = at(e);
    if (!drag) return;
    const d = drag;
    const dx = (pointer[0] - d.start[0]) / sx;
    const dy = (pointer[1] - d.start[1]) / sy;
    work = d.base.map((c, i) =>
      c.map(([x, y], j) => [x + dx * d.weights[i][j], y + dy * d.weights[i][j]] as Pt)
    );
  }

  function pointerup(e: PointerEvent) {
    if (!drag) return;
    drag = null;
    svg.releasePointerCapture(e.pointerId);
    const next = work;
    work = null;
    if (next) onchange(next);
  }
</script>

<div class="flex flex-col gap-2">
  <svg
    bind:this={svg}
    viewBox={`${frame.x0} ${-frame.y1} ${frame.x1 - frame.x0} ${frame.y1 - frame.y0}`}
    class={[
      'aspect-square w-full touch-none rounded-box bg-base-200',
      work ? 'cursor-grabbing' : reach && 'cursor-grab'
    ]}
    role="application"
    aria-label="Outline editor: drag the outline to reshape it"
    onpointerdown={pointerdown}
    onpointermove={pointermove}
    onpointerup={pointerup}
    onpointerleave={() => !drag && (pointer = null)}
  >
    <g stroke="currentColor" class="text-base-content/10" stroke-width={frame.size / 400}>
      {#each gridLines.xs as x (x)}
        <line x1={x} x2={x} y1={-frame.y1} y2={-frame.y0} />
      {/each}
      {#each gridLines.ys as y (y)}
        <line x1={frame.x0} x2={frame.x1} y1={-y} y2={-y} />
      {/each}
    </g>
    {#each ghosts as g, i (i)}
      <path
        d={path(g)}
        fill="none"
        stroke="currentColor"
        class="text-base-content/25"
        stroke-width={frame.size / 250}
        stroke-dasharray={`${frame.size / 80} ${frame.size / 120}`}
      />
    {/each}
    <path
      d={path(work ?? contours)}
      fill={color}
      fill-opacity="0.75"
      fill-rule="nonzero"
      stroke="currentColor"
      class="text-base-content"
      stroke-width={frame.size / 200}
    />
    {#if pointer}
      <circle
        cx={pointer[0]}
        cy={-pointer[1]}
        r={brush}
        fill="none"
        stroke="currentColor"
        class={reach ? 'text-primary' : 'text-base-content/25'}
        stroke-width={frame.size / 250}
      />
    {/if}
  </svg>

  <div class="flex items-center gap-2 text-xs">
    <span class="w-14 text-base-content/60">Brush</span>
    <input
      type="range"
      class="range flex-1 range-xs"
      min="1"
      max={Math.max(4, Math.round(frame.size * 0.6))}
      value={brush}
      oninput={(e) => (chosenBrush = Number(e.currentTarget.value))}
      aria-label="Brush size (mm)"
    />
    <span class="w-12 text-right tabular-nums">{brush} mm</span>
  </div>
  <div class="flex items-center gap-2 text-xs">
    <span class="text-base-content/60">{frame.w.toFixed(1)} × {frame.h.toFixed(1)} mm</span>
    <button
      class="btn ml-auto btn-ghost btn-xs"
      onclick={() => onchange(contours.map((c) => smooth(resample(c))))}
    >
      Smooth
    </button>
  </div>
</div>
