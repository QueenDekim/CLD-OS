class SessionMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 24000;
    this.samples = new Float32Array(this.capacity * 2);
    this.head = 0;
    this.length = 0;
    this.playing = false;
    this.target = 5760;
    this.reserve = 0;
    this.gain = 0;
    this.jitter = 0;
    this.lastPacket = undefined;
    this.phase = 0;
    this.port.onmessage = event => event.data === 'reset' ? this.reset() : this.push(event.data);
  }

  reset() {
    this.length = 0;
    this.phase = 0;
    this.playing = false;
    this.gain = 0;
    this.lastPacket = undefined;
  }

  push(chunk) {
    const input = chunk instanceof ArrayBuffer ? new DataView(chunk) : undefined;
    const count = input ? Math.floor(input.byteLength / 4) : chunk.left.length;
    if (this.lastPacket !== undefined) {
      const variation = Math.abs((currentTime - this.lastPacket) * sampleRate - count);
      this.jitter += (Math.min(9600, variation) - this.jitter) * .07;
      this.reserve = Math.max(0, this.reserve - 5);
      this.target = Math.round(Math.min(14400, Math.max(5280, 3600 + 4 * this.jitter + this.reserve)));
    }
    this.lastPacket = currentTime;
    for (let index = 0; index < count; index++) {
      if (this.length >= this.capacity) {
        this.head = (this.head + 1) % this.capacity;
        this.length--;
      }
      const tail = (this.head + this.length) % this.capacity * 2;
      this.samples[tail] = input ? input.getInt16(index * 4, true) / 32768 : chunk.left[index];
      this.samples[tail + 1] = input ? input.getInt16(index * 4 + 2, true) / 32768 : chunk.right[index];
      this.length++;
    }
    if (this.length > this.target + 7200) {
      this.head = (this.head + this.length - this.target) % this.capacity;
      this.length = this.target;
      this.phase = 0;
      this.gain = 0;
    }
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (!left || !right) return true;
    if (!this.playing && this.length < this.target) return true;
    this.playing = true;
    const speed = Math.max(.99, Math.min(1.01, 1 + (this.length - this.target) / 240000));
    for (let frame = 0; frame < left.length && this.length > 1; frame++) {
      const first = this.head * 2;
      const next = (this.head + 1) % this.capacity * 2;
      this.gain = Math.min(1, this.gain + 1 / 160);
      const fade = Math.min(this.gain, (this.length - 1) / 160);
      left[frame] = (this.samples[first] + (this.samples[next] - this.samples[first]) * this.phase) * fade;
      right[frame] = (this.samples[first + 1] + (this.samples[next + 1] - this.samples[first + 1]) * this.phase) * fade;
      this.phase += speed;
      const advance = Math.floor(this.phase);
      this.head = (this.head + advance) % this.capacity;
      this.length -= advance;
      this.phase -= advance;
    }
    this.playing = this.length > 1;
    if (!this.playing) {
      this.reserve = Math.min(7200, this.reserve + 960);
      this.gain = 0;
    }
    return true;
  }
}

registerProcessor('cld-session-mixer', SessionMixer);
