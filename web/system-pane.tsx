import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Avatar } from '@react95/core/Avatar';
import { Dropdown } from '@react95/core/Dropdown';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { Button, Frame, TextInput } from './design';
import { AccountProfileDialog } from './account-profile';
import { errorText, rpc, subscribe } from './api';
import type { AccountProfile, Identity } from './api';
import { DesktopDialog, ErrorAlert } from './dialog';
import type { DialogRequest } from './dialog';
import { Icon } from './icons';
import { useUi } from './preferences';
import { useWindowState } from './workspace-state';
import { useFollowTail } from './follow-tail';

const sections = [
  ['info', 'Обзор'], ['processes', 'Процессы'], ['services', 'Службы'], ['packages', 'Пакеты'],
  ['network', 'Сеть'], ['storage', 'Диски'], ['users', 'Пользователи'], ['groups', 'Группы'], ['logs', 'Журнал'],
] as const;
type View = typeof sections[number][0];
type Process = { pid: number; username: string; state: string; cpu: string; memory: string; name: string; started: string | null };
type Service = { name: string; load: string; active: string; state: string; enabled?: string; description: string };
type Package = { name: string; version: string; architecture: string };
type Adapter = { name: string; physical: boolean; up: boolean; state: string; mac: string; addresses: string[] };
type Disk = { path: string; name: string; size: number; type: string; model: string | null; filesystem: string | null; mounts: string[]; depth: number };
type User = { username: string; uid: number; gid: number; home: string; shell: string; displayName: string; editable: boolean };
type Group = { name: string; gid: number; members: string[] };
type SystemInfo = { host: string; os: string; kernel: string; uptime: number; load: number[]; memory: string };
type Inventory = { info: SystemInfo; processes: { rows: Process[]; signals: string[] }; services: Service[]; packages: Package[];
  network: Adapter[]; storage: Disk[]; users: User[]; groups: Group[] };
type Entry = { id: string; time: number; priority: number; unit: string; source: string; message: string };

function LiveOutput({ text }: { text: string }) {
  const { t } = useUi();
  const tail = useFollowTail<HTMLPreElement>(text);
  return <Frame className="system-job">
    <pre className="scroll" ref={tail.ref} onScroll={tail.scroll} role="log" tabIndex={0}>{t(text)}</pre>
    {!tail.following && <Button onClick={tail.jump}>{t('В конец')}</Button>}
  </Frame>;
}

function Journal({ unit }: { unit?: string }) {
  const { t, preferences } = useUi();
  const [entries, setEntries] = useState<Entry[]>();
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [priority, setPriority] = useState(0);
  const [revision, refresh] = useState(0);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    setEntries(undefined); setProblem('');
    return subscribe<Entry[]>('logs', batch => {
      setEntries(current => {
        const rows = new Map((current ?? []).map(entry => [entry.id, entry]));
        for (const entry of batch) rows.set(entry.id, entry);
        return [...rows.values()].slice(-5000);
      });
    }, setProblem, unit ? { unit } : undefined);
  }, [revision, unit]);

  const levels = ['Любая важность', 'До ошибок', 'До предупреждений', 'До уведомлений', 'До информационных'];
  const level = [7, 3, 4, 5, 6][priority];
  const queryTerm = query.trim().toLocaleLowerCase();
  const sourceTerm = source.trim().toLocaleLowerCase();
  const shown = entries?.filter(row => row.priority <= level && row.message.toLocaleLowerCase().includes(queryTerm)
    && (row.unit + ' ' + row.source).toLocaleLowerCase().includes(sourceTerm));
  const tail = useFollowTail<HTMLDivElement>(shown);
  const stamp = new Intl.DateTimeFormat(preferences.language === 'ru' ? 'ru-RU' : 'en-GB',
    { dateStyle: 'short', timeStyle: 'medium' });
  return <Frame className="journal-pane fill">
    <Frame className="control-strip wrap">
      <TextInput aria-label={t('Текст сообщения')} placeholder={t('Текст сообщения')} value={query} onChange={event => setQuery(event.target.value)}/>
      {!unit && <TextInput aria-label={t('Служба или источник')} placeholder={t('Служба или источник')}
        value={source} onChange={event => setSource(event.target.value)}/>}
      <Dropdown aria-label={t('Важность')} options={levels.map(t)} value={t(levels[priority])}
        onChange={event => setPriority(Math.max(0, levels.map(t).indexOf(event.currentTarget.value)))}/>
      <Button onClick={() => refresh(value => value + 1)}>{t('Обновить')}</Button>
      {!tail.following && <Button onClick={tail.jump}>{t('В конец')}</Button>}
    </Frame>
    {problem && <Frame className="status" role="alert">{t(problem)}</Frame>}
    <div className="inset fill scroll journal-entries" ref={tail.ref} onScroll={tail.scroll} role="log" aria-live="off"
      aria-label={t('Журнал')} tabIndex={0}>
      {shown?.map(row => <div className="journal-entry" key={row.id} data-priority={row.priority}>
        <time dateTime={new Date(row.time).toISOString()}>{stamp.format(row.time)}</time>
        <span className="journal-source" title={row.unit}>{row.source || row.unit || '—'}</span>
        <span>{row.message}</span>
      </div>)}
      {!shown?.length && <p className="empty">{t(entries ? 'Нет записей' : 'Загрузка…')}</p>}
    </div>
  </Frame>;
}

