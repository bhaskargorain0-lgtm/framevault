const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const SUPPORTED_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm']);

const IGNORED_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'node_modules',
  '.git',
  'appdata',
  'recovery',
  '$winreagent',
  'perflogs',
  '.trash',
  '.thumbnails',
  '.cache',
  '__pycache__'
]);

const MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo'
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function isVideoFile(filePath) {
  return SUPPORTED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function normalizeForComparison(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathWithinRoots(filePath, roots) {
  if (!filePath || typeof filePath !== 'string' || !roots || roots.size === 0) {
    return false;
  }
  if (!isVideoFile(filePath)) {
    return false;
  }
  const normalizedTarget = normalizeForComparison(filePath);
  for (const root of roots) {
    const normalizedRoot = normalizeForComparison(root);
    const rootWithSep = normalizedRoot.endsWith(path.sep)
      ? normalizedRoot
      : normalizedRoot + path.sep;
    if (normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep)) {
      return true;
    }
  }
  return false;
}

function makeCacheKey(filePath, size, mtimeMs) {
  const normalized = normalizeForComparison(filePath);
  const raw = `${normalized}|${size}|${Math.floor(mtimeMs)}`;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function cleanDisplayName(fileName) {
  const ext = path.extname(fileName);
  return path.basename(fileName, ext);
}

/**
 * Recursively scans folders for supported video files.
 * Deduplicates across overlapping folders and skips system/hidden directories.
 */
async function scanFolders(folderPaths, options = {}) {
  const {
    recursive = true,
    signal = null,
    onProgress = null
  } = options;

  const seenFiles = new Set();
  const seenDirs = new Set();
  const videos = [];
  const errors = [];
  const folderCounts = {};
  let scannedDirs = 0;
  let totalSize = 0;
  let cancelled = false;
  let lastProgressEmit = 0;

  const emitProgress = (force = false, currentDir = '') => {
    if (typeof onProgress !== 'function') return;
    const now = Date.now();
    if (!force && now - lastProgressEmit < 90) return;
    lastProgressEmit = now;
    onProgress({
      scannedDirs,
      foundCount: videos.length,
      currentDir,
      done: false
    });
  };

  for (const rawFolder of folderPaths) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    if (!rawFolder || typeof rawFolder !== 'string') continue;

    const rootPath = path.resolve(rawFolder);
    let rootCount = 0;
    folderCounts[rootPath] = 0;

    try {
      const rootStat = await fsp.stat(rootPath);
      if (!rootStat.isDirectory()) {
        errors.push({ path: rootPath, message: 'Path is not a directory.' });
        continue;
      }
    } catch (err) {
      errors.push({ path: rootPath, message: err.code === 'ENOENT' ? 'Folder not found.' : err.message });
      continue;
    }

    const queue = [rootPath];

    while (queue.length > 0) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }

      const currentDir = queue.shift();
      const normDir = normalizeForComparison(currentDir);
      if (seenDirs.has(normDir)) continue;
      seenDirs.add(normDir);

      scannedDirs += 1;
      emitProgress(false, currentDir);

      let entries;
      try {
        entries = await fsp.readdir(currentDir, { withFileTypes: true });
      } catch (err) {
        if (err.code !== 'EACCES' && err.code !== 'EPERM') {
          errors.push({ path: currentDir, message: err.message });
        }
        continue;
      }

      for (const entry of entries) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }

        const entryName = entry.name;
        const fullPath = path.join(currentDir, entryName);

        if (entry.isSymbolicLink()) continue;

        if (entry.isDirectory()) {
          if (!recursive) continue;
          const lower = entryName.toLowerCase();
          if (IGNORED_DIRS.has(lower) || lower.startsWith('.')) continue;
          queue.push(fullPath);
          continue;
        }

        if (!entry.isFile() || !isVideoFile(entryName)) continue;

        const normFile = normalizeForComparison(fullPath);
        if (seenFiles.has(normFile)) continue;

        let stats;
        try {
          stats = await fsp.stat(fullPath);
        } catch {
          continue;
        }

        if (!stats.isFile() || stats.size === 0) continue;

        seenFiles.add(normFile);
        const ext = path.extname(entryName).toLowerCase();
        const cacheKey = makeCacheKey(fullPath, stats.size, stats.mtimeMs);
        totalSize += stats.size;
        rootCount += 1;

        videos.push({
          id: cacheKey,
          path: fullPath,
          rootFolder: rootPath,
          folderName: path.basename(currentDir) || currentDir,
          dirPath: currentDir,
          fileName: entryName,
          name: cleanDisplayName(entryName),
          ext: ext.slice(1).toUpperCase(),
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          birthtimeMs: stats.birthtimeMs || stats.mtimeMs
        });
      }
    }

    folderCounts[rootPath] = rootCount;
  }

  emitProgress(true, '');

  return {
    videos,
    folderCounts,
    errors,
    totalSize,
    scannedDirs,
    cancelled
  };
}

