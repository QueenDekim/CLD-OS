import { Modal } from '@react95/core/Modal';
import { Alert } from '@react95/core/Alert';
import { createPortal } from 'react-dom';
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Frame, TextInput, TitleBar } from './design';
import { useUi } from './preferences';

export const DialogStack = createContext<React.MutableRefObject<number> | null>(null);

function FloatingWindow({ children }: { children: ReactNode }) {
  const order = useContext(DialogStack);
  const layer = useRef<HTMLDivElement>(null);
  function raise() {
    if (layer.current && order && Number(layer.current.style.zIndex) !== order.current)
      layer.current.style.zIndex = String(++order.current);
  }
  useLayoutEffect(raise, [order]);
  return createPortal(<div className="dialog-backdrop" ref={layer}
    onPointerDown={raise}
    onFocus={raise} onKeyDown={event => event.stopPropagation()}>
    {children}
  </div>, (order && document.querySelector('main.desktop:not(.login-desktop)')) || document.body);
}

export type DialogRequest = {
  title: string;
  message?: string;
  label?: string;
  inputType?: 'password';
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

export function ErrorAlert({ message, close }: { message: string; close: () => void }) {
  const { t } = useUi();
  return <FloatingWindow>
    <Alert aria-modal="false" title={t('Ошибка')} className="desktop-dialog desktop-error" type="error" height="auto"
      message={t(message)} hasWindowButton={false} dragOptions={{ bounds: 'parent', cancel: 'button', defaultPosition: { x: 0, y: 0 } }}
      titleBarOptions={<TitleBar.Close aria-label={t('Закрыть')} onClick={close}/>}
      buttons={[{ value: 'OK', onClick: close }]} onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); close(); }
      }}/>
  </FloatingWindow>;
}

function DialogWindow({ request, close }: { request: DialogRequest; close: () => void }) {
  const { t } = useUi();
  const [value, setValue] = useState(request.initial ?? '');
  return <FloatingWindow>
    <Modal role="dialog" aria-modal="false" className="desktop-dialog" title={t(request.title)} hasWindowButton={false}
      dragOptions={{ bounds: 'parent', cancel: 'button' }} titleBarOptions={<TitleBar.Close aria-label={t('Закрыть')} onClick={close}/>}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <Modal.Content className="desktop-dialog-content">
        {request.hideActions ? request.children : <form className="dialog-form" onSubmit={event => {
          event.preventDefault(); event.stopPropagation(); close(); request.confirm?.(value);
        }}>
          {request.message && <div>{t(request.message)}</div>}
          {request.label && <label>{t(request.label)}<TextInput required autoFocus fullWidth type={request.inputType}
            autoComplete={request.inputType === 'password' ? 'off' : undefined} value={value} onChange={event => setValue(event.target.value)}/></label>}
          {request.children}
          <Frame className="dialog-actions">
            {request.confirm && <Button type="submit" autoFocus={!request.label}>{t(request.confirmText || 'OK')}</Button>}
            <Button autoFocus={!request.label && !request.confirm} onClick={close}>{t(request.dismissText ?? (request.confirm ? 'Отмена' : 'Закрыть'))}</Button>
          </Frame>
        </form>}
      </Modal.Content>
    </Modal>
  </FloatingWindow>;
}
