# CLD/OS

CLD/OS runs a browser desktop on a Linux host. The shell uses `@react95/core` with the Win95 theme and `@react95/icons`. It provides a taskbar, Start menu, file manager, PTY terminal, system views and application windows. Users sign in with their Linux credentials. Operations run with the user's UID and groups.

The application menu reads the host's freedesktop launchers through GIO, including user, system, Flatpak and Snap entries. Applications launch from their existing desktop entry. Each session starts its own software-rendered Xvfb display and sends individual application windows to the browser over WebSocket. The server can run without a monitor, GPU, display manager or local desktop login.

## Install and administer

Install CLD/OS on Debian 12 or Ubuntu 24.04 (amd64) via the signed APT repository or a `.deb` file. [Инструкция по установке и настройке](docs/install.md).

Use `cld-os` for local service administration and **Start → CLD/OS Service** in the WebGUI as a member of `cld-os-admin`. Both interfaces stage changes before applying them and restarting the listener.

The Debian package version is the semantic version followed by the short Git SHA. [Сборка и публикация релизов](docs/release.md).

## Applications

New or removed desktop entries are reflected on the next menu refresh. Use **Пуск → Выполнить** for graphical executables without an entry, or the terminal for command-line tools. Existing HTTPS web apps can be added in `/etc/cld-os/web-apps.json` if their frame policy permits embedding. Use a separate origin for each app that needs isolation.

```json
[{ "name": "Example app", "url": "https://apps.example.org/tools/" }]
```

Native support currently covers X11 clients, including Qt and GTK applications with an X11 backend. Wayland-only clients, WebRTC and cross-application drag-and-drop are outstanding. Explorer uploads are streamed in chunks with no fixed file size cap. Downloads support files up to 4 MiB. File copies, moves and deletes apply to the selected entry and obey Linux permissions. The network and users/groups screens are read-only. Graphical service, package and power operations use the host's authorization policy. Use the terminal for administrative operations requiring interactive `sudo`.

Native windows start in normal state and follow the measured client geometry. When a new resizable window exceeds the viewport, the desktop asks the X11 application to resize. The shell proportionally fits windows constrained by app size hints. A sizing outline follows the pointer during a drag. The client content follows the next frame painted by the application. Fixed-size windows have no resize grip and their maximize button is disabled. When a native window requests pointer confinement, the shell can capture the browser pointer after interacting with the window. Use **Ctrl+Alt+M** or **Esc** to release it. **Ctrl+Alt+M** also starts capture while the application's canvas has focus.

Active native streams present up to 30 frames per second. When the recommended MangoHud package is installed, programs launched inside CLD/OS also get a 30 FPS render cap for supported OpenGL and Vulkan paths. For software-rendered X11 windows without a supported swap path, the cap applies to the captured stream. Input and audio are handled independently of video pacing.

The streaming GPU preference defaults to on when the session can encode H.264 through NVENC or VA-API. The active native window uses that encoder with a WebCodecs-capable browser. JPEG and changed-region frames remain a fallback for browsers or windows that cannot use the hardware stream.

Moving a window saves its position in the Linux user's profile. CLD/OS restores that position when the window reopens, including from another browser, and adjusts its display to fit the current viewport. Reloading a tab in an active session restores its open windows, their dimensions, stacking order and minimized or maximized state. Native applications and terminal processes keep running in that session.

Capture and encoding run separately from input processing. The browser receives the changed rectangle for localized updates, limits frame backlog with acknowledgements, and requests a full frame when it needs to resynchronize. Native X11 popups are presented as separate clickable surfaces, including menus extending beyond their parent window. Host-side iconify requests minimize the corresponding web window. The notification area handles XEmbed and StatusNotifier items with their application menus. The speaker button enables the session's private PulseAudio stream. Browsers with WebCodecs Opus support receive compressed audio, and other browsers receive PCM. CLD/OS mutes identifiable audio sources after their last X11 window closes and clears their buffered sound. The browser's Russian layout and text clipboard are supported with Ctrl+C and Ctrl+V.

The Explorer uses a folder tree, a persistent icons/details preference and React95 context menus. It opens files with the Linux account's GIO/MIME handler. Choose **Загрузить файл** in a folder's context menu to drop a file into the upload dialog and see progress and completion. Desktop and Explorer support selection by dragging from empty space, Ctrl-click, Shift-click and Ctrl+A. Drag selected desktop shortcuts to move them together on the grid. Create desktop shortcuts by dragging from the Explorer or Programs, through their context menus, or through **Create Shortcut** on the desktop. Shortcuts and installed apps open with a double-click or Enter.

Desktop shortcuts follow the Linux account across devices. CLD/OS imports shortcuts saved by older versions when you open the desktop in the browser where you created them. The icon grid layout remains specific to each browser.

Accessible filesystems mounted under `/media`, `/run/media` or `/mnt` appear as drives on the desktop. Double-click a drive to open its mount point in Explorer.

WebGUI Settings offers Russian and English interface labels, light and dark themes, local wallpaper uploads and text and icon scales. Its fixed-size window fits inside smaller viewports with scrolling when needed. The browser converts custom PNG, JPEG and WebP wallpapers to a sized image for local storage. In the terminal, open **Шрифт…** from the context menu to browse fontconfig's catalog on the host. The selected face is downloaded automatically. The bottom panel uses React95 `TaskBar` and `List`.

The XDG FileChooser portal uses the Explorer for open and save dialogs. Qt applications need the matching `qt5-xdgdesktopportal-platformtheme` or `qt6-xdgdesktopportal-platformtheme` package. Toolkits that draw their own file browser continue to display it inside the application window.

## WebGUI app store

Set `CLD_STORE_URL` for the gateway to the HTTPS origin of a registry container. Use a distinct origin on the same site so the embedded player can request a user's authorized media. The app store in the Start menu saves installed versions to the Linux account's library. It shows available updates when the catalog is refreshed. The media player reads selected host files with HTTP range requests and uses browser audio and video decoding. When the player is installed, Explorer and desktop shortcuts send browser-supported media to it. Other files open with the Linux account's system association. Player 1.2.0 starts playback on open when the browser permits autoplay.

When FFmpeg is installed, fragmented MP4 files get a temporary seekable representation for browser playback. The audio and video tracks are copied directly into the container with its index at the front.

The hosted catalog at `https://cld-store.dekimdev.ru` offers the media player, Calculator, Notepad, Paint, Clock and Character Map. It can be set as the store URL for a shell on the same site when the shell origin is permitted by the catalog. Notepad and Paint use Explorer to open and save directly selected host files up to 4 MiB. Paint saves PNG.

## Verify

```sh
systemctl is-active cld-os.service cld-os-broker.service
sudo curl --cacert /etc/cld-os/tls/cert.pem https://localhost:18443/health
sudo journalctl -u cld-os.service -u cld-os-broker.service
```

With Mousepad and KCalc installed, `sudo sh tests/smoke-host.sh` verifies host PAM, filesystem and session isolation, PTY, application discovery, per-window rendering and reconnect. It creates and removes two temporary Linux accounts. `tests/browser.mjs` is a Chromium browser test for the same deployed desktop.
