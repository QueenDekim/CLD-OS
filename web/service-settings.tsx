import { useEffect, useState } from 'react';
import { errorText, rpc } from './api';
import { Button, Frame, TextInput } from './design';
import { DesktopDialog } from './dialog';
import { useUi } from './preferences';

const fields = {
  origin: 'Публичный HTTPS-адрес', additional_origins: 'Дополнительные HTTPS-адреса', bind: 'IP-адрес прослушивания',
  port: 'Порт прослушивания', tls_cert: 'Путь к сертификату TLS', tls_key: 'Путь к ключу TLS',
  login_group: 'Группа входа Linux',
};
type Configuration = Record<keyof typeof fields, string>;
type Snapshot = {
  active: Configuration;
  pending: Configuration | null;
  services: Record<string, string>;
  readOnly?: (keyof Configuration)[];
  applyError?: string;
};

export function ServiceSettings() {
  const { t } = useUi();
  const [state, setState] = useState<Snapshot>();
  const [form, setForm] = useState<Configuration>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function load(action: 'get' | 'stage') {
    setBusy(true); setNotice('');
    try {
      const result = await rpc<Snapshot>('service-config', { action, values: action === 'stage' ? form : undefined });
      setState(result); setForm(result.pending ?? result.active);
      if (action === 'stage') setNotice('Настройки подготовлены к применению');
      else if (result.applyError) setNotice(result.applyError);
    } catch (error) { setNotice(errorText(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load('get'); }, []);

  async function apply() {
    setBusy(true); setNotice('');
    try {
      await rpc('service-config', { action: 'apply' });
      setNotice('Служба перезапускается. Повторно откройте WebGUI после применения.');
    } catch (error) { setNotice(errorText(error)); setBusy(false); }
  }

  const saved = state?.pending ?? state?.active;
  const changed = form && saved && Object.keys(fields).some(key => form[key as keyof Configuration] !== saved[key as keyof Configuration]);
  return <Frame className="pane scroll service-pane">
    <Frame className="service-states">
      {Object.entries(state?.services ?? {}).map(([unit, status]) => <span key={unit}><strong>{unit}</strong> · {status}</span>)}
    </Frame>
    {form && <form className="service-fields" onSubmit={event => { event.preventDefault(); if (changed && !busy) void load('stage'); }}>
      {(Object.keys(fields) as Array<keyof Configuration>).map(name => <label key={name}>{t(fields[name])}
        <TextInput fullWidth value={form[name]} disabled={busy || state?.readOnly?.includes(name)}
          onChange={event => setForm({ ...form, [name]: event.target.value })}/>
      </label>)}
      <Frame className="service-actions">
        <Button type="submit" disabled={busy || !changed}>{t('Подготовить изменения')}</Button>
        <Button disabled={busy || changed || !state?.pending} onClick={() => setConfirm(true)}>{t('Применить и перезапустить')}</Button>
      </Frame>
    </form>}
    <Frame className="status" role="status">{t(notice || (busy ? 'Загрузка…' : state?.pending ? 'Настройки подготовлены к применению' : 'Готово'))}</Frame>
    <DesktopDialog close={() => setConfirm(false)} request={confirm ? {
      title: 'Перезапуск CLD/OS', message: 'При применении настроек открытые сеансы CLD/OS будут завершены.',
      confirmText: 'Применить и перезапустить', confirm: () => void apply(),
    } : undefined}/>
  </Frame>;
}
