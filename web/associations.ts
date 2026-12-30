import { rpc } from './api';
import type { InstalledApp } from './api';

type Handler = { id: string; name: string };
export type Association = { current?: Handler; selected?: string; apps: Handler[] };

export async function webHandlers() {
  return (await rpc<InstalledApp[]>('apps')).filter(app => app.store && app.permissions?.includes('documents'));
}

export async function association(data: { action: string; mime?: string; desktopId?: string; query?: string }) {
  const web = await webHandlers();
  if (data.desktopId?.includes(':') && !web.some(app => app.id === data.desktopId)) throw Error('Программа не найдена');
  const result = await rpc<Association>('associations', data);
  result.apps.push(...web.map(app => ({ id: app.id, name: app.name })));
  result.current = result.apps.find(app => app.id === result.selected) ?? result.current;
  return result;
}
