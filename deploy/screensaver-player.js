// The parent supplies the authenticated executable. This document has an
// opaque origin and only loads the locally installed emulator and its assets.
window.WINE_THREADS = false;
window.WINE_RUNTIME_LOGGING = false;
const source = document.querySelector('#screen');
const output = document.querySelector('#gpu');
const send = type => parent.postMessage({ screensaver: type }, '*');
let executable, wine, playing = false, draw = null, animation = 0, lastFrame = 0;

async function prepare() {
  const instance = new WineAssembly();
  await instance.init(source);
  instance.renderer.transparentDesktop = true;
  const loaded = await instance.loadExe(executable.file, { bytes: new Uint8Array(executable.bytes), args: '/s' });
  if (!loaded) throw new Error('Unable to load the screen saver executable');
  wine = instance;
  send('prepared');
}

function frame(time) {
  if (!playing) return;
  if (!wine.running) {
    playing = false;
    send('error');
    return;
  }
  if (draw && time - lastFrame >= 1000 / 30) {
    try { draw(); } catch { draw = null; output.hidden = true; }
    lastFrame = time;
  }
  animation = requestAnimationFrame(frame);
}

window.addEventListener('message', async event => {
  if (event.source !== parent || !event.data) return;
  try {
    if (event.data.screensaver === 'prepare' && !executable && event.data.bytes instanceof ArrayBuffer) {
      executable = event.data;
      await prepare();
    } else if (event.data.screensaver === 'start' && wine && !playing) {
      playing = true;
      wine.run();
      animation = requestAnimationFrame(frame);
      send('started');
    } else if (event.data.screensaver === 'stop' && playing) {
      playing = false;
      cancelAnimationFrame(animation);
      wine.stop();
      wine = null;
      output.hidden = true;
      await prepare();
    }
  } catch (error) {
    console.error(error);
    playing = false;
    send('error');
  }
});

async function webGpuPresenter() {
  if (!navigator.gpu) return;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
  if (!adapter) return;
  const device = await adapter.requestDevice();
  const context = output.getContext('webgpu');
  if (!context) { device.destroy(); return; }
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const texture = device.createTexture({
    size: [source.width, source.height], format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const shader = device.createShaderModule({ code: `
    @group(0) @binding(0) var frame: texture_2d<f32>;
    @vertex fn vertex(@builtin(vertex_index) n: u32) -> @builtin(position) vec4f {
      let points = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
      return vec4f(points[n], 0, 1);
    }
    @fragment fn fragment(@builtin(position) p: vec4f) -> @location(0) vec4f {
      return vec4f(textureLoad(frame, vec2i(p.xy), 0).rgb, 1);
    }` });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module: shader, entryPoint: 'vertex' },
    fragment: { module: shader, entryPoint: 'fragment', targets: [{ format }] },
  });
  const bindings = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: texture.createView() }],
  });
  device.lost.then(() => { draw = null; output.hidden = true; });
  draw = () => {
    device.queue.copyExternalImageToTexture({ source }, { texture }, [source.width, source.height]);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
    }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    output.hidden = false;
  };
}
void webGpuPresenter().catch(error => console.debug('Screen saver WebGPU unavailable:', error));
send('ready');
