import { assignInlineVars } from '@vanilla-extract/dynamic';
import { contract } from '@react95/core/contract';
import { darkTokens, night } from '../store/web-apps-sdk/src/theme';

export { night };
export const darkTheme = assignInlineVars(contract, darkTokens);

export const terminalThemes = {
  light: { background: '#13232e', foreground: '#d5eddf', cursor: '#c8f4cc' },
  dark: { background: night.canvas, foreground: night.canvasText, cursor: night.anchor,
    selectionBackground: night.headerBackground, selectionForeground: night.headerText,
    blue: '#80bfff', green: '#83d7a2', red: '#ff938b', yellow: '#edcf87', cyan: night.anchor,
    magenta: '#d7aff8', brightBlack: '#8b9697' },
};
