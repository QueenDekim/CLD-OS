// Prepended only to the temporary bundle, inside its opaque-origin iframe.
(() => {
  const target = new URLSearchParams(location.search).get('shell');
  // Read layout inside the sandbox. Report only a width, never DOM access.
  let previous = 0;
  function measure() {
    const root = document.getElementById('root');
    const child = root?.firstElementChild;
    const elements = [document.documentElement, document.body, root, child].filter(Boolean);
    let width = 0;
    for (const el of elements) {
      const min = getComputedStyle(el).minWidth;
      if (min.endsWith('px')) width = Math.max(width, parseFloat(min));
      if (el.scrollWidth > el.clientWidth + 1) width = Math.max(width, el.scrollWidth);
    }
    if (width > innerWidth || width >= previous || !previous || innerWidth > previous + 1) {
      if (width !== previous) parent.postMessage({ kind: 'studio:minimum', width }, target);
      previous = width;
    }
  }
  const sizes = new ResizeObserver(measure);
  sizes.observe(document.documentElement);
  const container = document.getElementById('root');
  if (container) {
    sizes.observe(container);
    new MutationObserver(measure).observe(container, { childList: true });
  }
  let budget = 100;
  setInterval(() => { budget = 100; }, 1000);
  function send(level, args) {
    if (--budget < 0) return;
    const message = args.map(value => {
      try {
        if (value instanceof Error) return value.stack || value.message;
        return typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
      } catch { return '[object]'; }
    }).join(' ').slice(0, 4096);
    parent.postMessage({ kind: 'studio:trace', level, message }, target);
  }
  for (const level of ['debug', 'log', 'info', 'warn', 'error']) {
    const original = console[level];
    console[level] = (...args) => { send(level, args); original.apply(console, args); };
  }
  addEventListener('error', event => send('error', [event.error || event.message]));
  addEventListener('unhandledrejection', event => send('error', [event.reason]));
  let busy = 0, depth = 0, last = performance.now();
  const wrappers = new WeakMap();
  function timed(fn) {
    if (typeof fn !== 'function') return fn;
    if (!wrappers.has(fn)) wrappers.set(fn, function (...args) {
      const start = performance.now();
      depth++;
      try { return fn.apply(this, args); }
      finally { if (!--depth) busy += performance.now() - start; }
    });
    return wrappers.get(fn);
  }
  setInterval(() => {
    const now = performance.now();
    const cpu = Math.min(100, 100 * busy / Math.max(1, now - last));
    busy = 0;
    last = now;
    parent.postMessage({ kind: 'studio:sample', cpu, heap: performance.memory?.usedJSHeapSize }, target);
  }, 1000);
  for (const key of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask']) {
    const original = window[key];
    if (original) window[key] = (fn, ...args) => original.call(window, timed(fn), ...args);
  }
  for (const key of ['addEventListener', 'removeEventListener']) {
    const original = EventTarget.prototype[key];
    EventTarget.prototype[key] = function (type, fn, ...args) {
      return original.call(this, type, timed(fn), ...args);
    };
  }
  send('info', ['Studio', location.pathname]);
})();
