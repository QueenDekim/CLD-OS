import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Frame } from './design';

export type PreviewImage = { canvas: HTMLCanvasElement; time: number };
type Clip = { left: number; right: number; top: number; bottom: number };
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const elementLimit = 180;
let queue = Promise.resolve();

function intersect(a: Clip, b: Clip): Clip {
  return { left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) };
}

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(240 / width, 160 / height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

async function shellPreview(content: HTMLElement, signal: AbortSignal) {
  const bounds = content.getBoundingClientRect();
  if (!bounds.width || !bounds.height || content.querySelector('iframe')) return;
  const canvas = surface(bounds.width, bounds.height);
  const context = canvas.getContext('2d')!;
  context.scale(canvas.width / bounds.width, canvas.height / bounds.height);
  context.translate(-bounds.left, -bounds.top);
  context.fillStyle = getComputedStyle(content.parentElement ?? content).backgroundColor;
  context.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);

  const range = document.createRange();
  const stack: { node: Element; clip: Clip }[] = [{ node: content, clip: bounds }];
  const icons: Promise<void>[] = [];
  let frameStart = performance.now();
  for (let visited = 0; stack.length && visited < elementLimit; visited++) {
    if (performance.now() - frameStart >= 4) {
      await nextFrame();
      frameStart = performance.now();
    }
    if (signal.aborted) return;
    const { node, clip } = stack.pop()!;
    if (node !== content && node.nextElementSibling) stack.push({ node: node.nextElementSibling, clip });
    const rect = node.getBoundingClientRect();
    const crop = intersect(rect, clip);
    if (crop.left >= crop.right || crop.top >= crop.bottom) continue;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden') continue;

    context.save();
    context.beginPath();
    context.rect(crop.left, crop.top, crop.right - crop.left, crop.bottom - crop.top);
    context.clip();
    if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      context.fillStyle = style.backgroundColor;
      context.fillRect(rect.left, rect.top, rect.width, rect.height);
    }
    if (parseFloat(style.borderTopWidth)) {
      context.strokeStyle = style.borderTopColor;
      context.strokeRect(rect.left + .5, rect.top + .5, rect.width - 1, rect.height - 1);
    }
    if (node instanceof HTMLImageElement && node.complete && node.naturalWidth && /^(data:|blob:|\/)/.test(node.getAttribute('src') ?? '')) {
      context.drawImage(node, rect.left, rect.top, rect.width, rect.height);
    } else if (node instanceof SVGSVGElement && node.classList.contains('desktop-artwork') && icons.length < 12) {
      const icon = new Image();
      icon.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(node));
      icons.push(icon.decode().then(() => {
        if (!signal.aborted) context.drawImage(icon, rect.left, rect.top, rect.width, rect.height);
      }, () => {}));
    } else if (node instanceof HTMLElement) {
      context.fillStyle = style.color;
      context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      context.textBaseline = 'middle';
      if (node instanceof HTMLInputElement && !['password', 'hidden'].includes(node.type)) {
        context.fillText(node.value.slice(0, 120), rect.left + 3, rect.top + rect.height / 2);
      } else {
        for (const child of node.childNodes) {
          if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
          range.setStart(child, 0);
          range.setEnd(child, Math.min(child.textContent.length, 120));
          const text = range.getBoundingClientRect();
          context.fillText(child.textContent.trim().slice(0, 120), text.left, text.top + Math.min(text.height, parseFloat(style.fontSize) * 1.2) / 2);
        }
      }
      const childClip = /^(auto|scroll|hidden|clip)$/.test(style.overflowX) || /^(auto|scroll|hidden|clip)$/.test(style.overflowY) ? crop : clip;
      if (node.firstElementChild) stack.push({ node: node.firstElementChild, clip: childClip });
    }
    context.restore();
  }
  await Promise.all(icons);
  if (!signal.aborted) return canvas;
}

async function capture(id: string, signal: AbortSignal) {
  const window = document.getElementById('cld-window-' + id);
  const content = window?.querySelector<HTMLElement>('.window-content');
  if (!window || !content || signal.aborted) return;
  const native = content.querySelector<HTMLCanvasElement>('.native-surface canvas');
  if (native?.width && native.height) {
    const canvas = surface(native.width, native.height);
    canvas.getContext('2d')?.drawImage(native, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  if (content.querySelector('iframe')) return;
  const minimized = window.hidden;
  if (minimized) {
    window.setAttribute('data-snapshot', '');
    window.inert = true;
  }
  try {
    if (minimized) await nextFrame();
    if (!signal.aborted) return await shellPreview(content, signal);
  } finally {
    if (minimized) {
      window.removeAttribute('data-snapshot');
      window.inert = false;
    }
  }
}

export function TaskPreview({ id, icon, cache }: { id: string; icon: ReactElement; cache: Map<string, PreviewImage> }) {
  const [image, setImage] = useState(() => cache.get(id)?.canvas);
  const output = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (image) output.current?.getContext('2d')?.drawImage(image, 0, 0);
  }, [image]);
  useEffect(() => {
    if (performance.now() - (cache.get(id)?.time ?? -Infinity) < 4000) return;
    const controller = new AbortController();
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      await nextFrame();
      const canvas = await capture(id, controller.signal);
      if (!canvas || controller.signal.aborted) return;
      cache.set(id, { canvas, time: performance.now() });
      setImage(canvas);
    }).catch(() => {});
    return () => controller.abort();
  }, [id, cache]);
  return <Frame className="taskbar-preview-image">
    {image ? <canvas ref={output} className="taskbar-preview-snapshot" width={image.width} height={image.height} aria-hidden="true"/> : icon}
  </Frame>;
}
