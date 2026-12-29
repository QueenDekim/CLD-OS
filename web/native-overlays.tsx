import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './design';
import { rpc } from './api';
import type { PopupSurface, TrayState } from './api';
import { Icon } from './icons';
import { ContextMenu } from './context-menu';
import type { MenuState } from './context-menu';
import { useUi } from './preferences';
import { useTouchContacts } from './touch-pointer';
import type { TouchContact } from './touch-pointer';
import { visibleHeight } from './viewport';

type Point = { x: number; y: number };
type PopupInput = { popup: number } & ((Point & { button?: number; down?: boolean }) | { contacts: TouchContact[] });
const limit = (value: number, max: number) => Math.max(0, Math.min(value, max));

function NativePopup({ popup, style, send }: {
  popup: PopupSurface; style: { left: number; top: number; width: number; height: number };
  send: (data: PopupInput) => void;
}) {
  function position({ x, y }: Point, bounds: DOMRect) {
    return { x: Math.floor((x - bounds.left) * popup.width / Math.max(1, bounds.width)),
      y: Math.floor((y - bounds.top) * popup.height / Math.max(1, bounds.height)) };
  }
  const touch = useTouchContacts<HTMLImageElement>((contacts, target) => {
    const bounds = target.getBoundingClientRect();
    send({ popup: popup.id, contacts: contacts.map(contact => ({ ...contact, ...position(contact, bounds) })) });
  });
  function mouse(event: PointerEvent<HTMLImageElement>, down?: boolean) {
    send({ popup: popup.id, ...position({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect()),
      ...(down !== undefined && { button: event.button + 1, down }) });
  }
  return <img className="native-popup" data-xid={popup.id} alt="" draggable={false} src={popup.icon} style={style}
    onContextMenu={event => event.preventDefault()}
    onPointerMove={event => {
      if (event.pointerType === 'touch') touch.move(event);
      else if (!touch.inProgress()) mouse(event);
    }}
    onPointerDown={event => {
      event.preventDefault();
      if (event.pointerType === 'touch') touch.start(event);
      else if (!touch.inProgress()) mouse(event, true);
    }}
    onPointerUp={event => {
      event.preventDefault();
      if (event.pointerType === 'touch') touch.end(event);
      else if (!touch.inProgress()) mouse(event, false);
    }}
    onPointerCancel={event => touch.cancel(event.pointerId)}
    onLostPointerCapture={event => touch.cancel(event.pointerId)}/>;
}

export function NativeOverlay({ popups, origin, scale, send, dismiss, anchor }: {
  popups: PopupSurface[]; origin: Point; scale: number; send: (data: PopupInput) => void; dismiss: () => void;
  anchor?: HTMLElement | null;
}) {
  const { t } = useUi();
  const active = popups.length > 0;
  const dispatchDismiss = useRef(dismiss);
  dispatchDismiss.current = dismiss;
  useEffect(() => {
    if (!active) return;
    const click = (event: globalThis.PointerEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.native-popup,.tray-icon') && !anchor?.contains(target)) dispatchDismiss.current();
    };
    document.addEventListener('pointerdown', click, true);
    return () => document.removeEventListener('pointerdown', click, true);
  }, [active, anchor]);

  const viewportHeight = visibleHeight();
  return active && createPortal(<div className="native-popups" aria-label={t('Меню приложения')}>
    {popups.map(popup => {
      const fitted = Math.min(scale, Math.max(1, innerWidth - 2) / popup.width, Math.max(1, viewportHeight - 2) / popup.height);
      const width = Math.round(popup.width * fitted), height = Math.round(popup.height * fitted);
      return <NativePopup key={popup.id} popup={popup} send={send}
        style={{ left: limit(origin.x + popup.x * scale, innerWidth - width),
          top: limit(origin.y + popup.y * scale, viewportHeight - height), width, height }}/>;
    })}
  </div>, document.body);
}

function TrayArtwork({ source }: { source?: string }) {
  const { preferences } = useUi();
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = host.current!;
    const icon = node.querySelector('img');
    const tray = node.closest('.taskbar-tray');
    node.style.backgroundColor = '';
    if (!icon || !tray) return;
    function measure() {
      if (!icon?.naturalWidth || !tray) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 20;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = getComputedStyle(tray).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const luminance = (pixels: Uint8ClampedArray, i: number) =>
        (.2126 * pixels[i] + .7152 * pixels[i+1] + .0722 * pixels[i+2]) / 255;
      const bg = luminance(ctx.getImageData(0, 0, 1, 1).data, 0);
      ctx.clearRect(0, 0, 20, 20);
      ctx.drawImage(icon, 0, 0, 20, 20);
      let pixels;
      try { pixels = ctx.getImageData(0, 0, 20, 20).data; } catch { return; }
      let visible = 0, contrast = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i+3] / 255;
        visible += alpha;
        contrast += alpha * Math.abs(luminance(pixels, i) - bg);
      }
      node.style.backgroundColor = contrast < visible * .31 ? (bg > .5 ? '#404040' : '#eee') : '';
    }
    if (icon.complete) measure();
    icon.addEventListener('load', measure);
    return () => icon.removeEventListener('load', measure);
  }, [source, preferences.theme]);
  return <span className="tray-artwork" ref={host}><Icon name="application" source={source} size={20}/></span>;
}

