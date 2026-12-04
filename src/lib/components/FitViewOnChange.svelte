<script lang="ts" module>
  import type { FitViewOptions } from '@xyflow/svelte';

  /**
   * Room kept around the dish, in pixels: the left clears the zoom controls, the bottom
   * the stage strip. The page's first fit uses it too.
   */
  export const FIT_PADDING: FitViewOptions['padding'] = {
    top: 40,
    right: 40,
    bottom: 112,
    left: 72
  };

  /** Duration of a canvas re-fit; reduced motion jumps instead. */
  const MOVE_MS = 500;

  /**
   * A critically damped spring (damping ratio 1, response 0.4 s): it leaves at rest,
   * covers ~80% of the way in 200 ms and settles without overshoot, landing exactly on 1.
   */
  function moveSpring(u: number) {
    const w = ((2 * Math.PI) / 0.4) * (MOVE_MS / 1000);
    const at = (t: number) => 1 - (1 + w * t) * Math.exp(-w * t);
    return at(u) / at(1);
  }
</script>

<script lang="ts">
  import { useSvelteFlow } from '@xyflow/svelte';
  import { untrack } from 'svelte';
  import { prefersReducedMotion } from 'svelte/motion';

  /**
   * Re-fit the viewport once whenever `key` changes; the first fit is SvelteFlow's own.
   * fitView waits until the new nodes are measured, so no timers are needed.
   */
  let { key }: { key: string } = $props();

  const { fitView } = useSvelteFlow();

  let mounted = false;
  $effect(() => {
    void key;
    if (!mounted) return void (mounted = true);
    // untracked: fitView reads and rewrites the flow's nodes
    untrack(
      () =>
        void fitView(
          prefersReducedMotion.current
            ? { padding: FIT_PADDING }
            : { padding: FIT_PADDING, duration: MOVE_MS, ease: moveSpring, interpolate: 'linear' }
        )
    );
  });
</script>
