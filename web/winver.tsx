import { useEffect, useState } from 'react';
import { Fieldset } from '@react95/core/Fieldset';
import { Winhlp324001 } from '@react95/icons/Winhlp324001';
import { errorText, rpc } from './api';
import type { Identity } from './api';
import { Button, Frame } from './design';
import { useUi } from './preferences';
import { cldVersion } from './version';

type HostVersion = { os: string; kernel: string; architecture: string };

export function WinVer({ user, close }: { user: Identity; close: () => void }) {
  const { t } = useUi();
  const [host, setHost] = useState<HostVersion>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void rpc<HostVersion>('system', { action: 'info' }).then(info => {
      if (active) setHost(info);
    }, error => {
      if (active) setProblem(errorText(error));
    });
    return () => { active = false; };
  }, []);

  return <Frame className="pane winver-pane">
    <header className="winver-brand">
      <Winhlp324001 variant="48x48_4" aria-hidden="true"/>
      <div>
        <strong>CLD/OS</strong>
        <span>{t('Версия')} {cldVersion}</span>
      </div>
    </header>
    <Fieldset legend={t('Хостовая ОС')}>
      <dl className="winver-details">
        <dt>{t('Операционная система')}</dt><dd>{host?.os ?? user.os ?? 'Linux'}</dd>
        <dt>{t('Имя хоста')}</dt><dd>{user.host}</dd>
        {host && <>
          <dt>{t('Ядро')}</dt><dd>{host.kernel}</dd>
          <dt>{t('Архитектура')}</dt><dd>{host.architecture}</dd>
        </>}
      </dl>
      {problem && <div role="status">{t(problem)}</div>}
    </Fieldset>
    <Frame className="winver-footer"><Button onClick={close}>OK</Button></Frame>
  </Frame>;
}
