import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Frame } from './design';

async function capture(id: string) {
  const content = document.getElementById(`cld-window-${id}`)?.querySelector<HTMLElement>('.window-content');
  if (!content) return;
  const canvas = content.querySelector<HTMLCanvasElement>('.native-surface canvas');
  if (canvas?.width && canvas.height) {
    const image = document.createElement('canvas');
    image.width = 212;
    image.height = Math.max(1, Math.round(212 * canvas.height / canvas.width));
    image.getContext('2d')?.drawImage(canvas, 0, 0, image.width, image.height);
    return image.toDataURL('image/webp', .75);
  }
  if (!content.clientWidth || !content.clientHeight || content.querySelector('iframe')) return;
  const { toPng } = await import('html-to-image');
  return toPng(content, { canvasWidth: 212, canvasHeight: Math.max(1, Math.round(content.clientHeight * 212 / content.clientWidth)),
    backgroundColor: getComputedStyle(content.parentElement ?? content).backgroundColor, pixelRatio: 1, skipFonts: true });
}

export function TaskPreview({ id, icon, cache }: { id: string; icon: ReactElement; cache: Map<string, string> }) {
  const [image, setImage] = useState(() => cache.get(id));
  useEffect(() => {
    let active = true;
    void capture(id).then(result => {
      if (!active || !result) return;
      cache.set(id, result);
      setImage(result);
    }).catch(() => {});
    return () => { active = false; };
  }, [id, cache]);
  return <Frame className="taskbar-preview-image">
    {image ? <img src={image} alt="" draggable={false}/> : icon}
  </Frame>;
}
