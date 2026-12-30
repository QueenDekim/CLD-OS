import type { InstalledApp } from './api';

const appCategories = [
  ['AudioVideo', 'Мультимедиа'], ['Development', 'Разработка'], ['Education', 'Образование'],
  ['Game', 'Игры'], ['Graphics', 'Графика'], ['HealthFitness', 'Здоровье'], ['Network', 'Интернет'],
  ['Office', 'Офис'], ['Science', 'Наука'], ['Settings', 'Настройки'], ['System', 'Системные'], ['Utility', 'Стандартные программы'],
] as const;
const groupsFor = (app: InstalledApp) => app.categories ?? [];

export function programGroups(apps: InstalledApp[]) {
  const other = (app: InstalledApp) => !appCategories.some(([id]) => groupsFor(app).includes(id));
  const available = appCategories.filter(([id]) => apps.some(app => groupsFor(app).includes(id)));
  const groups: (readonly [string, string])[] = [['all', 'Все'], ...available, ...(apps.some(other) ? [['other', 'Прочие'] as const] : [])];
  return groups.map(([id, label]) => ({ id, label, entries: apps.filter(app =>
    id === 'all' || (id === 'other' ? other(app) : groupsFor(app).includes(id))) }));
}
