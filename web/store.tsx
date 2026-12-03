import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button as RetroButton } from '@react95/core/Button';
import { Button, Frame } from './design';
import { errorText, request, rpc, toBase64 } from './api';
import type { AppAuthor, InstalledApp } from './api';
import { FilePicker } from './explorer';
import { Icon, applicationIcon } from './icons';
import { useUi } from './preferences';
import { useAudioLevel } from './audio-level';
import { useApplicationState, WebSessionFrame } from './workspace-state';
import { AppLoading } from './app-loading';

type Release = { id: string; name: string; description: string; version: string; author?: AppAuthor; icon?: string };
type Catalog = { available: Release[]; installed: InstalledApp[]; unavailable: boolean };
const adminSections: Record<string, string> = {
  'store:samba-dc': 'samba', 'store:firewall-manager': 'firewall', 'store:mail-server': 'mail',
  'store:disk-monitor': 'disks', 'store:server-services': 'services', 'store:package-manager': 'packages',
  'store:network-analyzer': 'network', 'store:configuration-editor': 'config',
  'store:docker-manager': 'docker', 'store:qemu-manager': 'qemu',
};
const hiddenCatalogApps = new Set(['server-services', 'samba-dc', 'qemu-manager', 'mail-server', 'firewall-manager']);
export type MediaFile = { token: string; name: string; type: string; preparing?: boolean };
export type DefaultPlayback = MediaFile & { path: string; manual?: boolean };
const mediaUrl = (token: string) => `${location.origin}/api/media/${token}`;
const playerMediaUrl = (token: string) => `${location.origin}/api/store/media/${token}`;

export function supportsMedia(file: MediaFile) {
  const probe = document.createElement('video');
  if (!probe.canPlayType(file.type)) return Promise.resolve(false);
  if (file.preparing) return Promise.resolve(true);
  return new Promise<boolean>(resolve => {
    function finish(supported: boolean) {
      clearTimeout(timeout);
      probe.onloadedmetadata = probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
      resolve(supported);
    }
    const timeout = window.setTimeout(() => finish(true), 8000);
    probe.onloadedmetadata = () => finish(true);
    probe.onerror = () => finish(false);
    probe.preload = 'metadata';
    probe.src = mediaUrl(file.token);
  });
}
const newer = (candidate: string, current: string) => {
  const old = current.split('.').map(Number);
  const comparison = candidate.split('.').map((part, index) => Number(part) - old[index]);
  return (comparison.find(value => value !== 0) ?? 0) > 0;
};

function AuthorLink({ author }: { author?: AppAuthor }) {
  const { t } = useUi();
  return author && <small className="store-author">{t('Автор')}: <a href={author.url} target="_blank" rel="noopener noreferrer">
    {author.name}
  </a></small>;
}

