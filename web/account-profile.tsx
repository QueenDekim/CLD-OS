import { useState } from 'react';
import type { FormEvent } from 'react';
import { Avatar } from '@react95/core/Avatar';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { errorText, rpc, toBase64 } from './api';
import type { AccountProfile } from './api';
import { Button, Frame, TextInput } from './design';
import { DesktopDialog, ErrorAlert } from './dialog';
import { FilePicker } from './explorer';
import { useUi } from './preferences';

type Photo = { image: string; preview: string } | { path: string } | null;

export function AccountProfileDialog({ username, home, profile, changed, close, adminUid }: {
  username: string; home: string; profile: AccountProfile;
  adminUid?: number;
  changed: (profile: AccountProfile) => void; close: () => void;
}) {
  const { t } = useUi();
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [photo, setPhoto] = useState<Photo>();
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const preview = photo && 'preview' in photo ? photo.preview : photo === null ? undefined : profile.avatar;
  const profileAction = <T,>(verb: string, values: object) => adminUid === undefined
    ? rpc<T>('profile', { action: verb, ...values })
    : rpc<T>('system', { action: 'account', verb, uid: adminUid, username, ...values });

  async function drop(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) {
      setProblem('Выберите PNG, JPEG или WebP до 4 МиБ');
      return;
    }
    try {
      const image = toBase64(new Uint8Array(await file.arrayBuffer()));
      setPhoto({ image, preview: `data:${file.type};base64,${image}` });
      setStatus('');
    } catch (error) { setProblem(errorText(error)); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatus('');
    try {
      const picture = photo && 'image' in photo ? { image: photo.image } : photo;
      const next = await profileAction<AccountProfile>('save', { displayName, picture });
      changed(next);
      setDisplayName(next.displayName);
      setPhoto(undefined);
      setStatus('Профиль сохранён');
    } catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get('currentPassword') ?? '');
    const newPassword = String(fields.get('newPassword') ?? '');
    setStatus('');
    if ((adminUid === undefined && !currentPassword) || !newPassword) { setProblem('Заполните поля пароля'); return; }
    if (newPassword !== fields.get('confirmation')) { setProblem('Новые пароли не совпадают'); return; }
    setBusy(true);
    try {
      await profileAction('password', { currentPassword, newPassword });
      setStatus('Пароль изменён');
    } catch (error) { setProblem(errorText(error)); }
    finally { form.reset(); setBusy(false); }
  }

  return <>
    <DesktopDialog close={close} request={{ title: 'Профиль пользователя', hideActions: true, children:
      <Frame className="account-profile">
        <Tabs className="shell-tabs" aria-label={t('Профиль пользователя')} onChange={() => setStatus('')}>
          <Tab title={t('Профиль')}>
            <form className="profile-form" onSubmit={event => void save(event)}>
              <label>{t('Пользователь Linux')}<TextInput fullWidth value={username} readOnly/></label>
              <label>{t('Отображаемое имя')}<TextInput fullWidth maxLength={80} value={displayName}
                onChange={event => setDisplayName(event.target.value)}/></label>
              <Frame className="profile-photo">
                <Avatar src={preview ?? undefined} alt={t('Аватар')} width="56px" height="56px">
                  {preview ? undefined : (displayName || username).slice(0, 2).toUpperCase()}
                </Avatar>
                <Frame className="profile-photo-controls">
                  <Button disabled={busy} onClick={() => setPicker(true)}>{t('Выбрать на сервере…')}</Button>
                  <Button disabled={busy || photo === null || (!profile.customAvatar && !photo)}
                    onClick={() => { setPhoto(null); setStatus(''); }}>{t('Восстановить системный аватар')}</Button>
                </Frame>
              </Frame>
              <Frame className="upload-drop avatar-drop" onDragOver={(event: React.DragEvent) => event.preventDefault()}
                onDrop={(event: React.DragEvent) => {
                  event.preventDefault();
                  const file = event.dataTransfer.files[0];
                  if (file && !busy) void drop(file);
                }}>{photo && 'path' in photo ? photo.path.split('/').at(-1) : t('Перетащите PNG, JPEG или WebP сюда')}</Frame>
              <Button type="submit" disabled={busy}>{t('Сохранить')}</Button>
            </form>
          </Tab>
          <Tab title={t('Пароль')}>
            <form className="profile-form" noValidate onSubmit={event => void changePassword(event)}>
              {adminUid === undefined && <label>{t('Текущий пароль')}<TextInput fullWidth name="currentPassword" type="password" autoComplete="current-password"/></label>}
              <label>{t('Новый пароль')}<TextInput fullWidth name="newPassword" type="password" autoComplete="new-password"/></label>
              <label>{t('Повторите новый пароль')}<TextInput fullWidth name="confirmation" type="password" autoComplete="new-password"/></label>
              <Button type="submit" disabled={busy}>{t('Изменить пароль')}</Button>
            </form>
          </Tab>
        </Tabs>
        {status && <Frame role="status">{t(status)}</Frame>}
      </Frame>,
    }}/>
    {picker && <FilePicker home={home} picker={{ id: 'account-avatar', title: 'Выбрать аватар', accept: 'Выбрать',
      filters: [[t('Изображения'), [[1, 'image/*']]]], cancel: () => setPicker(false),
      choose: async ([path]) => { setPhoto({ path }); setStatus(''); setPicker(false); } }}/>}
    {problem && <ErrorAlert message={problem} close={() => setProblem('')}/>}
  </>;
}
