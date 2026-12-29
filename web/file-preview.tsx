import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { rpc, errorText, type FileEntry } from './api';
import { Button, Frame, TitleBar } from './design';
import { Icon, fileIcon } from './icons';
import { useUi } from './preferences';
import { MediaLocked } from './private-media';
import { useAudioLevel } from './audio-level';

const Code = lazy(() => import('./preview-code'));
const Pdf = lazy(() => import('./preview-pdf'));
const MiB = 1024 ** 2;
const decode = (raw: string) => Uint8Array.from(atob(raw), c => c.charCodeAt(0));

async function read(entry: FileEntry, limit: number, signal: AbortSignal) {
  if (entry.size <= 4 * MiB) {
    const data = await rpc<string>('files', { action: 'read', path: entry.path });
    return decode(data).subarray(0, limit);
  }
  const bytes = new Uint8Array(Math.min(entry.size, limit));
  for (let offset = 0; offset < bytes.length;) {
    signal.throwIfAborted();
    const length = Math.min(MiB, bytes.length - offset);
    const chunk = decode(await rpc<string>('files', { action: 'preview', path: entry.path, offset, length }));
    bytes.set(chunk, offset);
    if (chunk.length < length) return bytes.slice(0, offset + chunk.length);
    offset += length;
  }
  return bytes;
}

type View = { kind: 'folder'; files: number; folders: number }
  | { kind: 'text' | 'code' | 'error' | 'archive' | 'hex'; text: string; clipped?: boolean }
  | { kind: 'image' | 'audio' | 'video'; url: string }
  | { kind: 'pdf'; bytes: Uint8Array };

function hex(bytes: Uint8Array) {
  const lines = [];
  for (let i = 0; i < Math.min(bytes.length, 4096); i += 8) {
    lines.push(i.toString(16).padStart(6, '0') + '  ' +
      Array.from(bytes.subarray(i, i + 8), b => b.toString(16).padStart(2, '0')).join(' '));
  }
  return { kind: 'hex', text: lines.join('\n'), clipped: bytes.length > 4096 } as const;
}

async function load(entry: FileEntry, signal: AbortSignal): Promise<View> {
  const { name, path, mime = '' } = entry;
  const icon = fileIcon(name);
  if (entry.directory) {
    try {
      const counts = await rpc<{ files: number; folders: number }>('files', { action: 'counts', path });
      return { kind: 'folder', ...counts };
    } catch (error) {
      // Sessions started before the counts RPC keep their original worker until sign-out.
      if (!errorText(error).includes('Неизвестная файловая операция')) throw error;
      const entries = await rpc<FileEntry[]>('files', { action: 'list', path });
      const folders = entries.filter(item => item.directory).length;
      return { kind: 'folder', folders, files: entries.length - folders };
    }
  }
  if (/^(audio|video)\//.test(mime) || icon === 'audio' || icon === 'video') {
    const { token, type } = await rpc<{ token: string; type: string }>('media', { action: 'open', path });
    const release = () => { void rpc('media', { action: 'release', id: token }).catch(() => {}); };
    if (signal.aborted) release();
    else signal.addEventListener('abort', release, { once: true });
    return { kind: type.startsWith('audio/') ? 'audio' : 'video', url: '/api/media/' + token };
  }
  const image = mime.startsWith('image/') || icon === 'image' || /\.(avif|ico|svg)$/i.test(name);
  const pdf = /\.pdf$/i.test(name);
  const zip = /\.(zip|jar|apk|epub|docx|xlsx|pptx|od[tsp])$/i.test(name);
  const full = image || pdf || zip;
  if (full && entry.size > 32 * MiB) return { kind: 'error', text: '> 32 MiB' };
  const bytes = await read(entry, full ? 32 * MiB : 256 * 1024, signal);
  signal.throwIfAborted();
  if (pdf) return { kind: 'pdf', bytes };
  if (image) {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'image/' + name.split('.').pop() }));
    signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
    return { kind: 'image', url };
  }
  if (zip) return (await import('./preview-archive')).previewArchive(bytes, name);
  const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : '';
  if (!utf16 && bytes.subarray(0, 4096).includes(0)) return hex(bytes);
  const text = new TextDecoder(utf16 || 'utf-8').decode(bytes);
  if (text.slice(0, 512).split('\uFFFD').length > 20) return hex(bytes);
  return { kind: /\.(txt|log|nfo|csv|tsv)$/i.test(name) ? 'text' : 'code', text, clipped: bytes.length < entry.size };
}

