import * as React from 'react';
import * as client from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';
import * as core from '@react95/core';
import * as icons from '@react95/icons';
import * as sdk from '@cld-os/web-apps-sdk';

const modules = new Map(Object.entries({
  react: React, 'react-dom/client': client, 'react/jsx-runtime': jsx,
  '@react95/core': core, '@react95/icons': icons, '@cld-os/web-apps-sdk': sdk,
}));
for (const name of Object.keys(icons)) modules.set('@react95/icons/' + name, { [name]: icons[name] });
for (const name of Object.keys(core)) modules.set('@react95/core/' + name, { [name]: core[name] });

function showError(message) {
  const output = document.createElement('pre');
  output.style.whiteSpace = 'pre-wrap';
  output.textContent = String(message);
  document.body.replaceChildren(output);
}

// Only the sandboxed document receives a build. No project code runs in the desktop.
const stop = sdk.listenToShell(({ data }) => {
  if (data.kind !== 'studio:build') return;
  stop();
  window.addEventListener('error', event => showError(event.error?.stack || event.message));
  window.addEventListener('unhandledrejection', event => showError(event.reason));
  const styles = document.createElement('style');
  styles.textContent = data.bundle.css;
  document.head.append(styles);
  window.startProject = (factories, entry = './app') => {
    function load(name) {
      if (modules.has(name)) return modules.get(name);
      if (!Object.hasOwn(factories, name)) throw new Error('Unknown import: ' + name);
      const exports = {};
      modules.set(name, exports);
      factories[name](specifier => {
        if (!specifier.startsWith('.')) return load(specifier);
        const parts = name.split('/').slice(0, -1);
        for (const part of specifier.split('/')) {
          if (part === '..') parts.pop();
          else if (part && part !== '.') parts.push(part);
        }
        const key = parts.join('/').replace(/\.[jt]sx?$/, '');
        return load(Object.hasOwn(factories, key) ? key : key + '/index');
      }, exports);
      return exports;
    }
    load(entry);
  };
  const script = document.createElement('script');
  script.src = URL.createObjectURL(new Blob([data.bundle.js], { type: 'text/javascript' }));
  script.onload = () => URL.revokeObjectURL(script.src);
  script.onerror = () => showError('Cannot load application');
  document.body.append(script);
  sdk.postToShell({ kind: 'cld:ready' }, sdk.shellOrigin);
});
