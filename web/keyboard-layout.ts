import { layoutKey, typeInLayout } from '../store/web-apps-sdk/src/layout-key';

export type KeyboardLayout = 'RU' | 'EN';
type Layout = KeyboardLayout | null;
type KeyboardMap = Partial<EventTarget> & { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> };

// Keyboard Lock can prevent Windows from processing Alt+Shift and Win+Space.
// Keep a single layout for the tray, browser editors, PTYs and remote key events.
let override: Layout = null;
export function inputKey(event: KeyboardEvent) { return layoutKey(event, override); }
export function activeLayout() { return override; }
function setOverride(value: Layout) {
  if (value === override) return;
  override = value;
  window.dispatchEvent(new Event('cld:layout-override'));
}

export function watchKeyboardLayout(report: (layout: Layout) => void) {
  const keyboard = (navigator as Navigator & { keyboard?: KeyboardMap }).keyboard;
  let current: Layout = null;
  let lastMap: Layout = null;
  let revision = 0;
  let timer: number | undefined;
  let chord = false;
  let blurTimer: number | undefined;
  let outside = false;

  function update(layout: KeyboardLayout) {
    if (current === layout) return;
    current = layout;
    report(layout);
  }
  function observed(layout: KeyboardLayout) {
    if (override) return;
    revision++;
    window.clearTimeout(timer);
    update(layout);
  }
  function observe(value: string) {
    if (/^[а-яё]$/i.test(value)) observed('RU');
    else if (/^[a-z]$/i.test(value)) observed('EN');
  }
  function readMap(force = false) {
    if (!keyboard?.getLayoutMap || window !== window.top) return;
    const requested = ++revision;
    void keyboard.getLayoutMap().then(map => {
      if (requested !== revision || override) return;
      const letters = ['KeyQ', 'KeyW', 'KeyE', 'KeyA', 'KeyS'].map(key => map.get(key) ?? '').join('');
      const layout = /[а-яё]/i.test(letters) ? 'RU' : /^[a-z]{5}$/i.test(letters) ? 'EN' : null;
      if (!layout) return;
      // Within the same focus session Chromium may keep returning an ASCII
      // fallback. On re-entry always apply the new result, even if identical.
      if (force || !current || (lastMap && lastMap !== layout)) update(layout);
      lastMap = layout;
    }).catch(() => {});
  }
  function refresh() { readMap(); }
  function switched() {
    chord = false;
    revision++;
    const next = current === 'RU' ? 'EN' : 'RU';
    if (document.fullscreenElement === document.documentElement) {
      setOverride(next);
      update(next);
    } else if (current) update(next);
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 180);
  }
  function frameLayout(event: Event) {
    const value = (event as CustomEvent<Layout>).detail;
    if (value === 'RU' || value === 'EN') observed(value);
    else if (document.hasFocus() && document.activeElement?.tagName === 'IFRAME') switched();
  }
  function key(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.metaKey && event.code === 'Space' && document.fullscreenElement) event.preventDefault();
    if (event.repeat) return;
    if (event.key === 'Shift' && (event.altKey || event.ctrlKey)
      || (event.key === 'Alt' || event.key === 'Control') && event.shiftKey) {
      chord = true;
      return;
    }
    chord = false;
    if ((event.metaKey && event.code === 'Space') || /^Lang[1-5]$/.test(event.code)) switched();
    else if (!event.ctrlKey && !event.altKey && !event.metaKey) observe(event.key);
  }
  function type(event: KeyboardEvent) { typeInLayout(event, override); }
  function fullscreen() {
    if (!document.fullscreenElement) { setOverride(null); readMap(true); }
    else refresh();
  }
  function released(event: KeyboardEvent) {
    if (chord && ['Alt', 'Control', 'Shift'].includes(event.key)) switched();
  }
  function input(event: InputEvent) {
    if (event.isTrusted && event.inputType === 'insertText' && !event.isComposing && event.data)
      observe(event.data);
  }
  function leave() {
    setOverride(null);
    outside = true;
    chord = false;
    revision++;
    window.clearTimeout(timer);
  }
  function resume() {
    if (document.hidden || !document.hasFocus() || !outside) return;
    outside = false;
    readMap(true);
    // Windows may finish activating the input language after the focus event.
    // A letter or shortcut cancels the retry, so newer input always wins.
    window.clearTimeout(timer);
    timer = window.setTimeout(() => readMap(true), 180);
  }
  function visibility() {
    if (document.hidden) leave();
    else resume();
  }
  function blur() {
    chord = false;
    // Moving focus into a child frame also blurs the shell window. Wait for
    // the browser to finish the focus transfer before treating this as a switch to another application.
    window.clearTimeout(blurTimer);
    blurTimer = window.setTimeout(() => {
      if (!document.hasFocus()) leave();
    }, 0);
  }
  document.addEventListener('keydown', key, true);
  document.addEventListener('keydown', type);
  document.addEventListener('keyup', released, true);
  document.addEventListener('beforeinput', input, true);
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('fullscreenchange', fullscreen);
  keyboard?.addEventListener?.('layoutchange', refresh);
  window.addEventListener('cld:keyboard-layout', frameLayout);
  window.addEventListener('focus', resume);
  document.addEventListener('focusin', resume);
  window.addEventListener('blur', blur);
  refresh();
  return () => {
    revision++;
    window.clearTimeout(timer);
    window.clearTimeout(blurTimer);
    setOverride(null);
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('keydown', type);
    document.removeEventListener('keyup', released, true);
    document.removeEventListener('beforeinput', input, true);
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('fullscreenchange', fullscreen);
    keyboard?.removeEventListener?.('layoutchange', refresh);
    window.removeEventListener('cld:keyboard-layout', frameLayout);
    window.removeEventListener('focus', resume);
    document.removeEventListener('focusin', resume);
    window.removeEventListener('blur', blur);
  };
}
