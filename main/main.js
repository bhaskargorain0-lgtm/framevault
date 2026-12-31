const { app, BrowserWindow, dialog, ipcMain, protocol } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  getMimeType,
  isPathWithinRoots,
  scanFolders,
  detectDrivesAndLocations
} = require('./scanner');

const CACHE_KEY_RE = /^[a-f0-9]{64}$/;
const MAX_THUMB_BYTES = 2 * 1024 * 1024; // 2 MB sanity limit

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false
    }
  }
]);

let mainWindow = null;
let activeScanController = null;
const authorizedRoots = new Set();

let thumbsDir = '';
let metaFilePath = '';
let metadataCache = {};
let metaSaveTimer = null;

function initCachePaths() {
  const userData = app.getPath('userData');
  thumbsDir = path.join(userData, 'thumbs');
  metaFilePath = path.join(userData, 'metadata.json');
  fs.mkdirSync(thumbsDir, { recursive: true });

  try {
    if (fs.existsSync(metaFilePath)) {
      const raw = fs.readFileSync(metaFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        metadataCache = parsed;
      }
    }
  } catch {
    metadataCache = {};
  }
}

function scheduleMetadataSave() {
  if (metaSaveTimer) clearTimeout(metaSaveTimer);
  metaSaveTimer = setTimeout(async () => {
    metaSaveTimer = null;
    try {
      const tmpPath = `${metaFilePath}.tmp`;
      await fsp.writeFile(tmpPath, JSON.stringify(metadataCache), 'utf8');
      await fsp.rename(tmpPath, metaFilePath);
    } catch {
      // Non-fatal cache write error
    }
  }, 400);
}

function addAuthorizedRoots(folders) {
  if (!Array.isArray(folders)) return;
  for (const folder of folders) {
    if (typeof folder !== 'string' || !folder.trim()) continue;
    const resolved = path.resolve(folder);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        authorizedRoots.add(resolved);
      }
    } catch {
      // Ignore invalid or inaccessible root
    }
  }
}

function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Invalid URL', { status: 400 });
    }

    if (url.hostname !== 'stream') {
      return new Response('Not Found', { status: 404 });
    }

    const encodedPath = url.searchParams.get('p');
    if (!encodedPath) {
      return new Response('Missing file path', { status: 400 });
    }

    const filePath = path.resolve(encodedPath);
    if (!isPathWithinRoots(filePath, authorizedRoots)) {
      return new Response('Forbidden', { status: 403 });
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return new Response('File Not Found', { status: 404 });
    }

    if (!stat.isFile()) {
      return new Response('Not a file', { status: 404 });
    }

    const fileSize = stat.size;
    const mimeType = getMimeType(filePath);
    const rangeHeader = request.headers.get('range');

    const baseHeaders = {
      'Accept-Ranges': 'bytes',
      'Content-Type': mimeType,
      'Cache-Control': 'private, max-age=3600'
    };

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          ...baseHeaders,
          'Content-Length': String(fileSize)
        }
      });
    }

    let start = 0;
    let end = fileSize - 1;
    let status = 200;

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        return new Response('Malformed Range header', {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` }
        });
      }

      const startStr = match[1];
      const endStr = match[2];

      if (startStr === '' && endStr !== '') {
        const suffix = Number.parseInt(endStr, 10);
        start = Math.max(fileSize - suffix, 0);
        end = fileSize - 1;
      } else {
        start = startStr ? Number.parseInt(startStr, 10) : 0;
        end = endStr ? Number.parseInt(endStr, 10) : fileSize - 1;
      }

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` }
        });
      }

      end = Math.min(end, fileSize - 1);
      status = 206;
    }

    const chunkSize = end - start + 1;
    const nodeStream = fs.createReadStream(filePath, { start, end });

    // Ensure underlying file handle is released immediately if player cancels/seeks
    if (request.signal) {
      if (request.signal.aborted) {
        nodeStream.destroy();
      } else {
        request.signal.addEventListener('abort', () => nodeStream.destroy(), { once: true });
      }
    }

    const headers = {
      ...baseHeaders,
      'Content-Length': String(chunkSize)
    };
    if (status === 206) {
      headers['Content-Range'] = `bytes ${start}-${end}/${fileSize}`;
    }

    return new Response(Readable.toWeb(nodeStream), { status, headers });
  });
}

