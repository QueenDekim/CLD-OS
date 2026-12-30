import { FrameMedia, MediaLocked } from './private-media';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button as RetroButton } from '@react95/core/Button';
import { Button, Frame } from './design';
import { errorText, request, rpc, toBase64 } from './api';
import type { AppAuthor, InstalledApp } from './api';
import { FilePicker } from './explorer';
import { Icon, applicationIcon } from './icons';
import { activeLayout } from './keyboard-layout';
import { association } from './associations';
import { useUi } from './preferences';
import { useAudioLevel } from './audio-level';
import { useApplicationState, WebSessionFrame } from './workspace-state';
import { AppLoading } from './app-loading';

type Release = { id: string; name: string; description: string; version: string; author?: AppAuthor; coauthors?: AppAuthor[]; icon?: string };
type Catalog = { available: Release[]; installed: InstalledApp[]; unavailable: boolean };
const adminSections: Record<string, string> = {
  'store:samba-dc': 'samba', 'store:firewall-manager': 'firewall', 'store:mail-server': 'mail',
  'store:disk-monitor': 'disks', 'store:server-services': 'services', 'store:package-manager': 'packages',
  'store:network-analyzer': 'network', 'store:configuration-editor': 'config',
  'store:docker-manager': 'docker', 'store:qemu-manager': 'qemu',
};
const hiddenCatalogApps = new Set(['server-services', 'samba-dc', 'qemu-manager', 'mail-server', 'firewall-manager']);
export type MediaFile = { token: string; name: string; type: string; preparing?: boolean };
export type DefaultPlayback = MediaFile & { path: string; manual?: boolean; mediaId?: string };
const mediaUrl = (token: string) => `${location.origin}/api/media/${token}`;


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

function AuthorLink({ author }: { author: AppAuthor }) {
  return <a href={author.url} target="_blank" rel="noopener noreferrer">{author.name}</a>;
}

function Credits({ author, coauthors }: Pick<Release, 'author' | 'coauthors'>) {
  const { t } = useUi();
  const people = author ? [author, ...(coauthors ?? [])] : coauthors ?? [];
  return people.length ? <small className="store-author">{t('Автор')}: {
    people.map((profile, index) => <span key={index}>{index > 0 && ', '}<AuthorLink author={profile}/></span>)
  }</small> : null;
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
          <Icon name="web" source={release.icon ?? installed?.icon} size={32}/>
          <div><strong>{t(release.name)}</strong><div>{t(release.description)}</div><small>{t('Версия')} {release.version}
            {installed && ` · ${t('Установлена')} ${installed.version}`}</small><Credits author={release.author ?? installed?.author}
              coauthors={release.coauthors ?? installed?.coauthors}/></div>
          <Frame className="store-actions">
            {(!installed || update) && <Button disabled={busy} onClick={() => void modify('install', release.id, release.version)}>
              {t(installed ? 'Обновить' : 'Установить')}</Button>}
            {installed && <><Button onClick={() => launch(installed)}>{t('Открыть')}</Button>
              <Button disabled={busy} onClick={() => void modify('remove', release.id)}>{t('Удалить')}</Button></>}
          </Frame>
        </Frame>;
      })}
      {delisted.map(app => <Frame className="store-release" key={app.id}><Icon name={applicationIcon(app)} source={app.icon} size={32}/>
        <div><strong>{t(app.name)}</strong><Credits author={app.author} coauthors={app.coauthors}/></div>
        <Frame className="store-actions"><Button onClick={() => launch(app)}>{t('Открыть')}</Button>
          <Button disabled={busy} onClick={() => void modify('remove', app.id.slice(6))}>{t('Удалить')}</Button></Frame></Frame>)}
    </Frame>
    <Frame className="status" role="status">{t(status || (busy ? 'Загрузка…' : 'Готово'))}</Frame>
  </Frame>;
}

type DocumentRequest = { id: string } & ({ action: 'open'; format?: 'media'; stream?: boolean } | { action: 'save'; name: string; contents: ArrayBuffer });
const documentLimit = 4 * 1024 * 1024;

type StoreFrameProps = {
  onSystemCall?: (kind: string) => void;
  preview?: { js: string; css: string; module?: boolean; documents: boolean };
  instance: string;
  documentPath?: string; appId: string; url: string; title: string; home: string; visible: boolean; playback?: DefaultPlayback;
  active: boolean; maximized: boolean;
  displayName: string;
  onPlayback: (file: DefaultPlayback) => void;
  onUnsupported: (playback: DefaultPlayback) => void;
};

