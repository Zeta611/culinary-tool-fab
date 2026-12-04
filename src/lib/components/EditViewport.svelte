<script lang="ts" module>
  import type { Instance, MeshData, PieceRef } from '#lib/fab/types.ts';

  export interface Piece {
    key: string;
    ref: PieceRef;
    mesh: MeshData;
    color: string;
    envelope: boolean;
    placement: Instance;
    /** preview stretch on top of the mesh until the re-check returns the rebuilt mesh */
    stretch: [number, number, number];
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

  import type { DragTool } from '#lib/fab/editor.svelte.ts';
  import { geometryOf, matrixOf, placeCamera } from '#lib/fab/render.ts';

  let {
    pieces,
    selected,
    hovered,
    flagged,
    focused = new Set(),
    tool,
    onpick,
    onhover,
    onplace,
    locked = false,
    class: cls = ''
  }: {
    pieces: Piece[];
    /** selected piece key */
    selected: string | null;
    /** hovered part id: all its pieces light up */
    hovered: string | null;
    /** pieces named in an issue: outlined in red */
    flagged: Set<string>;
    /** pieces of the issue the chef is pointing at: tinted red */
    focused?: Set<string>;
    tool: DragTool;
    onpick: (ref: PieceRef | null) => void;
    onhover: (ref: PieceRef | null) => void;
    /** a drag ended: the piece's new placement */
    onplace: (ref: PieceRef, placement: Instance) => void;
    /** no dragging (the view still orbits and selects) */
    locked?: boolean;
    class?: string;
  } = $props();

  // The stage, selection and problem colours come from the daisyUI theme, so the view
  // follows light and dark. (The model-facing snapshots in render.ts keep a fixed stage.)
  let probe: CanvasRenderingContext2D | null = null;
  /** a `--color-*` theme colour as three.js reads it; painting it resolves any CSS syntax */
  function themeColor(name: string) {
    const css = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`);
    probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = css.trim();
    probe.fillRect(0, 0, 1, 1);
    const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  }
  const readTheme = () => ({
    stage: themeColor('base-200'),
    ink: themeColor('base-content'),
    select: themeColor('primary'),
    flag: themeColor('error')
  });
  let theme = $state.raw(readTheme());
  $effect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const update = () => (theme = readTheme());
    dark.addEventListener('change', update);
    return () => dark.removeEventListener('change', update);
  });

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#ffffff', '#8a8a80', 1.6));
  const sun = new THREE.DirectionalLight('#ffffff', 2.2);
  sun.position.set(-0.6, -1, 1.4);
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#ffffff', 0.6);
  fill.position.set(1, 0.8, 0.6);
  scene.add(fill);
  const content = new THREE.Group();
  scene.add(content);
  let grid: THREE.GridHelper | null = null;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000);
  camera.up.set(0, 0, 1);
  const geoms = new WeakMap<MeshData, THREE.BufferGeometry>();
  const geometry = (m: MeshData) => {
    let g = geoms.get(m);
    if (!g) geoms.set(m, (g = geometryOf(m)));
    return g;
  };
  const edgeGeoms = new WeakMap<MeshData, THREE.EdgesGeometry>();
  const edges = (m: MeshData) => {
    let g = edgeGeoms.get(m);
    if (!g) edgeGeoms.set(m, (g = new THREE.EdgesGeometry(geometry(m), 30)));
    return g;
  };

  let renderer: THREE.WebGLRenderer | null = null;
  let controls: OrbitControls | null = null;
  let fitted = false;
  /** meshes in `content`, by piece key (three.js state, not reactive) */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  let meshes = new Map<string, THREE.Mesh>();

  const draw = () => renderer?.render(scene, camera);

  function placementMatrix(p: Instance, stretch: [number, number, number]) {
    return matrixOf(p).multiply(new THREE.Matrix4().makeScale(...stretch));
  }

  function sceneBox() {
    const box = new THREE.Box3();
    for (const m of meshes.values()) box.union(new THREE.Box3().setFromObject(m));
    return box;
  }

  /** Point the camera at the whole dish. */
  export function fit() {
    const box = sceneBox();
    if (box.isEmpty() || !controls) return;
    placeCamera(camera, box, { label: '', azimuth: -60, elevation: 28 });
    camera.far = 10_000;
    camera.updateProjectionMatrix();
    controls.target.copy(box.getCenter(new THREE.Vector3()));
    controls.update();
    const size = box.getSize(new THREE.Vector3());
    gridExtent = Math.ceil((Math.max(size.x, size.y) * 1.6) / 20) * 20;
    placeGrid();
    draw();
  }

  let gridExtent = 0;
  /** the plate grid: faint lines of the theme's ink on its stage */
  function placeGrid() {
    if (grid) {
      scene.remove(grid);
      grid.geometry.dispose();
      (grid.material as THREE.Material).dispose();
      grid = null;
    }
    if (!gridExtent) return;
    const { stage, ink } = theme;
    const axis = stage.clone().lerp(ink, 0.18);
    const line = stage.clone().lerp(ink, 0.08);
    grid = new THREE.GridHelper(gridExtent, gridExtent / 10, axis, line);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(0, 0, -0.05);
    scene.add(grid);
  }

  // A theme change (light and dark) repaints the stage and grid.
  $effect(() => {
    scene.background = theme.stage;
    untrack(placeGrid);
    draw();
  });

  // Rebuild the content whenever the pieces or highlights change; geometry is cached per mesh.
  $effect(() => {
    for (const m of meshes.values()) {
      (m.material as THREE.Material).dispose();
      m.children.forEach((c) => ((c as THREE.LineSegments).material as THREE.Material).dispose());
    }
    content.clear();
    meshes = new Map();
    for (const p of pieces) {
      const isSel = p.key === selected;
      const isHover = p.ref.partId === hovered;
      const isFlag = flagged.has(p.key);
      const isFocus = focused.has(p.key);
      const mat = new THREE.MeshStandardMaterial({
        color: p.color,
        roughness: p.envelope ? 0.1 : 0.7,
        metalness: 0,
        transparent: p.envelope,
        opacity: p.envelope ? (isSel ? 0.3 : 0.16) : 1,
        depthWrite: !p.envelope,
        side: p.envelope ? THREE.DoubleSide : THREE.FrontSide
      });
      // Pieces keep the colour the chef gave them: the selection and hover glow in their
      // own colour, a problem is outlined in red, and only the issue pointed at turns red.
      const { select, flag, ink } = theme;
      if (!p.envelope && isFocus) {
        mat.emissive.copy(flag);
        mat.emissiveIntensity = 0.45;
      } else if (!p.envelope && (isSel || isHover)) {
        mat.emissive.set(p.color).lerp(select, 0.25);
        mat.emissiveIntensity = isSel ? 0.3 : 0.15;
      }
      const mesh = new THREE.Mesh(geometry(p.mesh), mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(placementMatrix(p.placement, p.stretch));
      mesh.renderOrder = p.envelope ? 1 : 0;
      mesh.userData = { piece: p };
      if (p.envelope || isSel || isFlag) {
        const line = new THREE.LineSegments(
          edges(p.mesh),
          new THREE.LineBasicMaterial({
            // the envelope's own colour, a shade towards the ink, outlines the glass
            color: isFlag
              ? flag
              : isSel
                ? select
                : new THREE.Color(p.color).lerp(ink, isHover ? 0.4 : 0.25),
            // a problem shows through whatever hides it (an overlap is inside another piece)
            depthTest: !isFlag
          })
        );
        if (isFlag) line.renderOrder = 2;
        mesh.add(line);
      }
      content.add(mesh);
      mesh.updateMatrixWorld(true);
      meshes.set(p.key, mesh);
    }
    if (!fitted && renderer && meshes.size) {
      fitted = true;
      fit();
    }
    draw();
  });

  // ---------------------------------------------------------------- picking and dragging
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  function ray(e: PointerEvent) {
    const r = renderer!.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray;
  }

  /**
   * Nearest piece under the pointer. The glassy envelope surrounds everything, so it
   * is never picked here (it is selected from the parts list).
   */
  function pick(e: PointerEvent): { piece: Piece; point: THREE.Vector3 } | null {
    ray(e);
    const hits = raycaster.intersectObjects([...meshes.values()], false);
    const hit = hits.find((h) => !(h.object.userData.piece as Piece).envelope);
    return hit ? { piece: hit.object.userData.piece as Piece, point: hit.point.clone() } : null;
  }

  interface Drag {
    piece: Piece;
    mesh: THREE.Mesh;
    start: Instance;
    grab: THREE.Vector3;
    plane: THREE.Plane;
    x0: number;
    y0: number;
    placement: Instance;
    moved: boolean;
  }
  let drag: Drag | null = null;
  let dragging = $state(false);
  let down: { x: number; y: number } | null = null;

  const snap = (v: number, step: number) => Math.round(v / step) * step;

  function pointerdown(e: PointerEvent) {
    if (e.button !== 0 || !renderer) return;
    down = { x: e.clientX, y: e.clientY };
    // A click selects; only the selected piece can be dragged, so orbiting the view
    // from on top of a piece never moves it by accident.
    const hit = pick(e);
    if (!hit || hit.piece.key !== selected || locked) return;
    const mesh = meshes.get(hit.piece.key);
    if (!mesh) return;
    let plane: THREE.Plane;
    if (tool === 'lift') {
      const n = new THREE.Vector3().subVectors(camera.position, hit.point).setZ(0);
      if (n.lengthSq() < 1e-6) n.set(0, -1, 0);
      plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), hit.point);
    } else {
      plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -hit.point.z);
    }
    drag = {
      piece: hit.piece,
      mesh,
      start: { ...hit.piece.placement },
      grab: hit.point,
      plane,
      x0: e.clientX,
      y0: e.clientY,
      placement: { ...hit.piece.placement },
      moved: false
    };
    dragging = true;
    controls!.enabled = false;
    renderer.domElement.setPointerCapture(e.pointerId);
  }

  let hoverFrame = 0;
  function pointermove(e: PointerEvent) {
    if (!renderer) return;
    if (!drag) {
      if (e.buttons) return;
      cancelAnimationFrame(hoverFrame);
      hoverFrame = requestAnimationFrame(() => {
        const hit = pick(e);
        if ((hit?.piece.ref.partId ?? null) !== hovered) onhover(hit?.piece.ref ?? null);
      });
      return;
    }
    const d = drag;
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 2) d.moved = true;
    if (!d.moved) return;
    const s = d.start;
    const p = { ...s };
    if (tool === 'turn') {
      const step = e.shiftKey ? 15 : 1;
      let r = snap(s.rotZ + (e.clientX - d.x0) * 0.6, step);
      r = ((((r + 180) % 360) + 360) % 360) - 180;
      p.rotZ = r;
    } else {
      const at = ray(e).intersectPlane(d.plane, new THREE.Vector3());
      if (!at) return;
      if (tool === 'lift') {
        p.z = Math.max(0, snap(s.z + (at.z - d.grab.z), 0.5));
      } else {
        p.x = snap(s.x + (at.x - d.grab.x), 0.5);
        p.y = snap(s.y + (at.y - d.grab.y), 0.5);
      }
    }
    d.placement = p;
    d.mesh.matrix.copy(placementMatrix(p, d.piece.stretch));
    d.mesh.updateMatrixWorld(true);
    draw();
  }

  function pointerup(e: PointerEvent) {
    if (drag) {
      const d = drag;
      drag = null;
      dragging = false;
      controls!.enabled = true;
      renderer?.domElement.releasePointerCapture(e.pointerId);
      if (d.moved) onplace(d.piece.ref, d.placement);
    } else if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 3) {
      onpick(pick(e)?.piece.ref ?? null);
    }
    down = null;
  }

  /**
   * Height at which a piece rests on whatever is under it (other pieces, not the
   * envelope), or `floor` if nothing is. Returns the new placement z.
   */
  export function restZ(key: string, floor: number): number | null {
    const mesh = meshes.get(key);
    if (!mesh) return null;
    const pos = mesh.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    const world: THREE.Vector3[] = [];
    let minZ = Infinity;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      world.push(v.clone());
      minZ = Math.min(minZ, v.z);
    }
    const base = world.filter((w) => w.z < minZ + 0.3);
    const step = Math.max(1, Math.floor(base.length / 160));
    const others = [...meshes.values()].filter(
      (m) => m !== mesh && !(m.userData.piece as Piece).envelope
    );
    let top = floor;
    const down = new THREE.Vector3(0, 0, -1);
    for (let i = 0; i < base.length; i += step) {
      raycaster.set(new THREE.Vector3(base[i].x, base[i].y, 1e4), down);
      const hit = raycaster.intersectObjects(others, false)[0];
      if (hit) top = Math.max(top, hit.point.z);
    }
    const piece = mesh.userData.piece as Piece;
    return Math.round((piece.placement.z + (top - minZ)) * 100) / 100;
  }

  function setup(canvas: HTMLCanvasElement) {
    const r = new THREE.WebGLRenderer({ canvas, antialias: true });
    r.setPixelRatio(window.devicePixelRatio);
    renderer = r;
    // Registered before OrbitControls, in the capture phase: grabbing a piece disables
    // orbiting before the controls see the event.
    const leave = () => !drag && hovered && onhover(null);
    canvas.addEventListener('pointerdown', pointerdown, { capture: true });
    canvas.addEventListener('pointermove', pointermove);
    canvas.addEventListener('pointerup', pointerup);
    canvas.addEventListener('pointerleave', leave);
    const c = new OrbitControls(camera, canvas);
    controls = c;
    c.addEventListener('change', draw);
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      r.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    if (meshes.size) {
      fitted = true;
      fit();
    }
    return () => {
      canvas.removeEventListener('pointerdown', pointerdown, { capture: true });
      canvas.removeEventListener('pointermove', pointermove);
      canvas.removeEventListener('pointerup', pointerup);
      canvas.removeEventListener('pointerleave', leave);
      observer.disconnect();
      c.dispose();
      r.dispose();
      renderer = null;
      controls = null;
    };
  }
</script>

<canvas
  class={[
    'block touch-none rounded-box',
    dragging
      ? 'cursor-grabbing'
      : hovered && !locked && selected?.startsWith(`${hovered}#`)
        ? 'cursor-grab'
        : hovered
          ? 'cursor-pointer'
          : '',
    cls
  ]}
  {@attach setup}
></canvas>