function registerIpcHandlers() {
  ipcMain.handle('system:getMeta', () => ({
    platform: process.platform,
    version: app.getVersion(),
    appName: 'FrameVault'
  }));

  ipcMain.handle('system:getDrives', async () => {
    return detectDrivesAndLocations();
  });

  ipcMain.handle('folders:select', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select video folders to scan',
      buttonLabel: 'Add Folders',
      properties: ['openDirectory', 'multiSelections']
    });
    if (result.canceled || !result.filePaths.length) return [];
    addAuthorizedRoots(result.filePaths);
    return result.filePaths.map((p) => path.resolve(p));
  });

  ipcMain.handle('folders:authorize', (_event, folders) => {
    authorizedRoots.clear();
    addAuthorizedRoots(folders);
    return Array.from(authorizedRoots);
  });

  ipcMain.handle('folders:scan', async (event, folders, options = {}) => {
    if (activeScanController) {
      activeScanController.abort();
      activeScanController = null;
    }

    const cleanFolders = Array.isArray(folders)
      ? folders.filter((p) => typeof p === 'string' && p.trim())
      : [];

    authorizedRoots.clear();
    addAuthorizedRoots(cleanFolders);

    const controller = new AbortController();
    activeScanController = controller;

    try {
      const result = await scanFolders(cleanFolders, {
        recursive: options.recursive !== false,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('scan:progress', progress);
          }
        }
      });
      return result;
    } finally {
      if (activeScanController === controller) {
        activeScanController = null;
      }
    }
  });

  ipcMain.handle('folders:cancelScan', () => {
    if (activeScanController) {
      activeScanController.abort();
      activeScanController = null;
      return true;
    }
    return false;
  });

  ipcMain.handle('cache:getBulk', async (_event, keys) => {
    if (!Array.isArray(keys)) return {};
    const out = {};

    await Promise.all(
      keys.map(async (key) => {
        if (typeof key !== 'string' || !CACHE_KEY_RE.test(key)) return;
        const meta = metadataCache[key];
        if (!meta) return;

        let thumbDataUrl = null;
        if (meta.hasThumb) {
          const thumbPath = path.join(thumbsDir, `${key}.jpg`);
          try {
            const buf = await fsp.readFile(thumbPath);
            thumbDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
          } catch {
            thumbDataUrl = null;
          }
        }

        out[key] = {
          duration: typeof meta.duration === 'number' ? meta.duration : null,
          width: typeof meta.width === 'number' ? meta.width : null,
          height: typeof meta.height === 'number' ? meta.height : null,
          unplayable: Boolean(meta.unplayable),
          thumbDataUrl
        };
      })
    );

    return out;
  });

  ipcMain.handle('cache:saveThumb', async (_event, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    const { key, duration, width, height, unplayable, dataUrl } = payload;
    if (typeof key !== 'string' || !CACHE_KEY_RE.test(key)) return false;

    let hasThumb = false;
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/jpeg;base64,')) {
      const base64 = dataUrl.slice('data:image/jpeg;base64,'.length);
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length > 0 && buffer.length <= MAX_THUMB_BYTES) {
        const thumbPath = path.join(thumbsDir, `${key}.jpg`);
        try {
          await fsp.writeFile(thumbPath, buffer);
          hasThumb = true;
        } catch {
          hasThumb = false;
        }
      }
    }

    metadataCache[key] = {
      duration: typeof duration === 'number' && Number.isFinite(duration) ? duration : null,
      width: typeof width === 'number' && Number.isFinite(width) ? width : null,
      height: typeof height === 'number' && Number.isFinite(height) ? height : null,
      unplayable: Boolean(unplayable),
      hasThumb
    };
    scheduleMetadataSave();
    return true;
  });

  ipcMain.handle('cache:prune', async (_event, activeKeys) => {
    if (!Array.isArray(activeKeys)) return 0;
    const keep = new Set(activeKeys.filter((k) => typeof k === 'string' && CACHE_KEY_RE.test(k)));
    let removed = 0;

    for (const key of Object.keys(metadataCache)) {
      if (!keep.has(key)) {
        delete metadataCache[key];
        removed += 1;
        const thumbPath = path.join(thumbsDir, `${key}.jpg`);
        fsp.unlink(thumbPath).catch(() => {});
      }
    }

    if (removed > 0) scheduleMetadataSave();
    return removed;
  });

  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
}

function createWindow() {
  const isWin = process.platform === 'win32';
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 780,
    minHeight: 540,
    backgroundColor: '#0c0d10',
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: isWin ? 'hidden' : 'hiddenInset',
    titleBarOverlay: isWin
      ? {
          color: '#0c0d10',
          symbolColor: '#d0d4dc',
          height: 44
        }
      : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Prevent arbitrary navigation / external popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('file://')) {
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  initCachePaths();
  registerMediaProtocol();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (metaSaveTimer) {
    clearTimeout(metaSaveTimer);
    try {
      fs.writeFileSync(metaFilePath, JSON.stringify(metadataCache), 'utf8');
    } catch {
      // Ignore shutdown flush error
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
