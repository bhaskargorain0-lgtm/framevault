# FrameVault

A modern, lightweight Windows desktop video gallery and built-in video player built with Electron and vanilla HTML/CSS/JavaScript.

## Features

- **Minimalist Dark Mode UI** — Clean obsidian theme with rounded 16:9 cards, smooth hover animations, subtle format tags, and native Windows 11 titlebar controls.
- **Automatic Folder & Drive Scanner** — Select one or more local folders or quick-pick detected Windows drives (`C:\`, `D:\`, etc.) to recursively index `.mp4`, `.mkv`, `.mov`, `.avi`, and `.webm` files. System and hidden folders are skipped automatically.
- **Smart Auto-Generated Thumbnails & Duration Cache** — Captures crisp 16:9 thumbnails using Chromium's video engine (skipping dark fade-in opening frames) and caches them with durations in `userData` for instant relaunches.
- **Remembered Library** — Selected folders, sort preference, recursive toggle, volume, mute state, and playback speed are stored in `localStorage` so the gallery loads automatically on launch.
- **Search, Format Filters & Sorting** — Instant live search (`Ctrl+F` or `/`), format filter pills (when multiple formats exist), and sorting by **Newest**, **Oldest**, **Name A–Z**, or **Largest Size**.
- **Built-in Video Player** — Clicking any card opens playback directly inside the app (never launching an external player) with:
  - Play / Pause
  - Interactive seek bar with buffered indicator and hover timestamp preview
  - Volume / Mute slider
  - Playback speed selector (`0.5x`, `1x`, `1.25x`, `1.5x`, `2x`)
  - Previous / Next video navigation (following your current filtered/sorted list)
  - Fullscreen toggle (`F` or double-click)
  - Clear **Back to Gallery** button (`Esc`)
- **Secure Local Streaming** — Streams local files through a scoped custom `media://` protocol supporting HTTP `Range` requests (`206 Partial Content`) for smooth seeking in large files, with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.

## Keyboard Shortcuts (Player)

| Key | Action |
| --- | --- |
| `Space` / `K` | Play / Pause |
| `←` / `→` | Seek ±5 seconds |
| `J` / `L` | Seek ±10 seconds |
| `↑` / `↓` | Volume up / down |
| `M` | Mute / Unmute |
| `Shift+P` / `Shift+N` | Previous / Next video |
| `F` | Toggle fullscreen |
| `Esc` | Exit fullscreen / Back to Gallery |
| `?` | Toggle shortcuts menu |

## Getting Started (Windows)

Requirements: [Node.js](https://nodejs.org/) 18+ (recommended 20 or 22 LTS).

```bash
cd framevault
npm install
npm start
```

## Building the Windows `.exe`

To build both the Windows NSIS installer and standalone portable executable:

```bash
npm run build:win
```

To build only the portable `.exe`:

```bash
npm run build:portable
```

Output installers are written to the `dist/` directory.

## Project Structure

```text
framevault/
├── package.json         # Electron & electron-builder Windows config
├── assets/
│   └── icon.png         # App icon (automatically converted to .ico on build)
├── main/
│   ├── main.js          # BrowserWindow, media:// Range protocol, IPC & disk cache
│   ├── preload.js       # Secure contextBridge API
│   └── scanner.js       # Recursive video scanner & Windows drive detector
└── renderer/
    ├── index.html       # Titlebar, gallery toolbar, empty state & player markup
    ├── styles.css       # Dark mode design system, cards & player controls
    ├── utils.js         # Formatting, sorting, debounce & localStorage helpers
    ├── thumbnails.js    # Concurrency-limited offscreen thumbnail generator
    ├── player.js        # Built-in custom video player controller
    └── app.js           # State, scanning, filtering, sorting & gallery renderer
```

## Format & Codec Notes

Chromium natively decodes **MP4 (H.264/AAC)**, **WebM (VP8/VP9/Opus)**, and compatible **MOV/MKV** containers directly inside the app. Files using proprietary codecs not supported by Chromium (such as legacy DivX/Xvid inside `.avi` or certain licensed audio tracks) display a clean placeholder thumbnail and an in-app compatibility message rather than launching an external player.
