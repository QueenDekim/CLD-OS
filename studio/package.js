// A pre-built SDK module connects to the desktop itself, without the source runtime.
const channel = new MessageChannel();
channel.port1.onmessage = ({ data }) => {
  channel.port1.close();
  const style = document.createElement('style');
  style.textContent = data.css;
  document.head.append(style);
  const script = document.createElement('script');
  script.type = 'module';
  script.src = URL.createObjectURL(new Blob([data.js], { type: 'text/javascript' }));
  script.onload = script.onerror = () => URL.revokeObjectURL(script.src);
  document.body.append(script);
};
window.parent.postMessage({ kind: 'studio:package', key: location.hash.slice(1) },
  new URLSearchParams(location.search).get('shell'), [channel.port2]);
