import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';

type KeyMessage = { action: 'focus' | 'blur' } | { action: 'text'; text: string }
  | { action: 'key'; key: string; code: string; down: boolean } | { action: 'text-focus'; sequence: number };
type KeyboardNavigator = Navigator & { virtualKeyboard?: { show: () => void } };
const empty = '\u200b';

export function useStreamKeyboard(send: (message: KeyMessage) => void, available: boolean, label: string) {
  const input = useRef<HTMLTextAreaElement>(null);
  const sender = useRef(send);
  sender.current = send;
  const enabled = useRef(available);
  enabled.current = available;
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const sequence = useRef(0);
  const retries = useRef(0);
  const composing = useRef(false);
  const justCommitted = useRef('');
  const forwarded = useRef(new Set<string>());

  function reset() {
    if (!input.current) return;
    input.current.value = empty;
    input.current.setSelectionRange(empty.length, empty.length);
  }
  function blur() {
    clearTimeout(timer.current);
    sequence.current = sequence.current % 2147483647 + 1;
    if (document.activeElement === input.current) input.current?.blur();
  }
  function show(userGesture = false) {
    const target = input.current;
    if (!target || !enabled.current) return;
    const virtual = (navigator as KeyboardNavigator).virtualKeyboard;
    if (virtual && !userGesture) target.setAttribute('virtualkeyboardpolicy', 'manual');
    else target.removeAttribute('virtualkeyboardpolicy');
    target.focus({ preventScroll: true });
    if (!userGesture) virtual?.show();
  }
  function check(delay: number) {
    clearTimeout(timer.current);
    const current = sequence.current = sequence.current % 2147483647 + 1;
    timer.current = setTimeout(() => {
      if (enabled.current) sender.current({ action: 'text-focus', sequence: current });
    }, delay);
  }
  function tapped() {
    retries.current = 1;
    check(120);
  }
  function focusResult(id: number, editable: boolean) {
    if (!enabled.current || id !== sequence.current) return;
    if (editable) show();
    else if (retries.current-- > 0) check(150);
    else blur();
  }
  useEffect(() => {
    if (!available) blur();
    return () => clearTimeout(timer.current);
  }, [available]);

  useEffect(() => {
    const target = input.current!;
    const actions: Record<string, string> = { deleteContentBackward: 'Backspace', deleteContentForward: 'Delete',
      insertLineBreak: 'Enter', insertParagraph: 'Enter' };
    const before = (event: InputEvent) => {
      const key = actions[event.inputType];
      if (!key || composing.current || event.isComposing) return;
      event.preventDefault();
      sender.current({ action: 'key', key, code: key, down: true });
      sender.current({ action: 'key', key, code: key, down: false });
      reset();
    };
    target.addEventListener('beforeinput', before);
    return () => target.removeEventListener('beforeinput', before);
  }, []);

  const sendKey = (event: KeyboardEvent<HTMLTextAreaElement>, down: boolean) => {
    if (event.nativeEvent.isComposing || event.key === 'Unidentified' || event.key === 'Process') return;
    if (down && (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey ||
      (event.ctrlKey || event.metaKey) && event.code === 'KeyV')) return;
    const code = event.code || event.key;
    if (down) forwarded.current.add(code);
    else if (!forwarded.current.delete(code)) return;
    event.preventDefault();
    sender.current({ action: 'key', key: event.key, code, down });
  };
  const bridge = <textarea ref={input} className="native-keyboard-input" tabIndex={-1}
    aria-label={label} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
    defaultValue={empty} onFocus={() => { reset(); sender.current({ action: 'focus' }); }}
    onBlur={() => { composing.current = false; forwarded.current.clear(); reset(); sender.current({ action: 'blur' }); }}
    onKeyDown={event => sendKey(event, true)} onKeyUp={event => sendKey(event, false)}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={event => {
      composing.current = false;
      if (event.data) {
        sender.current({ action: 'text', text: event.data });
        justCommitted.current = event.data;
        queueMicrotask(() => { justCommitted.current = ''; });
      }
      reset();
    }}
    onInput={event => {
      if (composing.current || (event.nativeEvent as InputEvent).isComposing) return;
      const text = event.currentTarget.value.replace(/^\u200b/, '');
      if (text && text !== justCommitted.current) sender.current({ action: 'text', text });
      reset();
    }}/>;
  return { bridge, input, blur, show, tapped, focusResult };
}
