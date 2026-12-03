# Design Guide

Visual language for Culinary Tool Fab. Read before any UI work.

## Overview

- Surface: full-viewport Svelte Flow canvas.
- Look (designer's choice, keep it): calm neutral canvas, blue accent, bordered card nodes, 20px dot grid, Geist font, system light/dark.
- Implementation: **Tailwind + daisyUI**. The look lives in the daisyUI themes `ctf` / `ctf-dark` in `src/routes/layout.css`.

## Rules

- **Style with daisyUI components and theme colors.** Use `card`, `btn`, `file-input`, `modal`, `steps`, etc., and theme utilities (`bg-base-200`, `text-base-content/50`, `border-primary`). No custom design-token CSS files, no `--ctf-*`-style variables, no one-off hex.
- **Change colors, radii and borders only in the daisyUI theme blocks** in `layout.css`, for both `ctf` and `ctf-dark`.
- **No wrapper components that only add classes** (e.g. a component that just wraps `<input>` or a `<div>` with a class). Write the markup inline. Extract a component only when it carries real behavior or is reused with real logic.
- **No filler text in nodes** (kind headers like "IMAGE"/"STAGE", "Placeholder" captions). Show text only when it carries real data.
- **Stage progress uses daisyUI `steps`** in the recipe below (a `rounded-box`, not a blurred pill).
- The only custom CSS allowed is the `.svelte-flow { --xy-* }` variable mapping in `layout.css` (Svelte Flow has no daisyUI component). Map to daisyUI theme variables.
- Import Svelte Flow's base `@xyflow/svelte/dist/style.css`, not `xy-theme.css` (that theme adds padding and a border around every custom node).

## Recipes

Node card (selection ring via Svelte Flow's `.selected` parent):

```svelte
<div
  class="card overflow-hidden border-base-content/20 bg-base-100 shadow-sm card-border in-[.selected]:border-primary in-[.selected]:ring-3 in-[.selected]:ring-primary/20"
>
  <div class="size-40 bg-base-300"></div>
  <Handle type="target" position={Position.Left} />
  <Handle type="source" position={Position.Right} />
</div>
```

Stage progress:

```svelte
<ul class="steps rounded-box border border-base-content/10 bg-base-200 px-4 py-2 text-xs shadow-sm">
  <li class="step step-neutral">Done</li>
  <li class="step step-neutral font-medium">Current</li>
  <li class="step text-base-content/50">Todo</li>
</ul>
```

Canvas: `<Background variant={BackgroundVariant.Dots} gap={20} size={1} />`.

## System

Every component follows these. When one cannot, change this guide first, then the component; never a one-off.

**Type scale (4 steps).** Title `text-lg font-semibold` (dialog h3). Heading and row title `text-sm font-medium`. Body `text-sm`. Meta (labels, units, captions, hints, counts) `text-xs text-base-content/60`. Controls keep daisyUI sizes. No arbitrary sizes such as `text-[11px]`. Muted text is `/60`; `/50` only for not-yet-reached steps; `/30` only for placeholder glyphs.

**Buttons.** `btn-primary` for the one main action of a surface (the thing the chef came to do there, e.g. Edit dish, Edit, Save), `btn` for secondary actions (including Regenerate and Redesign, which call the model and replace work), `btn-ghost` for tertiary (Cancel, downloads, Load, Script). No `btn-secondary`, no `btn-outline`. Heights: dialogs and editor `btn-sm`; inline row actions `btn-xs`; node faces fill the node.

**Icons on buttons.** An icon names the action, the same icon for the same action everywhere: Generate (first run) uses a create icon, Regenerate uses the rotate icon. A button whose icon would only repeat its label has no icon.

**Inputs.** `input-sm` / `textarea-sm` in dialogs and the editor. The inspiration textarea is a writing surface and keeps the default size.

**Tags.** Metadata and kind tags are `badge badge-ghost badge-sm`, inline after the row title (e.g. a tool's kind, "envelope", "1 layer"). Status over imagery is `badge badge-sm badge-neutral`.

**List row.** `list rounded-box border border-base-content/10` › `list-row items-center py-2` › optional `size-4` colour swatch › `list-col-grow text-sm` (title `font-medium` + tags, meta line `text-xs text-base-content/60`, warnings `text-xs text-warning`) › trailing `btn-ghost btn-xs` actions.

**Containers.** A border is earned by a canvas node card or a group of peer rows (`list`). Wells (viewers, placeholders, collapsibles, agent summary) use `bg-base-200` / `bg-base-300` with no border. Never put a border or fill inside another border; use indentation instead. Dialog panes (the editor's part list and inspector) have no border.

**Selection.** Selected = primary everywhere: node `border-primary ring-3 ring-primary/20`; list item `bg-primary/10 text-primary`; segmented toggles via a checked daisyUI radio `btn`. Keyboard focus is a separate 2px primary outline, shown only on `focus-visible`.

**Elevation.** `shadow-sm` for things that float on the canvas (nodes, the stage strip, hover chips); modals use daisyUI's default. Nothing else gets a shadow. No backdrop blur.

**Spacing.** `gap-1` icon + text, `gap-2` within a group, `gap-4` between groups, sections and columns. Dialogs use the default `modal-box` padding; the editor uses `p-4`.

**Launcher dialogs** (a stage that has not run yet): `modal-box max-w-lg`, title, `aspect-[4/3]` placeholder, full-width `btn-primary btn-sm`.

**Motion.** Motion only shows state. Edges animate only into a node that is working; idle edges are still. No hover lift. Queued is still (an hourglass), running spins. Busy overlays fade in over 200 ms, out instantly. Status that resolves in under 500 ms does not flash a spinner. Everything respects `prefers-reduced-motion`. Use daisyUI and Tailwind's built-in easings; no custom easing tokens.

**Canvas and 3D colours.** The editor's 3D view takes its stage, selection and problem colours from the daisyUI theme at runtime, so it follows light and dark. The model-facing snapshots in `src/lib/fab/render.ts` keep their fixed light stage.

## Out of scope

Dish Graph product features (guided walkthrough, pro mode, connect tool, 3D viewer) unless explicitly requested.
