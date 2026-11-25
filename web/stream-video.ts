export const isVideoPacket = (data: ArrayBuffer) => data.byteLength > 8 && new DataView(data).getUint32(0) === 0x434c5631;

function avcCodec(bytes: Uint8Array) {
  for (let i = 0; i + 6 < bytes.length; i++) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0 || bytes[i + 2] !== 1 || (bytes[i + 3] & 31) !== 7) continue;
    return `avc1.${Array.from(bytes.subarray(i + 4, i + 7), value => value.toString(16).padStart(2, '0')).join('')}`;
  }
  throw new Error('H.264 configuration missing');
}

export class StreamVideo {
  private decoder?: VideoDecoder;
  private codec?: string;
  private frame?: VideoFrame;
  private timestamp = 0;

  async decode(data: ArrayBuffer) {
    const payload = new Uint8Array(data, 8);
    const codec = avcCodec(payload);
    if (!this.decoder || this.codec !== codec) {
      this.close();
      this.codec = codec;
      this.decoder = new VideoDecoder({ output: frame => { this.frame?.close(); this.frame = frame; }, error: () => {} });
      this.decoder.configure({ codec, optimizeForLatency: true });
    }
    this.decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: this.timestamp++ * 33333, data: payload }));
    await this.decoder.flush();
    const frame = this.frame;
    this.frame = undefined;
    if (!frame) throw new Error('H.264 frame missing');
    return frame;
  }

  close() {
    if (this.decoder?.state !== 'closed') this.decoder?.close();
    this.decoder = undefined;
    this.frame?.close();
    this.frame = undefined;
  }
}