export function NativeTray() {
  const [state, setState] = useState<TrayState>({ icons: [], popups: [] });
  const [anchor, setAnchor] = useState<Point>();
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const update = useRef<() => void>(() => {});
  const interaction = useRef(0);
  const touchRequests = useRef<Promise<unknown>>(Promise.resolve());
  const touchMotionPending = useRef(false);
  const dismiss = useCallback(() => {
    touchRequests.current = touchRequests.current.then(() => rpc('tray', { action: 'dismiss' })).catch(() => {});
  }, []);
  useEffect(() => {
    let running = true;
    let reading = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!running || reading) return;
      reading = true;
      clearTimeout(timer);
      try {
        const data = await rpc<TrayState>('tray', { action: 'list' });
        if (running) setState(data);
      } catch { /* Session expiry is handled by the client. */ }
      finally {
        reading = false;
        if (running) timer = setTimeout(poll, Date.now() - interaction.current < 1500 ? 110 : 650);
      }
    }
    update.current = () => void poll();
    void poll();
    return () => { running = false; clearTimeout(timer); };
  }, []);

  type TrayMenuEntry = 'divider' | { id: number; label: string; disabled: boolean; children?: TrayMenuEntry[] };
  function invoke(id: string | number, title: string, button: number, element: HTMLElement) {
    const bounds = element.getBoundingClientRect();
    interaction.current = Date.now();
    setAnchor({ x: bounds.left, y: bounds.top });
    void rpc<{ menu: TrayMenuEntry[] } | null>('tray', { action: 'pointer', id, button }).then(result => {
      update.current();
      function commands(entries: TrayMenuEntry[]): MenuState['commands'] {
        return entries.map(entry => entry === 'divider' ? entry : { label: entry.label, disabled: entry.disabled,
          children: entry.children && commands(entry.children),
          action: () => { void rpc('tray', { action: 'item', id, item: entry.id }).catch(() => {}); } });
      }
      if (result?.menu?.length) setMenu({ x: bounds.left, y: bounds.top, title, commands: commands(result.menu) });
    }, () => {});
  }
  const first = state.popups[0];
  return <>
    {state.icons.map(icon => <Button key={icon.id} className="tray-icon" title={icon.title} aria-label={icon.title}
      onClick={event => invoke(icon.id, icon.title, 1, event.currentTarget)}
      onAuxClick={event => { if (event.button === 1) invoke(icon.id, icon.title, 2, event.currentTarget); }} onContextMenu={event => {
        event.preventDefault(); event.stopPropagation(); invoke(icon.id, icon.title, 3, event.currentTarget);
      }}><TrayArtwork source={icon.icon}/></Button>)}
    {anchor && first && <NativeOverlay popups={state.popups} scale={1}
      origin={{ x: anchor.x - first.x, y: anchor.y - first.y - first.height }}
      send={data => {
        if ('contacts' in data) {
          const motion = data.contacts.every(contact => contact.phase === 'update');
          if (motion && touchMotionPending.current) return;
          if (motion) touchMotionPending.current = true;
          interaction.current = Date.now();
          touchRequests.current = touchRequests.current.then(() => rpc('tray', { action: 'touch', ...data })).catch(() => {})
            .finally(() => { if (motion) touchMotionPending.current = false; });
          return;
        }
        if (data.button) interaction.current = Date.now();
        void rpc('tray', { action: 'pointer', ...data }).catch(() => {}); }} dismiss={dismiss}/>}
    <ContextMenu menu={menu} close={closeMenu}/>
  </>;
}
