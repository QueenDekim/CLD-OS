import { useLayoutEffect, useRef, useState } from 'react';

export function useFollowTail<T extends HTMLElement>(content: unknown) {
  const ref = useRef<T>(null);
  const [following, setFollowing] = useState(true);
  const enabled = useRef(true);

  function scroll() {
    const element = ref.current;
    if (!element?.clientHeight) return;
    enabled.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 3;
    setFollowing(enabled.current);
  }

  function jump() {
    enabled.current = true;
    setFollowing(true);
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }

  useLayoutEffect(() => {
    const element = ref.current;
    if (element && enabled.current) element.scrollTop = element.scrollHeight;
  }, [content]);

  return { ref, following, scroll, jump };
}
