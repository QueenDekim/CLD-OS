import { Button as RetroButton } from '@react95/core/Button';
import { Input } from '@react95/core/Input';
import type { ButtonHTMLAttributes, InputHTMLAttributes } from 'react';

export { Frame } from '@react95/core/Frame';
export { TitleBar } from '@react95/core/TitleBar';

export function Button({ type = 'button', active, square, className, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; square?: boolean }) {
  return <RetroButton type={type} className={`cld-button ${active ? 'pressed' : ''} ${square ? 'square' : ''} ${className ?? ''}`} {...props}/>;
}

export function TextInput({ fullWidth, className, ...props }:
  InputHTMLAttributes<HTMLInputElement> & { fullWidth?: boolean }) {
  return <Input className={`cld-input ${fullWidth ? 'full-width' : ''} ${className ?? ''}`} {...props}/>;
}
