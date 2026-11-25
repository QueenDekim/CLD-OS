import { useEffect, useRef, useState } from 'react';
import { Systray220 } from '@react95/icons/Systray220';
import { Systray221 } from '@react95/icons/Systray221';
import { Button } from './design';
import { errorText, stream } from './api';
import { useUi } from './preferences';

type Playback = { context: AudioContext; socket?: WebSocket; output?: AudioWorkletNode; decoder?: AudioDecoder };
const opusConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 };

export function SessionSound({ onError }: { onError: (text: string) => void }) {
  const { t } = useUi();
  const playback = useRef<Playback>();
  const preferPcm = useRef(false);
  const [enabled, setEnabled] = useState(false);
  const [opening, setOpening] = useState(false);

  function stop(play = playback.current) {
    if (!play || playback.current !== play) return;
    playback.current = undefined;
    play.socket?.close();
    if (play.decoder && play.decoder.state !== 'closed') play.decoder.close();
    play.output?.disconnect();
    void play.context.close().catch(() => {});
  }

  useEffect(() => () => stop(), []);

  async function toggle() {
    if (playback.current) {
      stop();
      setEnabled(false);
      setOpening(false);
      return;
    }
    let play: Playback | undefined;
    try {
      setOpening(true);
      const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      play = { context };
      playback.current = play;
      await context.resume();
      await context.audioWorklet.addModule(new URL('./audio-worklet.js', import.meta.url));
      if (playback.current !== play) return;
      const output = new AudioWorkletNode(context, 'cld-session-mixer', { numberOfInputs: 0, outputChannelCount: [2] });
      output.connect(context.destination);
      play.output = output;
      const current = play;
      let ready = false;
      function opened() {
        if (ready) return;
        ready = true;
        setOpening(false); setEnabled(true);
      }
      const failed = (message?: string) => {
        if (playback.current !== current) return;
        stop(current);
        setEnabled(false);
        setOpening(false);
        if (message) onError(message);
      };
      const supported = !preferPcm.current && typeof AudioDecoder !== 'undefined' &&
        await AudioDecoder.isConfigSupported(opusConfig).then(result => result.supported, () => false);
      if (playback.current !== current) return;
      if (supported) {
        const decoder = new AudioDecoder({ output: audio => {
          try {
            const left = new Float32Array(audio.numberOfFrames);
            const right = new Float32Array(audio.numberOfFrames);
            audio.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
            if (audio.numberOfChannels === 2) audio.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
            else right.set(left);
            output.port.postMessage({ left, right }, [left.buffer, right.buffer]);
            opened();
          } catch (error) { preferPcm.current = true; failed(errorText(error)); }
          finally { audio.close(); }
        }, error: error => { preferPcm.current = true; failed(errorText(error)); } });
        decoder.configure(opusConfig);
        current.decoder = decoder;
      }
      const socket = stream('audio', 'mix', { codec: current.decoder ? 'opus' : 'pcm', version: '2' });
      play.socket = socket;
      let timestamp = 0;
      socket.onmessage = ({ data }) => {
        if (typeof data === 'string') {
          const status = JSON.parse(data);
          if (status.error) failed(status.error);
          else if (status.reset) {
            output.port.postMessage('reset');
            if (current.decoder?.state === 'configured') {
              current.decoder.reset(); current.decoder.configure(opusConfig);
            }
          }
        } else if (current.decoder?.state === 'configured') {
          current.decoder.decode(new EncodedAudioChunk({ data, timestamp, duration: 20_000, type: 'key' }));
          timestamp += 20_000;
        } else {
          opened();
          output.port.postMessage(data, [data]);
        }
      };
      socket.onclose = () => failed('Поток звука отключён');
    } catch (error) {
      if (play) stop(play);
      setOpening(false);
      onError(errorText(error));
    }
  }

  const label = t(opening ? 'Подключение звука' : enabled ? 'Выключить звук' : 'Включить звук');
  const SoundIcon = enabled ? Systray220 : Systray221;
  return <Button className="tray-icon sound-icon" title={label} aria-label={label} aria-pressed={enabled}
    onClick={() => void toggle()}><SoundIcon variant="16x16_4" aria-hidden="true"/></Button>;
}
