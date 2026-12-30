import { Button as RetroButton } from '@react95/core/Button';
import { Input } from '@react95/core/Input';
import { Cursor } from '@react95/core/Cursor';
import type { ButtonHTMLAttributes, InputHTMLAttributes } from 'react';

export { Frame } from '@react95/core/Frame';
export { TitleBar } from '@react95/core/TitleBar';

export function Button({ type = 'button', active, square, className, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; square?: boolean }) {
  return <RetroButton type={type} className={`cld-button ${props.disabled ? Cursor.NotAllowed : Cursor.Pointer} ${active ? 'pressed' : ''} ${square ? 'square' : ''} ${className ?? ''}`} {...props}/>;
}

export function PanelToggle({ active, title, square = true, className = '', ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean; title: string; square?: boolean }) {
  return <Button aria-label={title} {...props} title={title} square={square} className={`panel-toggle ${className}`}
    active={active} aria-pressed={active}/>;
}

export function TextInput({ fullWidth, className, ...props }:
  InputHTMLAttributes<HTMLInputElement> & { fullWidth?: boolean }) {
  return <Input className={`cld-input ${Cursor.Text} ${fullWidth ? 'full-width' : ''} ${className ?? ''}`} {...props}/>;
}
