import { createMeshRenderer, type MeshRenderer } from './renderer.ts';

const PARALLAX = 0.25;
const ASSEMBLED = 2;
const EASING_MS = 140;

export function animateMesh(canvas: HTMLCanvasElement): () => void {
  const renderer = createMeshRenderer(canvas);
  if (renderer === undefined) {
    return () => undefined;
  }
  const animation = new MeshAnimation(canvas, renderer);
  animation.start();
  return () => animation.stop();
}

class MeshAnimation {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: MeshRenderer;
  private readonly stillness = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly listeners = new AbortController();
  private readonly resizing = new ResizeObserver(() => this.resize());
  private readonly pointer = { x: 0, y: 0 };
  private readonly target = { x: 0, y: 0, glow: 0 };
  private glow = 0;
  private elapsed = 0;
  private previous: number | undefined;
  private request = 0;

  constructor(canvas: HTMLCanvasElement, renderer: MeshRenderer) {
    this.canvas = canvas;
    this.renderer = renderer;
  }

  start(): void {
    const { signal } = this.listeners;
    const options = { signal, passive: true };
    addEventListener('pointermove', (event) => this.follow(event), options);
    document.documentElement.addEventListener(
      'pointerleave',
      () => (this.target.glow = 0),
      options,
    );
    addEventListener('scroll', () => this.redrawIfStill(), options);
    this.stillness.addEventListener('change', () => this.run(), options);
    this.canvas.addEventListener(
      'webglcontextlost',
      () => {
        this.stop();
        this.canvas.classList.remove('is-drawn');
      },
      options,
    );
    this.resizing.observe(document.body);
    this.resizing.observe(this.canvas);
    this.resize();
    this.canvas.classList.add('is-drawn');
    this.run();
  }

  stop(): void {
    cancelAnimationFrame(this.request);
    this.listeners.abort();
    this.resizing.disconnect();
    this.renderer.dispose();
  }

  private run(): void {
    cancelAnimationFrame(this.request);
    this.previous = undefined;
    if (this.stillness.matches) {
      this.draw();
      return;
    }
    this.request = requestAnimationFrame((now) => this.step(now));
  }

  private step(now: number): void {
    const passed = Math.min(now - (this.previous ?? now), 50);
    this.previous = now;
    this.elapsed += passed / 1000;
    const share = 1 - Math.exp(-passed / EASING_MS);
    this.pointer.x += (this.target.x - this.pointer.x) * share;
    this.pointer.y += (this.target.y - this.pointer.y) * share;
    this.glow += (this.target.glow - this.glow) * share;
    this.draw();
    this.request = requestAnimationFrame((next) => this.step(next));
  }

  private draw(): void {
    this.renderer.draw({
      time: this.elapsed,
      assembly: this.stillness.matches ? ASSEMBLED : this.elapsed,
      scroll: Math.max(scrollY, 0) * PARALLAX,
      pointer: this.pointer,
      glow: this.stillness.matches ? 0 : this.glow,
    });
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    const travel = document.documentElement.scrollHeight * PARALLAX;
    this.renderer.resize({ width, height, travel });
    this.draw();
  }

  private redrawIfStill(): void {
    if (this.stillness.matches) {
      this.draw();
    }
  }

  private follow({ clientX, clientY, pointerType }: PointerEvent): void {
    if (pointerType === 'touch') {
      return;
    }
    if (this.target.glow === 0 && this.glow < 0.01) {
      Object.assign(this.pointer, { x: clientX, y: clientY });
    }
    Object.assign(this.target, { x: clientX, y: clientY, glow: 1 });
  }
}
