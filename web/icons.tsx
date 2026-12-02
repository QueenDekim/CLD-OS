import type { ComponentPropsWithoutRef } from 'react';
import { Bat } from '@react95/icons/Bat';
import { Back } from '@react95/icons/Back';
import { ArrowLeft } from '@react95/icons/ArrowLeft';
import { BatExec } from '@react95/icons/BatExec';
import { Calculator } from '@react95/icons/Calculator';
import { CdMusic } from '@react95/icons/CdMusic';
import { Charmap1 } from '@react95/icons/Charmap1';
import { Computer } from '@react95/icons/Computer';
import { Copy } from '@react95/icons/Copy';
import { Cs3kit103 } from '@react95/icons/Cs3kit103';
import { Cut } from '@react95/icons/Cut';
import { Doc } from '@react95/icons/Doc';
import { Download } from '@react95/icons/Download';
import { FileDelete } from '@react95/icons/FileDelete';
import { FileIcons } from '@react95/icons/FileIcons';
import { FileFind } from '@react95/icons/FileFind';
import { FilePencil } from '@react95/icons/FilePencil';
import { FileSettings } from '@react95/icons/FileSettings';
import { FileText } from '@react95/icons/FileText';
import { FileTextSettings } from '@react95/icons/FileTextSettings';
import { FileTransfer } from '@react95/icons/FileTransfer';
import { FlyingWindows100 } from '@react95/icons/FlyingWindows100';
import { Folder } from '@react95/icons/Folder';
import { FolderExe } from '@react95/icons/FolderExe';
import { FolderFile } from '@react95/icons/FolderFile';
import { FolderOpen } from '@react95/icons/FolderOpen';
import { Freecell1 } from '@react95/icons/Freecell1';
import { D3Text100 } from '@react95/icons/D3Text100';
import { Graph5Iconchart } from '@react95/icons/Graph5Iconchart';
import { Font } from '@react95/icons/Font';
import { HardwareDiag } from '@react95/icons/HardwareDiag';
import { HtmlPage } from '@react95/icons/HtmlPage';
import { InfoBubble } from '@react95/icons/InfoBubble';
import { Keys } from '@react95/icons/Keys';
import { KeyboardMouse } from '@react95/icons/KeyboardMouse';
import { Joy102 } from '@react95/icons/Joy102';
import { LogView } from '@react95/icons/LogView';
import { MediaAudio } from '@react95/icons/MediaAudio';
import { MediaVideo } from '@react95/icons/MediaVideo';
import { Mail } from '@react95/icons/Mail';
import { MsDos } from '@react95/icons/MsDos';
import { Msnp32ServerIcon } from '@react95/icons/Msnp32ServerIcon';
import { Mspaint } from '@react95/icons/Mspaint';
import { Network } from '@react95/icons/Network';
import { Network2 } from '@react95/icons/Network2';
import { Netwatch101 } from '@react95/icons/Netwatch101';
import { Notepad } from '@react95/icons/Notepad';
import { Packager } from '@react95/icons/Packager';
import { Paste } from '@react95/icons/Paste';
import { Shell3226 } from '@react95/icons/Shell3226';
import { Progman1 } from '@react95/icons/Progman1';
import { Refresh } from '@react95/icons/Refresh';
import { Regedit } from '@react95/icons/Regedit';
import { Settings } from '@react95/icons/Settings';
import { Shell328 } from '@react95/icons/Shell328';
import { Sol1 } from '@react95/icons/Sol1';
import { Sndrec3210 } from '@react95/icons/Sndrec3210';
import { Shortcut } from '@react95/icons/Shortcut';
import { Taskman100 } from '@react95/icons/Taskman100';
import { Time } from '@react95/icons/Time';
import { User } from '@react95/icons/User';
import { Winmine1 } from '@react95/icons/Winmine1';
import type { InstalledApp } from './api';
import { useUi } from './preferences';
// Original icons by lassedtu from Playground 95's 3-4-Go!.
import racingIcon16 from './three-four-go-16.png';
import racingIcon32 from './three-four-go-32.png';

