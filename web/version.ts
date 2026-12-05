/// <reference types="vite/client" />
import { version } from '../package.json';

export const cldVersion = import.meta.env.VITE_CLD_VERSION || version;