function Content({ entry }: { entry: FileEntry }) {
  const { t } = useUi();
  const audio = useAudioLevel();
  const player = useRef<HTMLMediaElement | null>(null);
  const [view, setView] = useState<View>();
  useEffect(() => {
    const job = new AbortController();
    const timer = setTimeout(() => {
      void load(entry, job.signal).then(result => {
        if (!job.signal.aborted) setView(result);
      }, e => {
        if (!job.signal.aborted) setView({ kind: 'error', text: errorText(e) });
      });
    }, 140);
    return () => { clearTimeout(timer); job.abort(); };
  }, [entry]);
  useEffect(() => { if (player.current) player.current.volume = audio.volume / 100; }, [view, audio.volume]);
  const failed = () => setView({ kind: 'error', text: t('Формат не поддерживается') });
  if (entry.directory) return <Frame className="folder-summary">
    <Icon name="folder" size={48}/>
    <b>{entry.name}</b>
    <dl><dt>{t('Права')}</dt><dd><code>{entry.mode}</code></dd>
      {view?.kind === 'folder' && <>
        <dt>{t('Файлов')}</dt><dd>{view.files.toLocaleString()}</dd>
        <dt>{t('Папок')}</dt><dd>{view.folders.toLocaleString()}</dd>
      </>}
    </dl>
    {!view ? t('Загрузка…') : view.kind === 'error' ? view.text : null}
  </Frame>;
  if (!view) return <span>{t('Загрузка…')}</span>;
  if (view.kind === 'image') return <img src={view.url} alt={entry.name} onError={failed}/>;
  if (view.kind === 'audio' || view.kind === 'video') {
    const Player = view.kind;
    return <Player ref={node => { player.current = node; }} controls controlsList="nodownload" preload="metadata"
      src={view.url} muted={audio.muted} playsInline onError={failed}/>;
  }
  if (view.kind === 'pdf') return <Pdf bytes={view.bytes}/>;
  if (!('text' in view)) return null;
  return <>
    {view.kind === 'code' ? <Code name={entry.name} text={view.text}/> :
      <pre className={'preview-' + view.kind}>{view.text}</pre>}
    {view.clipped && <small>{t('Показана часть файла')}</small>}
  </>;
}

export default function FilePreview({ entries, width, resize, close }: {
  entries: FileEntry[]; width: number; resize: (width: number) => void; close: () => void;
}) {
  const { t } = useUi();
  const locked = useContext(MediaLocked);
  const file = entries.length === 1 ? entries[0] : undefined;
  return <>
    <Frame className="explorer-split preview-split" role="separator" aria-orientation="vertical"
      tabIndex={0} aria-label={t('Ширина предпросмотра')} aria-valuenow={width} aria-valuemin={160}
      onDoubleClick={() => resize(270)}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
        if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        resize(Math.max(160, Math.min(e.currentTarget.parentElement!.clientWidth * .6,
          e.currentTarget.nextElementSibling!.clientWidth + (e.key === 'ArrowLeft' ? 10 : -10))));
      }}
      onPointerDown={(e: React.PointerEvent<HTMLElement>) => { if (!e.button) e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e: React.PointerEvent<HTMLElement>) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const body = e.currentTarget.parentElement!;
        const box = body.getBoundingClientRect();
        resize(Math.round(Math.max(160, Math.min(body.clientWidth * .6, (box.right - e.clientX) * body.clientWidth / box.width - 3))));
      }}/>
    <Frame className="file-preview" aria-label={t('Предпросмотр')} onContextMenu={(e: React.MouseEvent) => e.preventDefault()}>
      <Frame className="preview-heading">
        <Icon name={file ? fileIcon(file.name, file.directory) : 'image'} size={16}/>
        <b title={file?.name}>{file?.name ?? t('Предпросмотр')}</b>
        <TitleBar.Close aria-label={t('Скрыть предпросмотр')} onClick={close}/>
      </Frame>
      <Frame className="inset fill preview-content">
        <Suspense fallback={<span>{t('Загрузка…')}</span>}>
          {!locked && (file ? <Content key={file.path} entry={file}/> : <span>{entries.length ? t('Выбрано:') + ' ' + entries.length : t('Выберите файл')}</span>)}
        </Suspense>
      </Frame>
      {file && <small>{file.directory ? t('Папка') : (file.mime || t('Файл')) + ' · ' + file.size.toLocaleString() + ' ' + t('байт')}</small>}
    </Frame>
  </>;
}