export function StoreFrame(props: StoreFrameProps) {
  const [attempt, setAttempt] = useState(0);
  const locked = useContext(MediaLocked);
  const [media, setMedia] = useState(false);
  if (locked && (media || props.playback)) return null;
  return <StoreFrameAttempt key={attempt} {...props} markMedia={setMedia} onRetry={() => setAttempt(value => value + 1)}/>;
}

function StoreFrameAttempt({ documentPath, markMedia, onSystemCall, preview, instance, appId, url, title, home, visible, active: foreground, maximized, playback, displayName,
  onPlayback, onUnsupported, onRetry }: StoreFrameProps & { markMedia: (active: boolean) => void; onRetry: () => void }) {
  const { preferences, t } = useUi();
  const audio = useAudioLevel();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [delivery] = useState(() => new FrameMedia());
  const initialDocument = useRef(documentPath);
  const streamSupport = useRef(false);
  useLayoutEffect(() => () => delivery.cancel(), [delivery]);
  const [instanceKey] = useState(() => crypto.randomUUID());
  const [channel, setChannel] = useState<MessagePort>();
  const [source, setSource] = useState<string>();
  const project = useRef<{ js: string; css: string; module?: boolean }>();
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
  const restoring = useApplicationState(iframe, 'null', preview ? '' : instance, channel);
  const { language, theme, text, icons } = preferences;
  const rankedGame = appId === 'store:klondike' || appId === 'store:freecell';
  const editImage = appId === 'store:paint';
  const binaryEditor = appId === 'store:binary-editor';
  const doom = appId === 'store:doom';
  const usesForm = ['store:samba-dc', 'store:binary-editor', 'store:internet-radio', 'store:irc-client', 'store:three-four-go'].includes(appId);
  const mediaDocument = documentRequest?.action === 'open' && documentRequest.format === 'media';

  useEffect(() => {
    let active = true;
    if (preview) {
      project.current = preview;
      setDocumentAccess(preview.documents);
      const page = preview.module ? 'package' : 'index';
      setSource('/store-apps/_studio/' + page + '.html?' + (preview.documents ? 'documents=1&' : '') + 'shell=' + encodeURIComponent(location.origin) + '#' + instanceKey);
      return;
    }
    if (appId.startsWith('studio:')) {
      const id = appId.slice(7);
      void request<{ bundle: { js: string; css: string; module?: boolean }; permissions: string[] }>(
        '/api/studio/run/' + encodeURIComponent(id)).then(result => {
        if (!active) return;
        project.current = result.bundle;
        setDocumentAccess(result.permissions.includes('documents'));
        const page = result.bundle.module ? 'package' : 'index';
        setSource('/store-apps/_studio/' + page + '.html?' + (result.permissions.includes('documents') ? 'documents=1&' : '') + 'shell=' + encodeURIComponent(location.origin) + '#' + instanceKey);
      }).catch(error => { if (active) setFailed(errorText(error)); });
      return () => { active = false; };
    }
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
      // Older immutable entry documents cached the previous media CSP for one year.
      if (permissions?.includes('documents')) entryUrl.searchParams.set('documents', '2');
      entryUrl.hash = instanceKey;
      if (active) {
        setDocumentAccess(permissions?.includes('documents') === true);
        setSource(entryUrl.href);
      }
    }).catch(error => { if (active) setFailed(errorText(error)); });
    return () => { active = false; };
  }, [url, appId, instanceKey, preview]);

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
          event.data?.key !== instanceKey || event.ports.length !== 1 || connected) return;
      if (event.data.kind === 'studio:package' && project.current?.module) {
        event.ports[0].postMessage(project.current);
        event.ports[0].close();
        return;
      }
      if (event.data.kind !== 'cld:connect') return;
      connected = event.ports[0];
      if (project.current && !project.current.module) connected.postMessage({ kind: 'studio:build', bundle: project.current });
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
      if (onSystemCall && typeof event.data?.kind === 'string' && /^cld:[\w:-]{1,72}$/.test(event.data.kind))
        onSystemCall(event.data.kind === 'cld:document' && ['open', 'save'].includes(event.data.action)
          ? 'cld:document.' + event.data.action : event.data.kind);
      if (event.data?.kind === 'cld:ready') {
        streamSupport.current = event.data.mediaStream === 1;
        setReady(true);
        sendSettings();
      }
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
      if (appId === 'store:internet-radio' && event.data?.kind === 'cld:host-admin') {
        const { id, payload } = event.data;
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)
          || !['radio-list', 'radio-add', 'radio-remove', 'radio-stream'].includes(payload?.action)
          || (!visible && payload.action !== 'radio-list')) return;
        const reply = (result: object) => port.postMessage({ kind: 'cld:host-admin-result', id, ...result });
        void request('/api/store/radio', payload).then(value => reply({ value }),
          error => reply({ error: errorText(error) }));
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
        void (action === 'search' ? rpc('associations', { action, query }) : association({ action, mime, desktopId })).then(value => reply({ value }),
          error => reply({ error: t(errorText(error)) }));
      }
      if (appId === 'store:yandex-music-95' && event.data?.kind === 'cld:yandex-music') {
        const { id, payload } = event.data;
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !payload || typeof payload !== 'object') return;
        const reply = (result: object) => port.postMessage({ kind: 'cld:yandex-music-result', id, ...result });
        if (payload.action === 'save-download') {
          const { path, name } = payload;
          if (!visible || typeof path !== 'string' || !/^\/api\/store\/yandex-music\/audio\/[A-Za-z0-9_-]{32}$/.test(path)
            || typeof name !== 'string' || !/^[^<>:"/\\|?*\p{Cc}]{1,100}\.mp3$/u.test(name)) {
            reply({ error: t('Invalid track download') });
            return;
          }
          const link = document.createElement('a');
          link.href = path;
          link.download = name;
          link.click();
          reply({ value: true });
          return;
        }
        void request('/api/store/yandex-music', payload).then(value => reply({ value }), error => reply({ error: errorText(error) }));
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
        if (format === 'media' && !streamSupport.current) return reject('Update the app SDK to open media');
        if (!documentAccess || !visible) return reject('Приложению недоступен выбор файлов');
        if (pendingDocument.current) return reject('Диалог выбора файла уже открыт');
        if (initialDocument.current && action === 'open' && format === undefined) {
          const path = initialDocument.current;
          initialDocument.current = undefined;
          pendingDocument.current = id;
          void rpc<string>('files', { action: 'read', path }).then(data => {
            const contents = Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer;
            port.postMessage({ kind: 'cld:document-result', id, contents, name: path.split('/').pop(),
              ...(binaryEditor && { path }) }, [contents]);
          }).catch(error => reject(errorText(error))).finally(() => { pendingDocument.current = undefined; });
          return;
        }
        let next: DocumentRequest;
        if (action === 'open' && (format === undefined || format === 'media')) {
          next = { id, action, format, stream: event.data.stream === true };
        } else if (action === 'save' && format === undefined && typeof name === 'string' &&
                   name.length > 0 && name.length <= 255 && !/[\/\0]/.test(name) && contents instanceof ArrayBuffer) {
          if (contents.byteLength > documentLimit) return reject('Максимальный размер файла — 4 МиБ');
          next = { id, action, name, contents };
        } else return reject('Некорректный запрос');
        pendingDocument.current = id;
        setDocumentRequest(next);
      }
      const file = current.current.playback;
      if (documentAccess && file && !file.manual && event.data?.kind === 'cld:media-unsupported' && delivery.handle && event.data.handle === delivery.handle) {
        current.current.onUnsupported(file);
      }
    }
    function sendSettings() {
      const player = ratingId ? { id: ratingId, name: displayName } : ratingId;
      port.postMessage({ kind: 'cld:settings', keyboardLayout: activeLayout(), launchDocument: documentAccess && !!initialDocument.current, language, theme, text, icons, audio, documentFormats: documentAccess && streamSupport.current ? ['media'] : [],
        ...(rankedGame && { player }) });
    }
    port.addEventListener('message', receive);
    port.start();
    sendSettings();
    window.addEventListener('cld:layout-override', sendSettings);
    return () => {
      window.removeEventListener('cld:layout-override', sendSettings);
      port.removeEventListener('message', receive);
    };
  }, [onSystemCall, channel, language, theme, text, icons, audio, visible, documentAccess, binaryEditor, appId, rankedGame, ratingId, displayName, t]);

  useEffect(() => {
    if (channel && ready && documentAccess && playback) {
      if (!streamSupport.current) { setFailed('Update the app SDK to open media'); return; }
      markMedia(true);
      void delivery.deliver(channel, playback);
    }
  }, [channel, playback, ready, documentAccess, delivery, markMedia]);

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
            appId === 'store:network-analyzer' && 'allow-downloads',
            appId === 'store:yandex-music-95' && 'allow-popups allow-popups-to-escape-sandbox'].filter(Boolean).join(' ')}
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
            if (channel && iframe.current && pendingDocument.current === documentRequest.id) {
              markMedia(true);
              const selected = { ...file, path, manual: true, mediaId: crypto.randomUUID() };
              void delivery.deliver(channel, selected, documentRequest.id, documentRequest.stream);
              onPlayback(selected);
              pendingDocument.current = undefined;
              setDocumentRequest(undefined);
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