export function StorePane({ launch, changed }: { launch: (app: InstalledApp) => void; changed: () => void }) {
  const { t } = useUi();
  const [catalog, setCatalog] = useState<Catalog>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true); setStatus('');
    try {
      const result = await request<Catalog>('/api/store');
      setCatalog(result);
      if (result.unavailable) setStatus('Магазин приложений недоступен');
    }
    catch (error) { setStatus(errorText(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function modify(action: 'install' | 'remove', id: string, version?: string) {
    setBusy(true); setStatus('');
    try {
      const installed = await request<InstalledApp[]>('/api/store', { action, id, version });
      setCatalog(current => current && { ...current, installed });
      changed();
    } catch (error) { setStatus(errorText(error)); }
    finally { setBusy(false); }
  }

  const listing = (catalog?.available ?? []).filter(release => !hiddenCatalogApps.has(release.id));
  const delisted = (catalog?.installed ?? []).filter(app => !hiddenCatalogApps.has(app.id.slice(6)) &&
    !listing.some(release => app.id === `store:${release.id}`));
  return <Frame className="pane store-pane">
    <Frame className="control-strip store-toolbar">
      <Button disabled={busy} onClick={() => void refresh()}>{t('Обновить каталог')}</Button>
      <RetroButton as="a" className="cld-button" href="https://github.com/QueenDekim/CLD-OS-web-apps-SDK" target="_blank" rel="noopener noreferrer">
        {t('Предложить своё приложение')}
      </RetroButton>
    </Frame>
    <Frame className="inset scroll fill store-catalog">
      {listing.map(release => {
        const installed = catalog?.installed.find(app => app.id === `store:${release.id}`);
        const update = installed?.version && newer(release.version, installed.version);
        return <Frame className="store-release" key={release.id}>
          <Icon name={applicationIcon({ id: `store:${release.id}`, terminal: false, url: '/' })} source={release.icon ?? installed?.icon} size={32}/>
          <div><strong>{t(release.name)}</strong><div>{t(release.description)}</div><small>{t('Версия')} {release.version}
            {installed && ` · ${t('Установлена')} ${installed.version}`}</small><AuthorLink author={release.author ?? installed?.author}/></div>
          <Frame className="store-actions">
            {(!installed || update) && <Button disabled={busy} onClick={() => void modify('install', release.id, release.version)}>
              {t(installed ? 'Обновить' : 'Установить')}</Button>}
            {installed && <><Button onClick={() => launch(installed)}>{t('Открыть')}</Button>
              <Button disabled={busy} onClick={() => void modify('remove', release.id)}>{t('Удалить')}</Button></>}
          </Frame>
        </Frame>;
      })}
      {delisted.map(app => <Frame className="store-release" key={app.id}><Icon name={applicationIcon(app)} source={app.icon} size={32}/>
        <div><strong>{t(app.name)}</strong><AuthorLink author={app.author}/></div>
        <Frame className="store-actions"><Button onClick={() => launch(app)}>{t('Открыть')}</Button>
          <Button disabled={busy} onClick={() => void modify('remove', app.id.slice(6))}>{t('Удалить')}</Button></Frame></Frame>)}
    </Frame>
    <Frame className="status" role="status">{t(status || (busy ? 'Загрузка…' : 'Готово'))}</Frame>
  </Frame>;
}

type DocumentRequest = { id: string } & ({ action: 'open'; format?: 'media' } | { action: 'save'; name: string; contents: ArrayBuffer });
const documentLimit = 4 * 1024 * 1024;

type StoreFrameProps = {
  instance: string;
  appId: string; url: string; title: string; home: string; visible: boolean; playback?: DefaultPlayback;
  active: boolean; maximized: boolean;
  displayName: string;
  onPlayback: (file: DefaultPlayback) => void;
  onUnsupported: (playback: DefaultPlayback) => void;
};

export function StoreFrame(props: StoreFrameProps) {
  const [attempt, setAttempt] = useState(0);
  return <StoreFrameAttempt key={attempt} {...props} onRetry={() => setAttempt(value => value + 1)}/>;
}

function StoreFrameAttempt({ instance, appId, url, title, home, visible, active: foreground, maximized, playback, displayName,
  onPlayback, onUnsupported, onRetry }: StoreFrameProps & { onRetry: () => void }) {
  const { preferences, t } = useUi();
  const audio = useAudioLevel();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [instanceKey] = useState(() => crypto.randomUUID());
  const [channel, setChannel] = useState<MessagePort>();
  const [source, setSource] = useState<string>();
  const [webUrl, setWebUrl] = useState<string>();
  const [documentAccess, setDocumentAccess] = useState(false);
  const [failed, setFailed] = useState('');
  const [documentRequest, setDocumentRequest] = useState<DocumentRequest>();
  const pendingDocument = useRef<string>();
  const lastFolder = useRef(home);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [shown, setShown] = useState(false);
  const [ratingId, setRatingId] = useState<string | null>();
  const current = useRef({ playback, onUnsupported });
  current.current = { playback, onUnsupported };
  const restoring = useApplicationState(iframe, 'null', instance, channel);
  const { language, theme, text, icons } = preferences;
  const rankedGame = appId === 'store:klondike' || appId === 'store:freecell';
  const editImage = appId === 'store:paint';
  const binaryEditor = appId === 'store:binary-editor';
  const doom = appId === 'store:doom';
  const usesForm = ['store:samba-dc', 'store:binary-editor', 'store:internet-radio', 'store:irc-client', 'store:three-four-go'].includes(appId);
  const mediaDocument = documentRequest?.action === 'open' && documentRequest.format === 'media';

  useEffect(() => {
    let active = true;
    const slug = appId.slice(6);
    void request<{ entry: string; permissions?: string[]; webUrl?: string }>(url).then(({ entry, permissions, webUrl }) => {
      const entryUrl = new URL(entry, location.origin);
      const path = entryUrl.pathname.split('/');
      const localEntry = path.length === 5 || (path.length === 6 && /^[A-Za-z0-9_-]{43}$/.test(path[4]));
      if (entryUrl.origin !== location.origin || !localEntry || path[1] !== 'store-apps' ||
          path[2] !== slug || !/^\d{1,6}(\.\d{1,6}){2}$/.test(path[3]) || path.at(-1) !== 'index.html')
        throw new Error('Не удалось открыть приложение');
      if (webUrl) {
        const target = new URL(webUrl);
        if (target.protocol !== 'https:' || target.origin === location.origin || target.username || target.password)
          throw new Error('Некорректный адрес веб-приложения');
        if (active) setWebUrl(target.href);
        return;
      }
      entryUrl.searchParams.set('shell', location.origin);
      entryUrl.hash = instanceKey;
      if (active) {
        setDocumentAccess(permissions?.includes('documents') === true);
        setSource(entryUrl.href);
      }
    }).catch(error => { if (active) setFailed(errorText(error)); });
    return () => { active = false; };
  }, [url, appId, instanceKey]);

  useEffect(() => () => { pendingDocument.current = undefined; }, []);

  useEffect(() => {
    if ((!source && !webUrl) || (loaded && (ready || webUrl))) return;
    const timeout = window.setTimeout(() => setFailed('Приложение не завершило загрузку'), 45_000);
    return () => window.clearTimeout(timeout);
  }, [source, webUrl, loaded, ready]);

  useEffect(() => {
    if (shown || !loaded || !ready || restoring) return;
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [loaded, ready, restoring, shown]);

  useLayoutEffect(() => {
    let connected: MessagePort | undefined;
    function connect(event: MessageEvent) {
      if (event.origin !== 'null' || event.source !== iframe.current?.contentWindow ||
          event.data?.kind !== 'cld:connect' || event.data.key !== instanceKey || event.ports.length !== 1 || connected) return;
      connected = event.ports[0];
      setChannel(connected);
    }
    window.addEventListener('message', connect);
    return () => { window.removeEventListener('message', connect); connected?.close(); };
  }, [instanceKey]);

  useEffect(() => {
    if (!rankedGame) return;
    let active = true;
    void rpc<string>('profile', { action: 'rating-id' }).then(
      id => { if (active) setRatingId(id); }, () => { if (active) setRatingId(null); });
    return () => { active = false; };
  }, [rankedGame, instance]);

  useLayoutEffect(() => {
    if (!channel) return;
    const port = channel;
    function receive(event: MessageEvent) {
      if (event.data?.kind === 'cld:ready') { setReady(true); sendSettings(); }
      if (visible && document.activeElement === iframe.current && event.data?.kind === 'cld:keyboard-layout') {
        const { layout } = event.data;
        if (layout === 'RU' || layout === 'EN' || layout === null)
          window.dispatchEvent(new CustomEvent('cld:keyboard-layout', { detail: layout }));
      }
      if (visible && binaryEditor && event.data?.kind === 'cld:disassemble') {
        const { id, path, listing, offset, action, query, address } = event.data;
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return;
        const operation = typeof listing === 'string' && /^[a-f0-9]{32}$/.test(listing)
          ? action === 'address' && typeof address === 'string' && address.length <= 18 ? { action, listing, address }
            : action === 'symbols' && typeof query === 'string' && query.length <= 160 && Number.isSafeInteger(offset) && offset >= 0
              ? { action, listing, query, offset }
              : Number.isSafeInteger(offset) && offset >= 0 ? { action: 'page', listing, offset } : undefined
          : typeof path === 'string' && path.length <= 4096 ? { action: 'disassemble', path } : undefined;
        if (!operation) return;
        const reply = (result: object) => port.postMessage({ kind: 'cld:disassembly', id, ...result });
        void rpc('binary-tools', operation).then(value => reply({ value }), error => reply({ error: t(errorText(error)) }));
      }
      if (adminSections[appId] && event.data?.kind === 'cld:host-admin') {
        const { id, payload } = event.data;
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || !payload || typeof payload !== 'object') return;
        if (!visible && !['status', 'activity', 'job'].includes(payload.action)) return;
        const reply = (result: object) => port.postMessage({ kind: 'cld:host-admin-result', id, ...result });
        void rpc('host-admin', { payload: { ...payload, section: adminSections[appId] } }).then(value => reply({ value }),
          error => reply({ error: t(errorText(error)) }));
      }
      if (appId === 'store:association-editor' && event.data?.kind === 'cld:associations') {
        const { id, action, query, mime, desktopId } = event.data;
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || !['search', 'get', 'set'].includes(action)) return;
        const reply = (result: object) =>
          port.postMessage({ kind: 'cld:associations-result', id, ...result });
        void rpc('associations', { action, query, mime, desktopId }).then(value => reply({ value }),
          error => reply({ error: t(errorText(error)) }));
      }
      if (appId === 'store:character-map' && event.data?.kind === 'cld:fonts') {
        const reply = (data: object, transfers: Transferable[] = []) =>
          port.postMessage({ kind: 'cld:fonts-result', ...data }, transfers);
        const id = event.data.id;
        if (id === undefined) void rpc('fonts', { action: 'list' }).then(fonts => reply({ fonts }), error => reply({ error: errorText(error) }));
        else if (typeof id === 'string' && /^[0-9a-f]{24}$/.test(id)) {
          void fetch(`/api/font/${id}`).then(response => {
            if (!response.ok) throw new Error('Не удалось загрузить шрифт');
            return response.arrayBuffer();
          }).then(buffer => reply({ id, buffer }, [buffer]), error => reply({ id, error: errorText(error) }));
        }
      }
      if (event.data?.kind === 'cld:document') {
        const { id, action, format, name, contents } = event.data;
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || id === pendingDocument.current) return;
        const reject = (error: string) => port.postMessage({ kind: 'cld:document-result', id, error: t(error) });
        if (!documentAccess || !visible) return reject('Приложению недоступен выбор файлов');
        if (pendingDocument.current) return reject('Диалог выбора файла уже открыт');
        let next: DocumentRequest;
        if (action === 'open' && (format === undefined || format === 'media')) {
          next = { id, action, format };
        } else if (action === 'save' && format === undefined && typeof name === 'string' &&
                   name.length > 0 && name.length <= 255 && !/[\/\0]/.test(name) && contents instanceof ArrayBuffer) {
          if (contents.byteLength > documentLimit) return reject('Максимальный размер файла — 4 МиБ');
          next = { id, action, name, contents };
        } else return reject('Некорректный запрос');
        pendingDocument.current = id;
        setDocumentRequest(next);
      }
      const file = current.current.playback;
      if (documentAccess && file && !file.manual && event.data?.kind === 'cld:media-unsupported' && event.data.url === playerMediaUrl(file.token)) {
        current.current.onUnsupported(file);
      }
    }
    function sendSettings() {
      const player = ratingId ? { id: ratingId, name: displayName } : ratingId;
      port.postMessage({ kind: 'cld:settings', language, theme, text, icons, audio, documentFormats: documentAccess ? ['media'] : [],
        ...(rankedGame && { player }) });
    }
    port.addEventListener('message', receive);
    port.start();
    sendSettings();
    return () => port.removeEventListener('message', receive);
  }, [channel, language, theme, text, icons, audio, visible, documentAccess, binaryEditor, appId, rankedGame, ratingId, displayName, t]);

  useEffect(() => {
    if (channel && ready && documentAccess && playback) {
      channel.postMessage({ kind: 'cld:file', url: playerMediaUrl(playback.token), name: playback.name, autoplay: true });
    }
  }, [channel, playback, ready, documentAccess]);

  function finishDocument(data: object, transfers: Transferable[] = []) {
    if (!documentRequest || pendingDocument.current !== documentRequest.id) return;
    channel?.postMessage({ kind: 'cld:document-result', id: documentRequest.id, ...data }, transfers);
    pendingDocument.current = undefined;
    setDocumentRequest(undefined);
  }

  if (webUrl && !failed) return <Frame className="store-app-viewport fill">
    <WebSessionFrame instance={instance} title={title} url={webUrl} active={foreground} maximized={maximized}
      allowPointerLock onLoad={() => setLoaded(true)}/>
    {!loaded && <Frame className="store-app-loading"><AppLoading message="Загрузка…"/></Frame>}
  </Frame>;

  return <>
    {failed ? <Frame className="pane"><span role="alert">{t(failed)}</span>
      <Button onClick={onRetry}>{t('Повторить')}</Button></Frame>
      : <Frame className="store-app-viewport fill">
        {source && <iframe ref={iframe} className="web-app fill" src={source} title={title}
          onLoad={() => setLoaded(true)} style={shown ? undefined : { visibility: 'hidden' }}
          sandbox={['allow-scripts', doom && 'allow-pointer-lock', usesForm && 'allow-forms',
            appId === 'store:network-analyzer' && 'allow-downloads'].filter(Boolean).join(' ')}
          allow={['store:character-map', 'store:three-four-go'].includes(appId) ? 'clipboard-write *' : 'autoplay *'}
          referrerPolicy="no-referrer"/>}
        {!shown && <Frame className="store-app-loading"><AppLoading message="Загрузка…"/></Frame>}
      </Frame>}
    {documentRequest && <FilePicker home={home} picker={{ id: documentRequest.id, folder: lastFolder.current,
      title: documentRequest.action === 'save' ? 'Сохранение файла' : 'Открыть файл', save: documentRequest.action === 'save',
      name: documentRequest.action === 'save' ? documentRequest.name : undefined,
      media: mediaDocument,
      filters: editImage && !mediaDocument ? [[t('Изображения'), [[0, '*.png'], [0, '*.jpg'], [0, '*.jpeg'], [0, '*.webp'], [0, '*.bmp'], [0, '*.gif']]]] : undefined,
      cancel: () => finishDocument({}), choose: async ([path], _, replace) => {
        const separator = path.lastIndexOf('/');
        const name = path.slice(separator + 1);
        if (documentRequest.action === 'save') {
          if (editImage && !/\.png$/i.test(name)) throw new Error(t('Укажите имя файла с расширением .png'));
          await rpc('files', { action: replace ? 'replace' : 'write', path, content: toBase64(new Uint8Array(documentRequest.contents)) });
          finishDocument(binaryEditor ? { name, path } : { name });
        } else if (mediaDocument) {
          const file = await rpc<MediaFile>('media', { action: 'open', path });
          try {
            await rpc('media', { action: 'retain', id: file.token });
            if (pendingDocument.current === documentRequest.id) {
              onPlayback({ ...file, path, manual: true });
              finishDocument({ name: file.name, media: { kind: 'cld:file', name: file.name,
                url: playerMediaUrl(file.token), autoplay: true } });
              lastFolder.current = path.slice(0, separator) || '/';
              return;
            }
          } catch (error) {
            void rpc('media', { action: 'release', id: file.token }).catch(() => {});
            throw error;
          }
          void rpc('media', { action: 'release', id: file.token }).catch(() => {});
          return;
        } else {
          const data = await rpc<string>('files', { action: 'read', path });
          const contents = Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer;
          finishDocument(binaryEditor ? { name, path, contents } : { name, contents }, [contents]);
        }
        lastFolder.current = path.slice(0, separator) || '/';
      } }}/>}
  </>;
}
