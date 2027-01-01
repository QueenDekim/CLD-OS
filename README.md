<p align="center">
  <img src="docs/logo.png" width="128" height="128" alt="CLD/OS">
</p>

# CLD/OS

CLD/OS provides a browser desktop for Debian-based hosts and runs graphical applications on a headless server. Install `cld-os` for Xorg or `cld-os-wayland` for native Wayland and X11 applications through XWayland.

It uses the [React95](https://github.com/React95/React95) Win95 theme and icons for its Start menu, taskbar, Explorer, terminal, settings, and system tools. Users sign in through Linux PAM, and their applications and file operations run with their Linux UID and groups. Each account has a private headless display.

![web-gui](docs/screenshot.png)

## Install and administer

Enable `i386` for the required 32-bit graphics libraries and install the `amd64` package on Debian-based distributions from the signed APT archive or a standalone `.deb`. The package includes the WebGUI and the `cld-os` administration command. [Installation and configuration guide](docs/install.md)

You can run the Debian 12 image from `ghcr.io/queendekim/cld-os` with Docker Compose. The `latest` tag runs Xorg and the `wayland` tag runs Sway with XWayland. The container account has `sudo` by default. [Docker deployment](docs/install.md#run-with-docker)

***Tested on Ubuntu 24.04 and Debian 12***

Use `cld-os` for local administration or open **Start → CLD/OS Service** in the WebGUI as a member of `cld-os-admin`. Both interfaces can stage, validate, and apply service configuration.

The package version follows `<major>.<minor>.<patch>-<short Git SHA>`. [Building and publishing releases](docs/release.md)

## Workspaces

Each Linux account has a server-side workspace. Reloading or closing a browser tab leaves native applications and terminals running. Signing in as the same account from another device reconnects to the same workspace and restores open windows, their layout, and state reported by integrated WebGUI apps. **Start → Shut Down** ends the workspace. Restarting the CLD/OS broker or the host also ends running workspaces.

Window positions, desktop shortcuts, and taskbar pins are saved with the Linux account. The shortcut grid, theme, language, scaling, Explorer view, and taskbar appearance are browser preferences. The broker requests a systemd-logind idle inhibitor while a workspace is active.

Click the account name or avatar in **Start** to open the profile. CLD/OS uses the Linux account's name and avatar by default. A custom display name and avatar are saved to the account's WebGUI profile. The broker keeps a copy of display names and avatar thumbnails for the **My Server** user list, including profiles stored in private home directories. The **Password** tab changes the Linux password using the host's password policy and requires the current password.

## Applications

**Programs** discovers user and system freedesktop entries through GIO, including Flatpak and Snap launchers. It groups apps by their desktop-entry categories and uses their installed icons when available. Refresh the list after installing or removing host apps. Use **Start → Run** for executables without a launcher. The **Run with sudo** action follows the host's sudo policy. On hosts with systemd-logind, CLD/OS registers a remote session and starts a graphical PolicyKit agent for application authorization prompts.

CLD/OS streams individual application windows over WebSocket. The Wayland package runs Sway with virtual outputs and connects GTK and Qt apps to Wayland when their toolkit supports it. X11 clients in that session connect to XWayland. Windows that start maximised or fullscreen are returned to windowed mode during startup. Maximising a window in WebGUI fills the workspace up to the taskbar.

Streamed applications see a virtual touchscreen through XInput2. The browser forwards each contact's position and lifecycle independently, so the application can interpret multi-touch itself.

HTTPS web apps that allow framing can be shared in `/etc/cld-os/web-apps.json` or added to a personal desktop from **Create shortcut → Web app…**. They render in the browser, as do installed WebGUI store apps.

The Store also supports installable shortcuts to HTTPS sites that allow framing. The shortcut is installed locally and the site opens in its own origin inside a desktop window.

```json
[{ "name": "Example app", "url": "https://apps.example.org/tools/" }]
```

### Native windows, input, and audio

Native windows open at their measured geometry. Resizable windows can be resized to fit the browser, and fixed-size windows are scaled proportionally when needed. A taskbar context-menu action resets a window's size and position. The desktop displays native dialogs and popup menus, mirrors host minimize requests, and presents XEmbed and StatusNotifier tray icons.

The focused window captures the pointer when the application requests confinement and the browser permits pointer lock. Click **Capture mouse** if the browser requires a gesture. **Ctrl+Alt+M** releases the pointer and clears focus so capture can resume when you return to the window. On browsers with Keyboard Lock, choose **Full screen** from the desktop context menu to send short **Esc** presses to the application during capture. The browser retains its emergency escape gesture. Native input supports Russian keyboard input and text clipboard integration.

The speaker button connects the browser to the workspace's PulseAudio stream. The browser receives Opus when supported and PCM otherwise. CLD/OS stops forwarding audio from identified applications after their last window closes. The tray volume control saves the level to the Linux account's profile. The keyboard layout indicator updates from browser layout events and keys typed in the desktop or integrated store apps. It shows a dash when the layout is unknown.

### Streaming

In **WebGUI Settings → Streaming**, set the cap for visible windows from 5 to 60 FPS (30 FPS by default), the color depth to 24, 16, or 8 bits, and, when adaptive bitrate is enabled, the target from 1,000 to 24,000 kbps. With adaptation off, the encoder prioritizes image quality without a per-frame byte budget. Traffic can exceed the saved target and a slow connection can reduce delivered FPS. Color depth controls the precision of the pixels before compression. The optional MangoHud package caps compatible OpenGL and Vulkan applications at 60 FPS on the host.

**Adaptive bitrate** uses frame acknowledgements and browser rendering progress to lower the encoding target to a minimum of 1,000 kbps when frames stay backed up. It gradually raises the target toward the configured rate after delivery recovers, including when the application renders below the cap. Actual frame rate depends on the application, encoder, and connection. Capture and encoding run separately from input, and the stream can send changed regions and recover from stalled decoding or connections.

Enable **Streaming debug overlay** to see each native stream's painted frame rate, actual throughput, adaptive target when enabled, and X11 cursor coordinates in pixels relative to the application window. The browser refreshes one pixel at each frame interval when the capture is unchanged. The overlay counts these refreshes and marks static windows as idle. After congestion clears, an idle stream can recover its target and refresh the full image. A desktop notification reports degraded or interrupted connectivity based on repeated checks of the browser's connection to CLD/OS.

In fullscreen mode, the Windows or Super key opens Start, and Alt+Tab switches windows when the browser and operating system deliver those keys to the page.

On touchscreens, tapping a native text field can open the device keyboard when the app reports its focus through AT-SPI and the browser supports programmatic keyboard display. The **Keyboard** button opens it directly for other apps and browsers.

The package depends on FFmpeg. For supported streams, H.264 uses the first working low-latency FFmpeg hardware encoder (including NVENC on WSL2, VA-API, Quick Sync and AMF) when **WebGUI Settings → Streaming → GPU acceleration for streaming** is enabled, and uses `libx264` for software encoding. The GPU option defaults to enabled when a working hardware encoder is detected. JPEG and changed-region updates cover cases where video encoding or WebCodecs decoding is unavailable and small or localized updates suit still-frame capture. A browser decoder failure switches the active connection to image frames.

## Desktop tools

Explorer provides a directory tree and persistent icon or details view. It supports multi-selection, file operations under the Linux account's permissions, and opening files through the account's MIME associations. If the default image handler fails at launch, CLD/OS tries another registered handler. **Upload file** shows a progress dialog and sends the file in 1 MiB chunks. Explorer uploads have no fixed total-size limit. Explorer's download action supports individual files up to 4 MiB.

Open Explorer again or choose **Open in a new window** from a folder's context menu. Each Explorer window keeps its own directory and navigation history. Drag files or folders between Explorer windows to move them. Hold **Ctrl** to copy them, or use the shared Cut, Copy, and Paste commands. Web apps also open in separate windows and keep their own state.

Create shortcuts to apps, files, or folders by dragging to the desktop or using the relevant context menu. Shortcuts and entries in **Programs** open with a double-click. Drag selected desktop icons together and drop them onto the grid. **Delete** prompts for confirmation. Accessible mounts under `/media`, `/run/media`, and `/mnt` appear on the desktop.

The taskbar groups windows by application. Hover over a group or click it to choose a window. The **…** button lists groups that do not fit. Drag an application from **Programs** or an application shortcut from the desktop onto the taskbar to pin it. Explorer, Programs, and Terminal are pinned by default. The desktop includes an App Store shortcut. Change the taskbar height and choose icon-only buttons in **WebGUI Settings → Personalization**.

**WebGUI Settings → Screen Saver** offers sixteen presets, including Flying Windows, 3D Pipes, 3D Maze, 3D Text, 3D Flying Objects, 3D Flower Box, and five Microsoft Plus! effects. Marquee and 3D Text accept custom text. Science applies a moving lens to a snapshot of the workspace. CLD/OS preloads the React renderer and required media when a preset is selected. The 3D effects use WebGL 2, and WebGPU can present the browser-rendered frames when available. When **Require a password on resume** is enabled, the server locks the session as the idle screen saver starts. The password prompt appears when you move the pointer or press a key. The preview only shows the animation. Automatic activation waits while a framed web app has keyboard focus.

To see the CLD/OS version, host OS, kernel, and architecture, choose **WebGUI Settings → About → Details** or run `winver` from **Start → Run**.

CLD/OS temporarily uses the published `@dekimdev/screensavers` package. The standard `npm ci` and `npm run build` commands include the renderer and its media. [Screen saver package](https://www.npmjs.com/package/@dekimdev/screensavers)

Right-click the taskbar to open **My Server**, go directly to **Personalization**, or choose a program to pin. **My Server** lists processes by owner, services, installed Debian packages, physical and virtual network adapters, disks, users, and groups. Select an owned process and choose a signal before confirming. CLD/OS administrators can change adapter state and edit local interactive accounts. The **Logs** tab and the service journal show new entries as they arrive, subject to the Linux account's journal permissions. Filter by message, source, or priority. Scrolling up pauses following, and scrolling to the bottom or selecting **Jump to end** resumes it.

The XDG FileChooser portal opens the WebGUI Explorer for compatible file dialogs. Qt applications can use the corresponding `qt5-xdgdesktopportal-platformtheme` or `qt6-xdgdesktopportal-platformtheme` package. Applications with their own file browsers display those dialogs in their native windows.

**WebGUI Settings** has tabs for the interface, wallpapers, streaming, and About. Choose English or Russian labels, light or dark themes, and text and icon scales. Upload PNG, JPEG, WebP or animated GIF wallpapers, or select an image on the host. Custom wallpapers are saved separately in the user's home directory and can be renamed or deleted from the wallpaper gallery. The Explorer context menu also offers **Set as wallpaper** for images.

Open **Desktop context menu → Widgets** to show CPU and memory charts or add individual disk, HTTP, and ICMP widgets. The CPU widget shows total usage history and one pie sector per core. CLD/OS groups a core's hardware threads using Linux's reported CPU topology. Darker sectors indicate higher usage, and the scrollable legend lists each core's percentage. The memory widget shows usage history alongside a pie with used, free, cached, buffer, and shared memory. It also shows the Linux estimate of memory available to applications. Choose a whole disk such as `/dev/sda` or `/dev/nvme0n1` in each disk widget. The chart shows the device's read and write rates even when it has no mounted filesystems. The pie sums used and free space across mounted filesystems attributable to that one disk. Set each network check's address separately. Drag the title bar or move it with the arrow keys to snap each widget to an 8-pixel grid. CLD/OS saves the targets and positions in the Linux user's profile. On compact screens, smaller widgets are arranged below the desktop shortcuts and scroll with them. ICMP checks use `iputils-ping`.

In the terminal, open **Font…** from the context menu to select a font from the host's fontconfig catalog. The selected font is loaded on demand. The **My Server** window shows processes, services, packages, logs, networking, storage, and account information. System actions use the host's authorization policy.

## WebGUI app store

The store in the Start menu downloads and verifies a versioned package before adding it to the Linux account's library. CLD/OS serves the installed files from the host and runs them in an isolated application window. Installed apps can open while the store is unavailable. Online features such as Internet Radio and Solitaire rankings still need a network connection. Apps installed before CLD/OS 1.10 download their local package the first time they open.

The catalog includes Media Player, Calculator, Notepad, Paint, Clock, Character Map, and File Associations. Notepad and Paint can open and save host documents up to 4 MiB through Explorer. Paint saves PNG. Character Map can load host fonts. File Associations finds a file type by extension or MIME type and sets the Linux account's default application from its registered handlers.

Media Player declares the same file picker permission as document editors. The SDK file picker supports document buffers and streamed audio and video. Browser-supported media opens in the first installed app whose manifest registers a media handler. The desktop reads selected media through the authenticated session and transfers the bytes over the window’s private message channel. SDK 2.0.4 supports incremental reads or a frame-local Blob URL for playback and seeking after buffering. Locking the desktop revokes media access. Reopen the file after unlocking. FFmpeg prepares seekable copies of fragmented MP4s by remuxing the audio and video tracks without transcoding them. Files the browser cannot play open through the host's MIME association.

The app store uses the English-language CLD/OS catalog at `https://cld-store.dekimdev.ru`. Integrated app controls follow the language chosen in **WebGUI Settings**. Native applications use their own translations and host locale settings. In addition to the standard desktop apps, the catalog includes Internet Radio, Markdown Editor, Minesweeper, Klondike Solitaire, FreeCell Solitaire, Function Plotter, IRC Client, 3D Model Viewer, Binary Editor, and DOOM. The DOOM package includes the WebAssembly for the original shareware episode and plays without audio. Create shortcuts to HTTPS web apps from **Desktop context menu → Create shortcut → Web app**. [Hosted catalog](https://cld-store.dekimdev.ru/v1/apps)

The IRC client connects to servers that offer secure IRCv3 WebSocket access. 3D Model Viewer supports GLB, glTF, OBJ, STL, PLY and FBX. Binary Editor opens and saves files up to 4 MiB through Explorer, with disassembly for executable formats supported by the host's `objdump` from `binutils`.

The administration apps install and open independently. They require membership in `cld-os-admin`.

- **Package Manager** searches and installs from APT, Snap, and configured Flatpak remotes, or looks up a Python package by its exact PyPI name for pipx. View installed executable paths and remove packages using the selected manager's purge options.
- **Configuration Editor** finds package-managed system and common user configuration files. It opens UTF-8 files up to 16 KiB with line numbers and syntax highlighting.
- **Disk Monitor** shows drive type, available SMART sensors, estimated health, and live read and write charts. SMART details require `smartmontools`.
- **Network Analyzer** captures packet headers from a selected host interface until stopped or for a timed interval and exports a PCAP. Captures require `tcpdump` and have a 70,000-packet limit.
- **Docker Manager** manages containers. Server Services, Samba Directory, QEMU Manager, Mail Server, and Firewall Manager are temporarily hidden from the catalog.

Klondike uses classic Windows move and time scoring. FreeCell ranks completed deals by moves and time. Both games start an online deal by default and publish a completed result under the CLD/OS profile's display name. The store validates the moves and ranks each Linux account independently, including accounts with identical display names. Games offer offline play when an online deal is unavailable.

The tray volume controls native audio and the store's Media Player and Internet Radio. Internet Radio includes a snapshot of public HTTPS stations from Radio Browser with region, country, and name filters. **My stations** saves direct HTTP and HTTPS stream URLs per user across sessions and devices. CLD/OS relays public HTTP streams through the signed-in host. The connection from the host to an HTTP station is unencrypted. Binary Editor shows a pageable instruction listing, searchable symbols, and address navigation. Markdown Editor highlights fenced code blocks that specify their language.

The Store displays the author profile declared in each app manifest. The Web Apps SDK includes tools to scaffold, build, and package apps, plus the source of the public catalog apps. After cloning CLD/OS, run `git submodule update --init --recursive` to fetch the SDK into `store/web-apps-sdk`. Submit new apps and version updates to the SDK repository. The Store publishes packages from its main branch. [CLD/OS Web Apps SDK](https://github.com/QueenDekim/CLD-OS-web-apps-SDK)

### CLD/OS Studio

Open **Start → CLD/OS Studio** or run `studio`. The built-in Monaco editor starts with the SDK counter example. Edit `app.tsx`, add modules and styles, and set your app name, React95 icon and author profile in `manifest.json`. The Studio project ID is independent of the manifest ID. Different local projects can test the same application without replacing one another. Check the generated author URL before sharing.

Press **Ctrl+S** to save a private draft on the host. **F5** compiles the project in your browser, installs it in **Programs** for your account and opens a sandboxed window. A failed build leaves the previous installation intact. Uninstalling from Studio keeps the source. **ZIP** exports source files for the SDK toolchain.

An asterisk marks each modified file tab. **Project → Run** offers **Debug**, **Install**, **Install and run** and **Uninstall**. Debug runs an in-memory build in the sandbox, with separate SDK state, a live preview, console messages, runtime errors and click events. Restart recompiles the current source. Stop closes the preview. Install leaves the application closed. **Project → Delete project** asks for confirmation before removing the Studio source, folder entry and any locally installed build. Imported originals are untouched.

The **Terminal** tab opens your Linux shell in a private working copy of the active project. Switch tabs, save or build to synchronize changes. If a file changed on both sides, reconcile the contents before saving. Save before refreshing the page or signing out. The checkout is temporary and does not include SDK dependencies installed for the browser compiler. Newly generated node_modules, Git metadata and symbolic links are excluded. The same project size and file count limits apply.

Use **File → Open folder** or **Open ZIP** to import a private copy from the host. You can also drop a ZIP from your computer onto Studio. Choose a new ID if a project already exists. The original directory and archive stay unchanged. **Project → Rename project folder** changes the name in Studio and preserves the application ID and shortcuts.

Choose **File → Empty project** for a blank workspace. Create files and folders from **File** or right-click a folder. Enter a relative path to create nested items. Click files to open tabs. Closing a tab retains your edits. Renaming a file or folder updates static relative imports in parseable JS and TS modules. Check dynamic imports, CSS URLs and other references manually.

Drafts can contain arbitrary file extensions, files without extensions, binary assets and empty directories. Drop files onto a folder in the tree to import them there. Drag files or directories from CLD/OS Explorer to copy them into the project. Non-UTF-8 files and files containing null bytes are preserved as binary data. Folder imports skip symlinks, Git metadata, node_modules and __MACOSX. Review hidden files before exporting a ZIP.

Press **Alt+P** to find a file by name or path. Use the arrow keys to select a result and Enter to open it. Click a segment above the editor to reveal it in the project tree. Middle-click a tab to close it. The **Problems** tab lists Monaco diagnostics. Select a diagnostic to jump to its line and column. Build messages appear under **Output**.

Drag items within the tree to move them. Hold Ctrl or Command to copy. Drop onto the project name or empty space to return items to the root. Hover over a closed folder to expand it. Select multiple items with Ctrl or Shift. The tree supports Ctrl+X/C/V, Ctrl+A, Ctrl+F, F2 and Delete. Drag the divider to resize the tree. Double-click it to restore the default width.

Moving a file updates open tabs, the entry point and relative static module imports in parsable scripts. Check dynamic imports, CSS URLs and paths in custom configuration files manually. A name conflict cancels the entire move.

To run a project, supply a runtime-2 `manifest.json` with a React95 icon name. Right-click a JS, JSX, TS or TSX file and choose **Set as entry point** to update the module script in `index.html`. Without that script Studio uses `app.tsx` or the only script in the project. Import CSS from the entry module. Use `?raw` for text or `?url` for an embedded asset. React, React DOM client, React95 Core and Icons, and the CLD/OS SDK are bundled. Extra npm dependencies require the standalone SDK. For built SDK packages Studio supports a single bundled JavaScript module and CSS. Custom HTML layouts and split bundles are unsupported.

Each account can store 100 projects with up to 512 entries, 64 path components, 2 MiB of serialised source and 2 MiB of compiled output per project. ZIP uploads are limited to 4 MiB. Initialise the SDK submodule before building CLD/OS.

Each Store app declares an icon using a React95 component name or a PNG path relative to `manifest.json`. The Store shows a preview before installation. Installed apps load their icons from the host's local package cache.

Use **Suggest Your App** in the Store toolbar to open the SDK repository.

The Store also includes 3-4-Go!, a kart racer by [lassedtu](https://github.com/lassedtu). The CLD/OS edition offers four tracks, time trials, races against computer drivers, and keyboard and touch controls. Online lobbies and global time records use the Store's race service and require CLD/OS 1.15.1 or later. [3-4-Go! documentation and credits](https://github.com/QueenDekim/CLD-OS-web-apps-SDK/tree/main/apps/three-four-go)

## Verify

```sh
systemctl is-active cld-os.service cld-os-broker.service
sudo curl --cacert /etc/cld-os/tls/cert.pem https://localhost:18443/health
sudo journalctl -u cld-os.service -u cld-os-broker.service
```

On a test host with Mousepad and KCalc installed, run `sudo sh tests/smoke-host.sh` to exercise PAM login, filesystem and session isolation, terminals, application discovery, streaming, and reconnection. The script creates and removes two temporary Linux accounts. Run `sudo sh tests/smoke-host.sh stream-recovery.py` to exercise recovery after an unacknowledged frame. The `tests/` directory also includes Chromium checks for the WebGUI, pointer capture, window geometry, media playback, and store apps.

## Credits

Developed by [Victor Collins (DekimDev)](https://github.com/QueenDekim). The shell uses [React95](https://github.com/React95/React95). The Store also includes 3-4-Go!, a kart racer by [lassedtu](https://github.com/lassedtu).
