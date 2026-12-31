export const STORAGE_KEYS = {
  folders: 'framevault.folders',
  sortBy: 'framevault.sortBy',
  recursive: 'framevault.recursive',
  volume: 'framevault.volume',
  muted: 'framevault.muted',
  playbackRate: 'framevault.playbackRate'
};

export const SORT_LABELS = {
  newest: 'Newest',
  oldest: 'Oldest',
  name: 'Name A–Z',
  size: 'Largest Size'
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function naturalCompare(a, b) {
  return collator.compare(a || '', b || '');
}

export function buildMediaUrl(filePath) {
  return `media://stream/?p=${encodeURIComponent(filePath)}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx <= 1 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatShortDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const now = new Date();
  const options =
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
  return date.toLocaleDateString(undefined, options);
}

export function folderBaseName(folderPath) {
  if (!folderPath) return '';
  const trimmed = folderPath.replace(/[\\/]+$/, '');
  if (!trimmed) return folderPath;
  if (/^[a-zA-Z]:$/.test(trimmed)) return `${trimmed}\\`;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || folderPath;
}

export function normalizePathKey(folderPath, platform = 'win32') {
  const cleaned = String(folderPath || '').trim().replace(/[\\/]+$/, '');
  if (/^[a-zA-Z]:$/.test(cleaned)) return `${cleaned.toLowerCase()}\\`;
  return platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

export function debounce(fn, delay = 80) {
  let timer = null;
  return (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, delay);
  };
}

export function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues
  }
}

export function clamp(val, min, max) {
  return Math.min(Math.max(val, min), max);
}
