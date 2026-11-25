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
  private configuration?: string;
  private pending?: { resolve: (frame: VideoFrame) => void; reject: (error: Error) => void };
  private timestamp = 0;

  async decode(data: ArrayBuffer) {
    const payload = new Uint8Array(data, 8);
    const codec = avcCodec(payload);
    const configuration = `${codec}:${new DataView(data).getUint32(4)}`;
    if (!this.decoder || this.configuration !== configuration || this.decoder.state === 'closed') {
      this.close();
      this.configuration = configuration;
      this.decoder = new VideoDecoder({
        output: frame => {
          const pending = this.pending;
          this.pending = undefined;
          if (pending) pending.resolve(frame);
          else frame.close();
        },
        error: error => {
          this.pending?.reject(error);
          this.pending = undefined;
        },
      });
      this.decoder.configure({ codec, optimizeForLatency: true });
    }
    const decoder = this.decoder;
    return new Promise<VideoFrame>((resolve, reject) => {
      this.pending = { resolve, reject };
      try {
        this.timestamp = Math.max(this.timestamp + 1, Math.round(performance.now() * 1000));
        decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: this.timestamp, data: payload }));
      } catch (error) {
        this.pending = undefined;
        reject(error);
      }
    });
  }

  close() {
    if (this.decoder?.state !== 'closed') this.decoder?.close();
    this.decoder = undefined;
    this.pending?.reject(new Error('H.264 decoder closed'));
    this.pending = undefined;
  }
}
