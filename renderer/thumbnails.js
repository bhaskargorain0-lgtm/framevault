import { buildMediaUrl } from './utils.js';

const THUMB_WIDTH = 480;
const THUMB_HEIGHT = 270;
const MAX_CONCURRENT = 2;
const PROBE_TIMEOUT_MS = 9000;

/**
 * Checks whether a captured canvas frame is almost entirely black/blank
 * so we can seek further past fade-in intros.
 */
function isFrameTooDark(ctx, width, height) {
  try {
    const data = ctx.getImageData(0, 0, width, height).data;
    let sum = 0;
    let count = 0;
    const step = 4 * 64; // sample evenly
    for (let i = 0; i < data.length; i += step) {
      const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sum += lum;
      count += 1;
    }
    return count > 0 && sum / count < 14;
  } catch {
    return false;
  }
}

function drawVideoCover(ctx, video, destW, destH) {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) return false;

  const srcRatio = srcW / srcH;
  const destRatio = destW / destH;
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcRatio > destRatio) {
    sw = srcH * destRatio;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / destRatio;
    sy = (srcH - sh) / 2;
  }

  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, destW, destH);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, destW, destH);
  return true;
}

function waitForEvent(target, eventName, timeoutMs) {
  return new Promise((resolve, reject) => {
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error('media-error'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(eventName, onOk);
      target.removeEventListener('error', onErr);
    };

    target.addEventListener(eventName, onOk, { once: true });
    target.addEventListener('error', onErr, { once: true });
  });
}

async function captureVideoMetadataAndThumb(videoInfo) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  const canvas = document.createElement('canvas');
  canvas.width = THUMB_WIDTH;
  canvas.height = THUMB_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const url = buildMediaUrl(videoInfo.path);

  try {
    video.src = url;
    await waitForEvent(video, 'loadedmetadata', PROBE_TIMEOUT_MS);

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
    const width = video.videoWidth || null;
    const height = video.videoHeight || null;

    if (!width || !height) {
      return { duration, width, height, unplayable: false, dataUrl: null };
    }

    // Choose candidate seek positions to avoid black opening frames
    const candidates = duration
      ? duration > 8
        ? [Math.min(duration * 0.14, 12), duration * 0.35, duration * 0.55]
        : [duration * 0.25, Math.min(duration * 0.5, duration - 0.1), 0]
      : [0];

    let capturedDataUrl = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const targetTime = Math.max(0, candidates[i]);
      try {
        if (Math.abs(video.currentTime - targetTime) > 0.05) {
          const seekPromise = waitForEvent(video, 'seeked', 5000);
          video.currentTime = targetTime;
          await seekPromise;
        } else if (video.readyState < 2) {
          await waitForEvent(video, 'loadeddata', 5000);
        }
      } catch {
        // Ignore individual seek failure; still try capturing whatever frame is ready
      }

      if (drawVideoCover(ctx, video, THUMB_WIDTH, THUMB_HEIGHT)) {
        const dark = isFrameTooDark(ctx, THUMB_WIDTH, THUMB_HEIGHT);
        capturedDataUrl = canvas.toDataURL('image/jpeg', 0.8);
        if (!dark || i === candidates.length - 1) {
          break;
        }
      }
    }

    return {
      duration,
      width,
      height,
      unplayable: false,
      dataUrl: capturedDataUrl
    };
  } catch {
    return {
      duration: null,
      width: null,
      height: null,
      unplayable: true,
      dataUrl: null
    };
  } finally {
    // Release underlying file handle immediately
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export class ThumbnailQueue {
  constructor({ onResult, saveToCache }) {
    this.onResult = onResult;
    this.saveToCache = saveToCache;
    this.queue = [];
    this.activeCount = 0;
    this.generation = 0;
    this.paused = false;
  }

  reset() {
    this.generation += 1;
    this.queue = [];
  }

  enqueue(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const queuedIds = new Set(this.queue.map((v) => v.id));
    for (const item of items) {
      if (!queuedIds.has(item.id)) {
        this.queue.push(item);
        queuedIds.add(item.id);
      }
    }
    this.pump();
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (!this.paused) {
      this.pump();
    }
  }

  pump() {
    if (this.paused) return;
    while (this.activeCount < MAX_CONCURRENT && this.queue.length > 0) {
      const item = this.queue.shift();
      const gen = this.generation;
      this.activeCount += 1;
      this.processItem(item, gen);
    }
  }

  async processItem(item, gen) {
    try {
      const result = await captureVideoMetadataAndThumb(item);
      if (gen !== this.generation) return;

      const entry = {
        duration: result.duration,
        width: result.width,
        height: result.height,
        unplayable: result.unplayable,
        thumbDataUrl: result.dataUrl
      };

      this.onResult(item.id, entry);

      if (typeof this.saveToCache === 'function') {
        this.saveToCache({
          key: item.id,
          duration: result.duration,
          width: result.width,
          height: result.height,
          unplayable: result.unplayable,
          dataUrl: result.dataUrl
        });
      }
    } finally {
      this.activeCount -= 1;
      this.pump();
    }
  }
}