function execPowerShell(command) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 3500, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve('');
        resolve(stdout.trim());
      }
    );
  });
}

async function detectWindowsDrives() {
  const drives = [];
  const psScript = [
    '$disks = Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3,4 } |',
    'Select-Object DeviceID, VolumeName, DriveType, Size, FreeSpace;',
    '$disks | ConvertTo-Json -Compress'
  ].join(' ');

  const raw = await execPowerShell(psScript);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const disk of list) {
        if (!disk || !disk.DeviceID) continue;
        const drivePath = `${disk.DeviceID}\\`;
        const typeMap = { 2: 'removable', 3: 'local', 4: 'network' };
        drives.push({
          path: drivePath,
          name: disk.VolumeName ? `${disk.VolumeName} (${disk.DeviceID})` : `Local Disk (${disk.DeviceID})`,
          kind: typeMap[disk.DriveType] || 'local',
          freeBytes: Number(disk.FreeSpace) || 0,
          totalBytes: Number(disk.Size) || 0
        });
      }
    } catch {
      // Fallback below
    }
  }

  if (drives.length === 0) {
    const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    for (const letter of letters) {
      const drivePath = `${letter}:\\`;
      try {
        await fsp.access(drivePath, fs.constants.R_OK);
        drives.push({
          path: drivePath,
          name: `Local Disk (${letter}:)`,
          kind: 'local',
          freeBytes: 0,
          totalBytes: 0
        });
      } catch {
        // Drive not mounted
      }
    }
  }

  return drives;
}

async function getQuickFolders() {
  const home = os.homedir();
  const candidates = [
    { label: 'Videos', path: path.join(home, 'Videos') },
    { label: 'Downloads', path: path.join(home, 'Downloads') },
    { label: 'Desktop', path: path.join(home, 'Desktop') }
  ];

  const existing = [];
  for (const item of candidates) {
    try {
      const st = await fsp.stat(item.path);
      if (st.isDirectory()) {
        existing.push({
          path: item.path,
          name: item.label,
          kind: 'folder',
          freeBytes: 0,
          totalBytes: 0
        });
      }
    } catch {
      // Folder doesn't exist
    }
  }
  return existing;
}

async function detectDrivesAndLocations() {
  const quickFolders = await getQuickFolders();
  let drives = [];

  if (process.platform === 'win32') {
    drives = await detectWindowsDrives();
  } else {
    const home = os.homedir();
    drives = [
      {
        path: home,
        name: `Home (${path.basename(home) || home})`,
        kind: 'local',
        freeBytes: 0,
        totalBytes: 0
      }
    ];
  }

  return { drives, quickFolders };
}

module.exports = {
  SUPPORTED_EXTENSIONS,
  getMimeType,
  isVideoFile,
  normalizeForComparison,
  isPathWithinRoots,
  makeCacheKey,
  scanFolders,
  detectDrivesAndLocations
};
