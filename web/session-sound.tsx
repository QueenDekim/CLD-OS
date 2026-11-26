import { useEffect, useRef, useState } from 'react';
import { Systray220 } from '@react95/icons/Systray220';
import { Systray221 } from '@react95/icons/Systray221';
import { Range } from '@react95/core/Range';
import { Button } from './design';
import { errorText, rpc, stream } from './api';
import { useUi } from './preferences';
import { setAudioLevel, useAudioLevel } from './audio-level';

type Playback = { context: AudioContext; socket?: WebSocket; output?: AudioWorkletNode; gain?: GainNode; decoder?: AudioDecoder };
const opusConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 };

export function SessionSound({ onError }: { onError: (text: string) => void }) {
  const { t } = useUi();
  const playback = useRef<Playback>();
  const preferPcm = useRef(false);
  const [opening, setOpening] = useState(false);
  const { volume, muted } = useAudioLevel();
  const changed = useRef(false);
  const level = useRef(100);
  const pending = useRef<number>();
  const timer = useRef<number>();

  function applyVolume(value: number) {
    level.current = value;
    setAudioLevel({ volume: value });
    if (playback.current?.gain) {
      const { gain, context } = playback.current;
      gain.gain.setTargetAtTime(value / 100, context.currentTime, .015);
    }
  }

  function saveVolume() {
    window.clearTimeout(timer.current);
    const value = pending.current;
    pending.current = undefined;
    if (value !== undefined) void rpc('audio-volume', { action: 'set', value }, true).catch(error => onError(errorText(error)));
  }

  function stop(play = playback.current) {
    if (!play || playback.current !== play) return;
    playback.current = undefined;
    play.socket?.close();
    if (play.decoder && play.decoder.state !== 'closed') play.decoder.close();
    play.output?.disconnect();
    play.gain?.disconnect();
    void play.context.close().catch(() => {});
  }

  useEffect(() => {
    let mounted = true;
    void rpc<number>('audio-volume', { action: 'get' }).then(value => {
      if (mounted && !changed.current) applyVolume(value);
    }).catch(() => {});
    window.addEventListener('pagehide', saveVolume);
    return () => {
      mounted = false;
      window.removeEventListener('pagehide', saveVolume);
      saveVolume();
      stop();
      setAudioLevel();
    };
  }, []);

  useEffect(() => {
    if (muted) return;
    const activate = (event: Event) => {
      if (!event.isTrusted || (event.target instanceof Element && event.target.closest('.sound-icon'))) return;
      document.removeEventListener('pointerdown', activate, true);
      document.removeEventListener('keydown', activate, true);
      void start();
    };
    document.addEventListener('pointerdown', activate, true);
    document.addEventListener('keydown', activate, true);
    return () => {
      document.removeEventListener('pointerdown', activate, true);
      document.removeEventListener('keydown', activate, true);
    };
  }, [muted]);

  async function start() {
    if (playback.current) return;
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
      const gain = context.createGain();
      gain.gain.value = level.current / 100;
      output.connect(gain).connect(context.destination);
      play.output = output;
      play.gain = gain;
      const current = play;
      let ready = false;
      function opened() {
        if (ready) return;
        ready = true;
        setOpening(false);
      }
      const failed = (message?: string) => {
        if (playback.current !== current) return;
        stop(current);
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

  const label = t(muted ? 'Включить звук' : 'Выключить звук');
  const SoundIcon = muted ? Systray221 : Systray220;
  return <>
    <Button className="tray-icon sound-icon" title={opening ? t('Подключение звука') : label} aria-label={label} aria-pressed={!muted}
      onClick={() => {
        setAudioLevel({ muted: !muted });
        if (muted) void start();
        else { stop(); setOpening(false); }
      }}><SoundIcon variant="16x16_4" aria-hidden="true"/></Button>
    <Range className="tray-volume" title={`${t('Громкость')} ${volume}%`} aria-label={t('Громкость')}
      value={volume} min={0} max={100} disabled={muted} onInput={event => {
        const value = Number(event.currentTarget.value);
        changed.current = true;
        applyVolume(value);
        pending.current = value;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(saveVolume, 250);
      }}/>
  </>;
}
