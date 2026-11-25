import { Modal } from '@react95/core/Modal';
import { createPortal } from 'react-dom';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Frame, TextInput, TitleBar } from './design';
import { useUi } from './preferences';

export type DialogRequest = {
  title: string;
  message?: string;
  label?: string;
  initial?: string;
  confirmText?: string;
  dismissText?: string;
  hideActions?: boolean;
  confirm?: (value: string) => void;
  children?: ReactNode;
};

export function DesktopDialog({ request, close }: { request?: DialogRequest; close: () => void }) {
  return request ? <DialogWindow key={request.title} request={request} close={close}/> : null;
}

function DialogWindow({ request, close }: { request: DialogRequest; close: () => void }) {
  const { t } = useUi();
  const [value, setValue] = useState(request.initial ?? '');
  return createPortal(<Frame className="dialog-backdrop">
    <Modal role="dialog" aria-modal="true" className="desktop-dialog" title={t(request.title)} hasWindowButton={false}
      dragOptions={{ disabled: true }} titleBarOptions={<TitleBar.Close aria-label={t('Закрыть')} onClick={close}/>}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <Modal.Content className="desktop-dialog-content">
        {request.hideActions ? request.children : <form className="dialog-form" onSubmit={event => {
          event.preventDefault(); event.stopPropagation(); close(); request.confirm?.(value);
        }}>
          {request.message && <div>{t(request.message)}</div>}
          {request.label && <label>{t(request.label)}<TextInput required autoFocus fullWidth value={value} onChange={event => setValue(event.target.value)}/></label>}
          {request.children}
          <Frame className="dialog-actions">
            {request.confirm && <Button type="submit" autoFocus={!request.label}>{t(request.confirmText || 'OK')}</Button>}
            <Button autoFocus={!request.label && !request.confirm} onClick={close}>{t(request.dismissText ?? (request.confirm ? 'Отмена' : 'Закрыть'))}</Button>
          </Frame>
        </form>}
      </Modal.Content>
    </Modal>
  </Frame>, document.body);
}
