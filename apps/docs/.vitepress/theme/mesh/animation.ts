import { createMeshRenderer, type MeshRenderer } from './renderer.ts';

const STILL = { time: 3, assembly: 10 };
const EASING_MS = 180;
const LONGEST_STEP_MS = 50;

export function animateMesh(
  canvas: HTMLCanvasElement,
  onUnavailable: () => void,
): () => void {
  const renderer = createMeshRenderer(canvas);
  if (renderer === undefined) {
    onUnavailable();
    return () => undefined;
  }
  const animation = new MeshAnimation(canvas, renderer, onUnavailable);
  animation.start();
  return () => animation.stop();
}

class MeshAnimation {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: MeshRenderer;
  private readonly onUnavailable: () => void;
  private readonly stillness = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly listeners = new AbortController();
  private readonly resizing = new ResizeObserver(() => this.resize());
  private readonly visibility = new IntersectionObserver((entries) =>
    this.show(entries.at(-1)?.isIntersecting === true),
  );
  private readonly pointer = { x: 0, y: 0 };
  private readonly target = { x: 0, y: 0, reach: 0 };
  private reach = 0;
  private elapsed = 0;
  private isVisible = true;
  private previous: number | undefined;
  private request = 0;

  constructor(
    canvas: HTMLCanvasElement,
    renderer: MeshRenderer,
    onUnavailable: () => void,
  ) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.onUnavailable = onUnavailable;
  }

  start(): void {
    const { signal } = this.listeners;
    const options = { signal, passive: true };
    addEventListener('pointermove', (event) => this.follow(event), options);
    document.documentElement.addEventListener(
      'pointerleave',
      () => (this.target.reach = 0),
      options,
    );
    this.stillness.addEventListener('change', () => this.run(), options);
    this.canvas.addEventListener(
      'webglcontextlost',
      () => {
        this.stop();
        this.onUnavailable();
      },
      options,
    );
    this.resizing.observe(this.canvas);
    this.visibility.observe(this.canvas);
    this.resize();
    this.run();
  }

  stop(): void {
    cancelAnimationFrame(this.request);
    this.listeners.abort();
    this.resizing.disconnect();
    this.visibility.disconnect();
    this.renderer.dispose();
  }

  private show(isVisible: boolean): void {
    if (this.isVisible !== isVisible) {
      this.isVisible = isVisible;
      this.run();
    }
  }

  private run(): void {
    cancelAnimationFrame(this.request);
    this.previous = undefined;
    if (this.stillness.matches) {
      this.draw();
      return;
    }
    if (this.isVisible) {
      this.request = requestAnimationFrame((now) => this.step(now));
    }
  }

  private step(now: number): void {
    const passed = Math.min(now - (this.previous ?? now), LONGEST_STEP_MS);
    this.previous = now;
    this.elapsed += passed / 1000;
    const share = 1 - Math.exp(-passed / EASING_MS);
    this.pointer.x += (this.target.x - this.pointer.x) * share;
    this.pointer.y += (this.target.y - this.pointer.y) * share;
    this.reach += (this.target.reach - this.reach) * share;
    this.draw();
    this.request = requestAnimationFrame((next) => this.step(next));
  }

  private draw(): void {
    const { elapsed, pointer, reach } = this;
    this.renderer.draw(
      this.stillness.matches
        ? { ...STILL, pointer, reach: 0 }
        : { time: elapsed, assembly: elapsed, pointer, reach },
    );
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    this.renderer.resize({ width, height });
    this.draw();
  }

  private follow({ clientX, clientY, pointerType }: PointerEvent): void {
    if (pointerType === 'touch' || !this.isVisible) {
      return;
    }
    const { left, top } = this.canvas.getBoundingClientRect();
    const position = { x: clientX - left, y: clientY - top };
    if (this.target.reach === 0 && this.reach < 0.01) {
      Object.assign(this.pointer, position);
    }
    Object.assign(this.target, position, { reach: 1 });
  }
}