function InventoryTable({ headers, children, label }: { headers: string[]; children: ReactNode; label: string }) {
  const { t } = useUi();
  return <Frame className="inset scroll fill system-table-wrap">
    <table className="system-table" aria-label={t(label)}>
      <thead><tr>{headers.map(title => <th key={title} scope="col">{t(title)}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </Frame>;
}

function UserCard({ row, user, edit, photo, revision }: { row: User; user: Identity; edit: () => void; photo?: AccountProfile; revision: number }) {
  const own = user.username === row.username;
  const [avatar, setAvatar] = useState<string | null>();
  useEffect(() => {
    if (own || photo || !row.editable) return;
    let active = true;
    void rpc<string | null>('system', { action: 'avatar', uid: row.uid }).then(value => { if (active) setAvatar(value); }, () => {});
    return () => { active = false; };
  }, [own, photo, row.editable, row.uid, revision]);
  const name = own ? user.displayName : photo?.displayName ?? row.displayName;
  const picture = own ? user.avatar : photo ? photo.avatar : avatar;
  const contents = <>
    <Avatar src={picture ?? undefined} alt="" width="36px" height="36px">
      {picture ? undefined : (name || row.username).slice(0, 2).toUpperCase()}
    </Avatar>
    <span><strong>{name}</strong><small>{row.username} · UID {row.uid} · GID {row.gid}</small>
      <small title={row.home + ' · ' + row.shell}>{row.home} · {row.shell}</small></span>
  </>;
  return own || (user.admin && row.editable) ? <Button className="system-user" onClick={edit}>{contents}</Button>
    : <Frame className="system-user" boxShadow="$out">{contents}</Frame>;
}

export function SystemPane({ user, instance, onProfile }: { user: Identity; instance?: string; onProfile: (profile: AccountProfile) => void }) {
  const { t, preferences } = useUi();
  const [view, setView, ready] = useWindowState<View>(instance, 'view', 'info');
  const [data, setData] = useState<Partial<Inventory>>({});
  const [revision, refresh] = useState(0);
  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState('');
  const [target, setTarget] = useState('');
  const [signal, setSignal] = useState('SIGTERM');
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<string>();
  const [jobOutput, setJobOutput] = useState('');
  const [unit, setUnit] = useState<string>();
  const [dialog, setDialog] = useState<DialogRequest>();
  const [editing, setEditing] = useState<{ row: User; profile: AccountProfile }>();
  const [profiles, setProfiles] = useState<Record<number, AccountProfile>>({});
  const activeTab = sections.find(([key]) => key === view) ?? sections[0];
  const term = search.trim().toLocaleLowerCase();
  const match = (...fields: (string | number | undefined | null)[]) =>
    !term || fields.some(field => String(field ?? '').toLocaleLowerCase().includes(term));

  useEffect(() => {
    if (!ready || view === 'logs') return;
    let active = true;
    let timer: number | undefined;
    const load = () => void rpc<Inventory[typeof view]>('system', { action: view }).then(result => {
      if (!active) return;
      setData(current => ({ ...current, [view]: result }));
      if (view === 'processes') timer = window.setTimeout(load, 4000);
    }, error => { if (active) setProblem(errorText(error)); });
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [view, revision, ready]);

  useEffect(() => {
    if (!job) return;
    let active = true;
    let timer: number | undefined;
    const poll = () => void rpc<{ status: number | null; output: string }>('system', { action: 'job', id: job }).then(result => {
      if (!active) return;
      setJobOutput(result.output);
      if (result.status === null) timer = window.setTimeout(poll, 700);
      else {
        setNotice(result.status ? t('Код завершения') + ' ' + result.status : 'Готово');
        setJob(undefined); refresh(value => value + 1);
      }
    }, error => { if (active) { setProblem(errorText(error)); setJob(undefined); } });
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [job]);

  function mutate(fields: object, label: string, name: string, packageJob = false) {
    setDialog({ title: label, message: t(label) + ' «' + name + '»?', confirmText: label, confirm: () => {
      setBusy(true); setNotice('Выполняется…');
      if (packageJob) setJobOutput('');
      void rpc<string>('system', fields).then(result => {
        if (packageJob) setJob(result);
        else { setNotice('Готово'); refresh(value => value + 1); }
      }, error => { setNotice(''); setProblem(errorText(error)); }).finally(() => setBusy(false));
    } });
  }

  async function edit(row: User) {
    try {
      const profile = row.username === user.username ? await rpc<AccountProfile>('profile', { action: 'get' })
        : await rpc<AccountProfile>('system', { action: 'account', verb: 'get', uid: row.uid, username: row.username });
      setEditing({ row, profile });
    } catch (error) { setProblem(errorText(error)); }
  }

  function contents() {
    if (view === 'logs') return <Journal key={revision}/>;
    if (!data[view]) return <Frame className="inset fill empty" role="status">{t(problem ? 'Нет данных' : 'Загрузка…')}</Frame>;
    if (view === 'info' && data.info) {
      const info = data.info;
      return <div className="inset fill scroll system-data">
        <div className="system-heading"><Icon name="server" size={56}/><div><h2>{info.host}</h2><p>{info.os}</p></div></div>
        <dl><dt>{t('Пользователь')}</dt><dd>{user.username}</dd><dt>{t('Ядро')}</dt><dd>{info.kernel}</dd>
          <dt>{t('Время работы')}</dt><dd>{Math.floor(info.uptime / 3600)} {preferences.language === 'en' ? 'h' : 'ч'} {Math.floor(info.uptime / 60) % 60} {preferences.language === 'en' ? 'min' : 'мин'}</dd>
          <dt>{t('Нагрузка')}</dt><dd>{info.load.map(value => value.toFixed(2)).join(' / ')}</dd></dl>
        <pre>{info.memory}</pre>
      </div>;
    }
    if (view === 'processes' && data.processes) {
      const { rows, signals } = data.processes;
      const all = t('Все пользователи');
      const owners = [all, ...new Set([...(owner ? [owner] : []), ...rows.map(row => row.username)].sort())];
      const visible = rows.filter(row => (!owner || row.username === owner) && match(row.name, row.pid, row.username));
      const selected = visible.find(row => String(row.pid) === target);
      return <>
        <Frame className="control-strip wrap">
          <Dropdown aria-label={t('Владелец процесса')} value={owners.includes(owner) ? owner : all} options={owners}
            onChange={event => { setOwner(event.currentTarget.value === all ? '' : event.currentTarget.value); setTarget(''); }}/>
          <Dropdown aria-label={t('Сигнал')} value={signal} options={signals} onChange={event => setSignal(event.currentTarget.value)}/>
          <Button disabled={busy || !selected?.started} onClick={() => selected && mutate(
            { action: 'signal', pid: selected.pid, started: selected.started, signal }, 'Отправить сигнал',
            selected.name + ' · PID ' + selected.pid + ' · ' + selected.username + ' · ' + signal)}>{t('Отправить сигнал')}</Button>
        </Frame>
        <Frame className="inset scroll fill system-items" aria-label={t('Процессы')}>
          {visible.map(row => <Button className="system-item" key={row.pid} aria-pressed={selected?.pid === row.pid}
            active={selected?.pid === row.pid} onClick={() => setTarget(String(row.pid))}>
            <Icon name="processes" size={16}/><span><strong>{row.name}</strong><small>{row.username} · PID {row.pid} · {row.state}</small></span>
            <span className="system-meta">CPU {row.cpu}% · RAM {row.memory}%</span>
          </Button>)}
          {!visible.length && <p className="empty">{t('Ничего не найдено')}</p>}
        </Frame>
      </>;
    }
    if (view === 'services') {
      const rows = (data.services ?? []).filter(row => match(row.name, row.description, row.active, row.enabled));
      const selected = rows.find(row => row.name === target);
      return <>
        <Frame className="control-strip wrap">
          {([['start', 'Запустить'], ['stop', 'Остановить'], ['restart', 'Перезапустить']] as const).map(([verb, title]) =>
            <Button key={verb} disabled={busy || !selected} onClick={() => selected && mutate({ action: 'service', verb, unit: selected.name },
              title, selected.name)}>{t(title)}</Button>)}
          <Button disabled={!selected} onClick={() => selected && setUnit(selected.name)}>{t('Журнал службы')}</Button>
        </Frame>
        <Frame className="inset scroll fill system-items" aria-label={t('Службы')}>
          {rows.map(row => <Button className="system-item" key={row.name} active={row.name === target} aria-pressed={row.name === target}
            onClick={() => setTarget(row.name)} onDoubleClick={() => setUnit(row.name)}>
            <Icon name="services" size={16}/><span><strong>{row.name}</strong>{row.description && <small>{row.description}</small>}</span>
            <span className="system-meta">{[row.active, row.state, row.enabled].filter(Boolean).join(' · ')}</span>
          </Button>)}
          {!rows.length && <p className="empty">{t('Ничего не найдено')}</p>}
        </Frame>
      </>;
    }
    if (view === 'packages') {
      const rows = (data.packages ?? []).filter(row => match(row.name, row.version, row.architecture));
      return <>
        <Frame className="control-strip wrap"><TextInput aria-label={t('Имя пакета')} placeholder={t('Имя пакета')} value={target}
          onChange={event => setTarget(event.target.value)}/>
          {([['install', 'Установить'], ['remove', 'Удалить']] as const).map(([verb, label]) =>
            <Button key={verb} disabled={busy || !!job || !target.trim()} onClick={() => mutate(
              { action: 'package', verb, package: target.trim() }, label, target.trim(), true)}>{t(label)}</Button>)}
        </Frame>
        <InventoryTable label="Пакеты" headers={['Имя', 'Версия', 'Архитектура']}>
          {rows.map(row => <tr key={row.name} data-selected={row.name === target}>
            <td><Button className="system-table-button" onClick={() => setTarget(row.name)}>{row.name}</Button></td>
            <td>{row.version}</td><td>{row.architecture}</td>
          </tr>)}
        </InventoryTable>
        {jobOutput && <LiveOutput text={jobOutput}/>}
      </>;
    }
    if (view === 'network') {
      const rows = (data.network ?? []).filter(row => match(row.name, row.mac, ...row.addresses));
      return <Frame className="inset fill scroll system-network">
        {([true, false]).map(physical => <section key={String(physical)} className="system-interface-group">
          <h3>{t(physical ? 'Физические адаптеры' : 'Виртуальные адаптеры')}</h3>
          {rows.filter(row => row.physical === physical).map(row => <Frame className="system-interface" key={row.name} boxShadow="$out">
            <Icon name="network" size={24}/><span><strong>{row.name} · {row.state}</strong>
              <small>{[row.mac, ...row.addresses].filter(Boolean).join(' · ') || '—'}</small></span>
            <Frame className="system-network-actions">
              {(['up', 'down'] as const).map(state => <Button key={state} disabled={busy || !user.admin || row.up === (state === 'up')}
                aria-label={(state === 'up' ? 'Up' : 'Down') + ' ' + row.name} onClick={() => mutate(
                  { action: 'adapter', name: row.name, state }, state === 'up' ? 'Up' : 'Down', row.name)}>{state === 'up' ? 'Up' : 'Down'}</Button>)}
            </Frame>
          </Frame>)}
          {!rows.some(row => row.physical === physical) && <p>{t('Нет адаптеров')}</p>}
        </section>)}
      </Frame>;
    }
    if (view === 'storage') return <InventoryTable label="Диски" headers={['Устройство', 'Размер', 'Тип', 'Файловая система', 'Точка монтирования']}>
      {(data.storage ?? []).filter(row => match(row.path, row.type, row.filesystem, row.model, ...row.mounts)).map((row, index) => <tr key={row.path + ':' + index}>
        <td style={{ paddingInlineStart: 6 + Math.min(row.depth, 5) * 11 }} title={row.model ?? undefined}>{row.path ?? row.name}</td>
        <td>{formatBytes(row.size, preferences.language)}</td><td>{row.type}</td><td>{row.filesystem || '—'}</td><td>{row.mounts.join(', ') || '—'}</td>
      </tr>)}
    </InventoryTable>;
    if (view === 'users') return <Frame className="inset fill scroll system-users" aria-label={t('Пользователи')}>
      {(data.users ?? []).filter(row => match(row.username, profiles[row.uid]?.displayName ?? row.displayName, row.uid))
        .map(row => <UserCard key={row.uid + ':' + row.username} row={row} user={user} edit={() => void edit(row)}
          photo={profiles[row.uid]} revision={revision}/>)}
    </Frame>;
    if (view === 'groups') return <InventoryTable label="Группы" headers={['Имя', 'GID', 'Участники']}>
      {(data.groups ?? []).filter(row => match(row.name, row.gid, ...row.members)).map(row =>
        <tr key={row.name}><td>{row.name}</td><td>{row.gid}</td><td>{row.members.join(', ') || '—'}</td></tr>)}
    </InventoryTable>;
  }

  return <section className="pane tab-pane system-pane">
    {ready && <Tabs className="shell-tabs" key={preferences.language} defaultActiveTab={t(activeTab[1])} aria-label={t('Разделы системы')}
      onChange={name => {
        setView(sections.find(([, label]) => t(label) === name)?.[0] ?? 'info');
        setSearch(''); setTarget(''); setNotice(''); setProblem('');
      }}>
      {sections.map(([key, name]) => <Tab key={key} title={t(name)}>{key === view && <>
        {view !== 'info' && view !== 'logs' && <Frame className="control-strip">
          <TextInput fullWidth aria-label={t('Поиск')} placeholder={t('Поиск')} value={search} onChange={event => setSearch(event.target.value)}/>
        </Frame>}
        {contents()}
      </>}</Tab>)}
    </Tabs>}
    <Frame className="status system-status"><span role="status">{t(notice)}</span>
      {view !== 'logs' && <Button onClick={() => refresh(value => value + 1)}>{t('Обновить')}</Button>}
    </Frame>
    <DesktopDialog request={dialog} close={() => setDialog(undefined)}/>
    {unit && <DesktopDialog close={() => setUnit(undefined)} request={{ title: unit, hideActions: true,
      children: <Frame className="system-journal-window"><Journal key={unit} unit={unit}/></Frame> }}/>}
    {editing && <AccountProfileDialog username={editing.row.username} home={user.home} profile={editing.profile}
      adminUid={editing.row.username === user.username ? undefined : editing.row.uid} close={() => setEditing(undefined)}
      changed={profile => {
        if (editing.row.username === user.username) onProfile(profile);
        setEditing({ ...editing, profile });
        setProfiles(current => ({ ...current, [editing.row.uid]: profile }));
      }}/>}
    {problem && <ErrorAlert message={problem} close={() => setProblem('')}/>}
  </section>;
}

function formatBytes(bytes: number, language: 'ru' | 'en') {
  if (!Number.isFinite(bytes)) return '—';
  const units = language === 'ru' ? ['байт', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ', 'ПиБ'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))));
  return (bytes / 1024 ** index).toLocaleString(language, { maximumFractionDigits: 1 }) + ' ' + units[index];
}
