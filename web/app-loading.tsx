import { useLayoutEffect, useRef, useState } from 'react';
import { Cursor } from '@react95/core/Cursor';
import { Button, Frame } from './design';
import { useUi } from './preferences';

export function AppLoading({ message, retry }: { message: string; retry?: () => Promise<void> }) {
  const { t } = useUi();
  const surface = useRef<HTMLDivElement>(null);
  const [art, setArt] = useState('');
  const [retrying, setRetrying] = useState(false);
  useLayoutEffect(() => {
    if (surface.current) setArt(getComputedStyle(surface.current).cursor.match(/url\([^)]*\)/)?.[0] ?? '');
  }, []);
  return <Frame ref={surface} className={`launch-wait ${Cursor.Wait}`}>
    <div className="launch-progress" role="status">
      <span className="launch-hourglass" style={{ backgroundImage: art }} aria-hidden="true"/>
      {t(message)}
    </div>
    {retry && <Button disabled={retrying} onClick={() => {
      setRetrying(true);
      void retry().finally(() => setRetrying(false));
    }}>{t('Повторить через XWayland')}</Button>}
  </Frame>;
}
