import { assignInlineVars } from '@vanilla-extract/dynamic';
import { contract } from '@react95/core/contract';
import { tokens as dark } from '@react95/core/themes/tokens/modernDark';

export const darkTheme = assignInlineVars(contract, {
  ...dark,
  colors: {
    ...dark.colors,
    anchor: '#a8c9ff',
    anchorVisited: '#dfb6f5',
    canvas: '#262831',
    canvasText: '#eef0f5',
    material: '#383b45',
    materialText: '#f0f1f5',
    materialTextInvert: '#17202c',
    materialTextDisabled: '#aaaebb',
    headerText: '#fff',
    headerNotActiveText: '#d3d6df',
    headerBackground: '#273d75',
    headerNotActiveBackground: '#54596a',
    inputBackground: '#262831',
    progress: '#8eb5ff',
  },
});
