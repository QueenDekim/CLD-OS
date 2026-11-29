import { useLayoutEffect, useRef, useState } from 'react';
import { Cursor } from '@react95/core/Cursor';
import { Frame } from './design';
import { useUi } from './preferences';

export function AppLoading({ message }: { message: string }) {
  const { t } = useUi();
  const surface = useRef<HTMLDivElement>(null);
  const [art, setArt] = useState('');
  useLayoutEffect(() => {
    if (surface.current) setArt(getComputedStyle(surface.current).cursor.match(/url\([^)]*\)/)?.[0] ?? '');
  }, []);
  return <Frame ref={surface} className={`launch-wait ${Cursor.Wait}`} role="status">
    <span className="launch-hourglass" style={{ backgroundImage: art }} aria-hidden="true"/>
    {t(message)}
  </Frame>;
}