const icons = {
  computer: Computer, server: Msnp32ServerIcon, explorer: FolderFile, folder: Folder, folderOpen: FolderOpen,
  terminal: MsDos, apps: FolderExe, application: Progman1, settings: Settings, power: Shell3226, start: FlyingWindows100,
  player: (props: ComponentPropsWithoutRef<'svg'>) => <CdMusic {...props} variant="32x32_4"/>,
  store: (props: ComponentPropsWithoutRef<'svg'>) => <Cs3kit103 {...props} variant="32x32_4"/>,
  run: (props: ComponentPropsWithoutRef<'svg'>) => <BatExec {...props} variant="32x32_4"/>,
  file: Doc, text: FileText, audio: MediaAudio, video: MediaVideo, image: FileIcons, archive: Packager, web: HtmlPage,
  script: Bat, font: Font, shortcut: Shortcut, refresh: Refresh, copy: Copy, cut: Cut, paste: Paste, remove: FileDelete,
  rename: FilePencil, properties: FileSettings, upload: FileTransfer, download: Download, info: InfoBubble,
  processes: Taskman100, services: HardwareDiag, network: Network, disk: Shell328, user: User, groups: Keys, log: LogView, keyboard: KeyboardMouse,
  calculator: Calculator, notepad: Notepad, paint: Mspaint, clock: Time, characters: Charmap1, associations: Regedit,
  back: ArrowLeft, up: Back, klondike: Sol1, freecell: Freecell1,
  radio: Sndrec3210, mines: Winmine1, game: Joy102, graph: Graph5Iconchart, model: D3Text100,
  markdown: FileTextSettings, binary: FileFind, mail: Mail, chat: Network2, capture: Netwatch101,
};

export type IconName = keyof typeof icons | 'three-four-go';

const fileTypes: [RegExp, IconName][] = [
  [/\.(mp3|wav|flac|aac|m4a|ogg|oga|opus|aiff|alac|mid)$/i, 'audio'],
  [/\.(mp4|m4v|webm|mkv|mov|avi|mpeg|mpg|ogv|wmv)$/i, 'video'],
  [/\.(png|jpe?g|gif|bmp|webp|avif|svg|ico|tiff?|heic)$/i, 'image'],
  [/\.(zip|7z|rar|tar|gz|bz2|xz|zst|tgz|deb|rpm)$/i, 'archive'],
  [/\.(html?|xhtml|url)$/i, 'web'],
  [/\.(sh|bash|py|js|ts|bat|cmd|ps1)$/i, 'script'],
  [/\.(ttf|otf|ttc|woff2?)$/i, 'font'],
  [/\.(txt|md|log|ini|cfg|conf|json|toml|ya?ml)$/i, 'text'],
  [/\.(desktop|appimage|exe|msi)$/i, 'application'],
];

export function fileIcon(name: string, directory = false): IconName {
  return directory ? 'folder' : fileTypes.find(([matches]) => matches.test(name))?.[1] ?? 'file';
}

const storeIcons = new Map<string, IconName>([['store:media-player', 'player'], ['store:calculator', 'calculator'],
  ['store:notepad', 'notepad'], ['store:paint', 'paint'], ['store:clock', 'clock'], ['store:character-map', 'characters'],
  ['store:association-editor', 'associations'], ['store:samba-dc', 'groups'], ['store:firewall-manager', 'settings'],
  ['store:mail-server', 'mail'], ['store:disk-monitor', 'disk'], ['store:server-services', 'services'],
  ['store:package-manager', 'archive'], ['store:network-analyzer', 'capture'], ['store:configuration-editor', 'properties'],
  ['store:docker-manager', 'processes'], ['store:qemu-manager', 'computer'], ['store:doom', 'game'],
  ['store:internet-radio', 'radio'], ['store:markdown-editor', 'markdown'], ['store:binary-editor', 'binary'],
  ['store:minesweeper', 'mines'], ['store:model-viewer', 'model'], ['store:function-plotter', 'graph'], ['store:irc-client', 'chat'],
  ['store:klondike', 'klondike'], ['store:freecell', 'freecell'], ['store:three-four-go', 'three-four-go']]);

export function applicationIcon(app: Pick<InstalledApp, 'id' | 'terminal' | 'url'>): IconName {
  const storeIcon = storeIcons.get(app.id);
  if (storeIcon) return storeIcon;
  if (app.terminal) return 'terminal';
  return app.url ? 'web' : 'application';
}

export function Icon({ name, size = 24, source }: { name: IconName; size?: number; source?: string }) {
  const { preferences } = useUi();
  if (size >= 24) size = Math.round(size * preferences.icons / 100);
  if (source || name === 'three-four-go') return <img src={source || (size < 21 ? racingIcon16 : racingIcon32)}
    alt="" width={size} height={size} className="desktop-artwork" draggable={false}/>;
  const Artwork = icons[name];
  return <Artwork width={size} height={size} aria-hidden="true" className="desktop-artwork"/>;
}
