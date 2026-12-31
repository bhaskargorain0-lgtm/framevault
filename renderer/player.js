import {
  STORAGE_KEYS,
  buildMediaUrl,
  formatBytes,
  formatDuration,
  readStorage,
  writeStorage,
  clamp
} from './utils.js';

const SPEEDS = [0.5, 1, 1.25, 1.5, 2];
const HIDE_DELAY_MS = 2400;

export class VideoPlayer {
  constructor({ onClose, onMetadataUpdate }) {
    this.onClose = onClose;
    this.onMetadataUpdate = onMetadataUpdate;

    this.queue = [];
    this.currentIndex = -1;
    this.isOpen = false;
    this.isSeeking = false;
    this.hideTimer = null;
    this.clickTimer = null;
    this.lastVolumeBeforeMute = 1;

    this.els = {
      view: document.getElementById('player-view'),
      stage: document.getElementById('player-stage'),
      video: document.getElementById('player-video'),
      spinner: document.getElementById('player-spinner'),
      feedback: document.getElementById('player-feedback'),

      topbar: document.getElementById('player-topbar'),
      backBtn: document.getElementById('back-to-gallery-btn'),
      title: document.getElementById('player-title'),
      subtitle: document.getElementById('player-subtitle'),
      queueCounter: document.getElementById('player-queue-counter'),
      shortcutsBtn: document.getElementById('shortcuts-btn'),
      shortcutsPopover: document.getElementById('shortcuts-popover'),

      errorCard: document.getElementById('player-error'),
      errorDesc: document.getElementById('player-error-desc'),
      errorPrevBtn: document.getElementById('error-prev-btn'),
      errorNextBtn: document.getElementById('error-next-btn'),
      errorBackBtn: document.getElementById('error-back-btn'),

      endedCard: document.getElementById('player-ended'),
      endedNextTitle: document.getElementById('ended-next-title'),
      endedReplayBtn: document.getElementById('ended-replay-btn'),
      endedNextBtn: document.getElementById('ended-next-btn'),

      controls: document.getElementById('player-controls'),
      seekContainer: document.getElementById('seek-container'),
      seekBuffered: document.getElementById('seek-buffered'),
      seekFill: document.getElementById('seek-fill'),
      seekThumb: document.getElementById('seek-thumb'),
      seekTooltip: document.getElementById('seek-tooltip'),

      prevBtn: document.getElementById('prev-video-btn'),
      playPauseBtn: document.getElementById('play-pause-btn'),
      iconPlay: document.querySelector('#play-pause-btn .icon-play'),
      iconPause: document.querySelector('#play-pause-btn .icon-pause'),
      nextBtn: document.getElementById('next-video-btn'),

      muteBtn: document.getElementById('mute-btn'),
      iconVolHigh: document.querySelector('#mute-btn .icon-vol-high'),
      iconVolLow: document.querySelector('#mute-btn .icon-vol-low'),
      iconVolMute: document.querySelector('#mute-btn .icon-vol-mute'),
      volumeSlider: document.getElementById('volume-slider'),

      timeCurrent: document.getElementById('time-current'),
      timeTotal: document.getElementById('time-total'),

      speedBtn: document.getElementById('speed-btn'),
      speedLabel: document.getElementById('speed-label'),
      speedMenu: document.getElementById('speed-menu'),
      speedOptions: Array.from(document.querySelectorAll('.speed-option')),

      fullscreenBtn: document.getElementById('fullscreen-btn'),
      iconFsEnter: document.querySelector('#fullscreen-btn .icon-fs-enter'),
      iconFsExit: document.querySelector('#fullscreen-btn .icon-fs-exit')
    };

    this.restorePreferences();
    this.bindEvents();
  }

  restorePreferences() {
    const savedVolume = clamp(Number(readStorage(STORAGE_KEYS.volume, 1)), 0, 1);
    const savedMuted = Boolean(readStorage(STORAGE_KEYS.muted, false));
    const savedRate = Number(readStorage(STORAGE_KEYS.playbackRate, 1));
    this.playbackRate = SPEEDS.includes(savedRate) ? savedRate : 1;

    this.els.video.volume = Number.isFinite(savedVolume) ? savedVolume : 1;
    this.els.video.muted = savedMuted;
    this.lastVolumeBeforeMute = savedVolume > 0 ? savedVolume : 1;
    this.els.volumeSlider.value = savedMuted ? 0 : this.els.video.volume;

    this.updateVolumeUI();
    this.updateSpeedUI();
  }

  bindEvents() {
    const { video } = this.els;

    // Back / Navigation
    this.els.backBtn.addEventListener('click', () => this.close());
    this.els.errorBackBtn.addEventListener('click', () => this.close());
    this.els.prevBtn.addEventListener('click', () => this.playPrevious());
    this.els.nextBtn.addEventListener('click', () => this.playNext());
    this.els.errorPrevBtn.addEventListener('click', () => this.playPrevious());
    this.els.errorNextBtn.addEventListener('click', () => this.playNext());

    // Ended overlay
    this.els.endedReplayBtn.addEventListener('click', () => {
      this.els.endedCard.hidden = true;
      video.currentTime = 0;
      video.play().catch(() => {});
    });
    this.els.endedNextBtn.addEventListener('click', () => this.playNext());

    // Play / Pause
    this.els.playPauseBtn.addEventListener('click', () => this.togglePlay());

    // Single click toggles play/pause, double click toggles fullscreen
    video.addEventListener('click', (e) => {
      if (e.button !== 0) return;
      this.closePopovers();
      if (this.clickTimer) {
        clearTimeout(this.clickTimer);
        this.clickTimer = null;
        this.toggleFullscreen();
      } else {
        this.clickTimer = setTimeout(() => {
          this.clickTimer = null;
          this.togglePlay();
        }, 200);
      }
    });

    // Video media lifecycle events
    video.addEventListener('loadedmetadata', () => {
      this.els.spinner.hidden = true;
      video.playbackRate = this.playbackRate;
      this.els.timeTotal.textContent = formatDuration(video.duration) || '0:00';
      this.updateSeekUI();
      this.updateSubtitle();

      const current = this.queue[this.currentIndex];
      if (current && typeof this.onMetadataUpdate === 'function') {
        this.onMetadataUpdate(current.id, {
          duration: Number.isFinite(video.duration) ? video.duration : null,
          width: video.videoWidth || null,
          height: video.videoHeight || null
        });
      }
    });

    video.addEventListener('play', () => {
      this.els.endedCard.hidden = true;
      this.els.errorCard.hidden = true;
      this.updatePlayPauseUI();
      this.scheduleControlsHide();
    });

    video.addEventListener('pause', () => {
      this.updatePlayPauseUI();
      this.showControls();
    });

    video.addEventListener('waiting', () => {
      if (!this.els.errorCard.hidden) return;
      this.els.spinner.hidden = false;
    });

    video.addEventListener('playing', () => {
      this.els.spinner.hidden = true;
      this.els.errorCard.hidden = true;
      this.updatePlayPauseUI();
    });

    video.addEventListener('canplay', () => {
      this.els.spinner.hidden = true;
    });

    video.addEventListener('timeupdate', () => {
      if (!this.isSeeking) {
        this.updateSeekUI();
      }
    });

    video.addEventListener('progress', () => this.updateBufferedUI());

    video.addEventListener('ended', () => {
      this.updatePlayPauseUI();
      this.showControls();
      this.showEndedOverlay();
    });

    video.addEventListener('error', () => {
      if (!this.isOpen || !video.getAttribute('src')) return;
      this.els.spinner.hidden = true;
      this.showErrorOverlay();
    });

    // Volume
    this.els.muteBtn.addEventListener('click', () => this.toggleMute());
    this.els.volumeSlider.addEventListener('input', (e) => {
      const value = clamp(parseFloat(e.target.value), 0, 1);
      video.volume = value;
      video.muted = value === 0;
      if (value > 0) this.lastVolumeBeforeMute = value;
      writeStorage(STORAGE_KEYS.volume, value);
      writeStorage(STORAGE_KEYS.muted, video.muted);
      this.updateVolumeUI();
    });

    // Speed selector
    this.els.speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = this.els.speedMenu.hidden;
      this.els.shortcutsPopover.hidden = true;
      this.els.speedMenu.hidden = !willOpen;
      this.els.speedBtn.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) this.showControls();
    });

    this.els.speedOptions.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const speed = Number(btn.dataset.speed);
        this.setSpeed(speed);
        this.els.speedMenu.hidden = true;
        this.els.speedBtn.setAttribute('aria-expanded', 'false');
        this.showFeedback(`${speed}x`);
      });
    });

    // Shortcuts popover
    this.els.shortcutsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.els.speedMenu.hidden = true;
      this.els.speedBtn.setAttribute('aria-expanded', 'false');
      this.els.shortcutsPopover.hidden = !this.els.shortcutsPopover.hidden;
      this.showControls();
    });

    // Fullscreen
    this.els.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
    document.addEventListener('fullscreenchange', () => this.updateFullscreenUI());

    // Custom Seek Bar pointer interactions
    const seekEl = this.els.seekContainer;
    const getRatioFromEvent = (e) => {
      const rect = seekEl.getBoundingClientRect();
      return clamp((e.clientX - rect.left) / rect.width, 0, 1);
    };

    seekEl.addEventListener('pointerdown', (e) => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      e.preventDefault();
      this.isSeeking = true;
      seekEl.classList.add('dragging');
      seekEl.setPointerCapture(e.pointerId);
      const ratio = getRatioFromEvent(e);
      this.previewSeek(ratio);
      video.currentTime = ratio * video.duration;
    });

    seekEl.addEventListener('pointermove', (e) => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      const ratio = getRatioFromEvent(e);
      this.updateTooltip(ratio);
      if (this.isSeeking) {
        this.previewSeek(ratio);
        video.currentTime = ratio * video.duration;
      }
    });

    const endSeek = (e) => {
      if (!this.isSeeking) return;
      this.isSeeking = false;
      seekEl.classList.remove('dragging');
      if (seekEl.hasPointerCapture(e.pointerId)) {
        seekEl.releasePointerCapture(e.pointerId);
      }
      this.scheduleControlsHide();
    };

    seekEl.addEventListener('pointerup', endSeek);
    seekEl.addEventListener('pointercancel', endSeek);
    seekEl.addEventListener('pointerleave', () => {
      if (!this.isSeeking) this.els.seekTooltip.hidden = true;
    });

    // Keep controls visible on mouse movement over stage
    this.els.stage.addEventListener('pointermove', () => {
      if (!this.isOpen) return;
      this.showControls();
      this.scheduleControlsHide();
    });

    this.els.stage.addEventListener('click', (e) => {
      if (!this.els.speedMenu.hidden && !e.target.closest('.speed-wrap')) {
        this.els.speedMenu.hidden = true;
        this.els.speedBtn.setAttribute('aria-expanded', 'false');
      }
      if (!this.els.shortcutsPopover.hidden && !e.target.closest('#shortcuts-btn') && !e.target.closest('#shortcuts-popover')) {
        this.els.shortcutsPopover.hidden = true;
      }
    });

    // Keyboard shortcuts while player is open
    document.addEventListener('keydown', (e) => this.handleKeydown(e));
  }

  open(queue, startIndex) {
    if (!Array.isArray(queue) || queue.length === 0) return;
    this.queue = queue.slice();
    this.currentIndex = clamp(startIndex, 0, this.queue.length - 1);
    this.isOpen = true;
    this.els.view.hidden = false;
    this.loadCurrentVideo();
    this.showControls();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.clearHideTimer();
    this.closePopovers();

    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }

    const { video } = this.els;
    video.pause();
    video.removeAttribute('src');
    video.load();

    this.els.view.hidden = true;
    this.els.errorCard.hidden = true;
    this.els.endedCard.hidden = true;
    this.els.spinner.hidden = true;
    document.body.classList.remove('player-fullscreen');

    if (typeof this.onClose === 'function') {
      this.onClose();
    }
  }

  loadCurrentVideo() {
    const item = this.queue[this.currentIndex];
    if (!item) return;

    this.closePopovers();
    this.els.errorCard.hidden = true;
    this.els.endedCard.hidden = true;
    this.els.spinner.hidden = false;

    this.els.title.textContent = item.name;
    this.els.queueCounter.textContent = `${this.currentIndex + 1} / ${this.queue.length}`;
    this.updateSubtitle();

    // Navigation button states
    const hasPrev = this.currentIndex > 0;
    const hasNext = this.currentIndex < this.queue.length - 1;
    this.els.prevBtn.disabled = !hasPrev;
    this.els.nextBtn.disabled = !hasNext;
    this.els.errorPrevBtn.disabled = !hasPrev;
    this.els.errorNextBtn.disabled = !hasNext;

    this.els.prevBtn.title = hasPrev
      ? `Previous: ${this.queue[this.currentIndex - 1].name} (Shift+P)`
      : 'No previous video';
    this.els.nextBtn.title = hasNext
      ? `Next: ${this.queue[this.currentIndex + 1].name} (Shift+N)`
      : 'No next video';

    // Reset seek bar
    this.els.seekFill.style.width = '0%';
    this.els.seekBuffered.style.width = '0%';
    this.els.seekThumb.style.left = '0%';
    this.els.timeCurrent.textContent = '0:00';
    this.els.timeTotal.textContent = '0:00';

    const { video } = this.els;
    video.src = buildMediaUrl(item.path);
    video.playbackRate = this.playbackRate;
    video.play().catch(() => {
      // Autoplay might pause gently if decoding fails (handled by error event)
      this.updatePlayPauseUI();
    });
  }

  updateSubtitle() {
    const item = this.queue[this.currentIndex];
    if (!item) {
      this.els.subtitle.textContent = '';
      return;
    }
    const parts = [item.folderName, item.ext, formatBytes(item.size)];
    if (this.els.video.videoWidth && this.els.video.videoHeight) {
      parts.push(`${this.els.video.videoWidth}×${this.els.video.videoHeight}`);
    }
    this.els.subtitle.textContent = parts.filter(Boolean).join(' · ');
  }

  playPrevious() {
    if (this.currentIndex > 0) {
      this.currentIndex -= 1;
      this.loadCurrentVideo();
    }
  }

  playNext() {
    if (this.currentIndex < this.queue.length - 1) {
      this.currentIndex += 1;
      this.loadCurrentVideo();
    }
  }

  togglePlay() {
    const { video } = this.els;
    if (!video.getAttribute('src') || !this.els.errorCard.hidden) return;
    if (video.paused || video.ended) {
      video.play().catch(() => {});
      this.showFeedback('Play');
    } else {
      video.pause();
      this.showFeedback('Pause');
    }
  }

  seekBy(deltaSeconds) {
    const { video } = this.els;
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    video.currentTime = clamp(video.currentTime + deltaSeconds, 0, video.duration);
    this.updateSeekUI();
    this.showControls();
    this.scheduleControlsHide();
    this.showFeedback(deltaSeconds > 0 ? `+${deltaSeconds}s` : `${deltaSeconds}s`);
  }

  toggleMute() {
    const { video } = this.els;
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) {
        video.volume = this.lastVolumeBeforeMute > 0 ? this.lastVolumeBeforeMute : 1;
      }
      this.showFeedback(`${Math.round(video.volume * 100)}%`);
    } else {
      this.lastVolumeBeforeMute = video.volume;
      video.muted = true;
      this.showFeedback('Muted');
    }
    writeStorage(STORAGE_KEYS.muted, video.muted);
    writeStorage(STORAGE_KEYS.volume, video.volume);
    this.updateVolumeUI();
  }

  adjustVolume(delta) {
    const { video } = this.els;
    const next = clamp(Math.round((video.volume + delta) * 100) / 100, 0, 1);
    video.volume = next;
    video.muted = next === 0;
    if (next > 0) this.lastVolumeBeforeMute = next;
    writeStorage(STORAGE_KEYS.volume, next);
    writeStorage(STORAGE_KEYS.muted, video.muted);
    this.updateVolumeUI();
    this.showFeedback(`${Math.round(next * 100)}%`);
  }

  setSpeed(rate) {
    if (!SPEEDS.includes(rate)) return;
    this.playbackRate = rate;
    this.els.video.playbackRate = rate;
    writeStorage(STORAGE_KEYS.playbackRate, rate);
    this.updateSpeedUI();
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  showErrorOverlay() {
    const item = this.queue[this.currentIndex];
    this.els.errorDesc.textContent = item
      ? `"${item.fileName}" uses a codec that cannot be decoded natively inside FrameVault. Standard H.264 MP4, WebM, and compatible MKV/MOV files play directly.`
      : 'This video format could not be decoded inside FrameVault.';
    this.els.errorCard.hidden = false;
    this.els.endedCard.hidden = true;
    this.showControls();
  }

  showEndedOverlay() {
    const hasNext = this.currentIndex < this.queue.length - 1;
    if (hasNext) {
      this.els.endedNextTitle.textContent = `Up next: ${this.queue[this.currentIndex + 1].name}`;
      this.els.endedNextBtn.hidden = false;
    } else {
      this.els.endedNextTitle.textContent = 'Reached the end of your gallery';
      this.els.endedNextBtn.hidden = true;
    }
    this.els.endedCard.hidden = false;
  }

  updatePlayPauseUI() {
    const paused = this.els.video.paused || this.els.video.ended;
    this.els.iconPlay.hidden = !paused;
    this.els.iconPause.hidden = paused;
    this.els.playPauseBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  }

  updateVolumeUI() {
    const { video } = this.els;
    const effectiveVol = video.muted ? 0 : video.volume;
    this.els.volumeSlider.value = String(effectiveVol);
    this.els.volumeSlider.style.background = `linear-gradient(to right, #f3f4f6 ${effectiveVol * 100}%, rgba(255,255,255,0.24) ${effectiveVol * 100}%)`;

    this.els.iconVolHigh.hidden = effectiveVol < 0.5;
    this.els.iconVolLow.hidden = effectiveVol === 0 || effectiveVol >= 0.5;
    this.els.iconVolMute.hidden = effectiveVol !== 0;
    this.els.muteBtn.setAttribute('aria-label', effectiveVol === 0 ? 'Unmute' : 'Mute');
  }

  updateSpeedUI() {
    this.els.speedLabel.textContent = `${this.playbackRate}x`;
    this.els.speedOptions.forEach((btn) => {
      const active = Number(btn.dataset.speed) === this.playbackRate;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  updateFullscreenUI() {
    const isFs = Boolean(document.fullscreenElement);
    document.body.classList.toggle('player-fullscreen', isFs);
    this.els.iconFsEnter.hidden = isFs;
    this.els.iconFsExit.hidden = !isFs;
    this.els.fullscreenBtn.setAttribute('aria-label', isFs ? 'Exit fullscreen' : 'Toggle fullscreen');
  }

  updateSeekUI() {
    const { video } = this.els;
    const duration = video.duration;
    const current = video.currentTime;
    const pct = Number.isFinite(duration) && duration > 0 ? clamp((current / duration) * 100, 0, 100) : 0;

    this.els.seekFill.style.width = `${pct}%`;
    this.els.seekThumb.style.left = `${pct}%`;
    this.els.seekContainer.setAttribute('aria-valuenow', String(Math.round(pct)));
    this.els.timeCurrent.textContent = formatDuration(current) || '0:00';
    this.updateBufferedUI();
  }

  updateBufferedUI() {
    const { video } = this.els;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || video.buffered.length === 0) {
      this.els.seekBuffered.style.width = '0%';
      return;
    }
    const end = video.buffered.end(video.buffered.length - 1);
    const pct = clamp((end / duration) * 100, 0, 100);
    this.els.seekBuffered.style.width = `${pct}%`;
  }

  previewSeek(ratio) {
    const pct = ratio * 100;
    this.els.seekFill.style.width = `${pct}%`;
    this.els.seekThumb.style.left = `${pct}%`;
    if (Number.isFinite(this.els.video.duration)) {
      this.els.timeCurrent.textContent = formatDuration(ratio * this.els.video.duration) || '0:00';
    }
  }

  updateTooltip(ratio) {
    if (!Number.isFinite(this.els.video.duration)) return;
    this.els.seekTooltip.hidden = false;
    this.els.seekTooltip.style.left = `${clamp(ratio * 100, 3, 97)}%`;
    this.els.seekTooltip.textContent = formatDuration(ratio * this.els.video.duration) || '0:00';
  }

  showControls() {
    this.els.stage.classList.remove('controls-hidden');
  }

  scheduleControlsHide() {
    this.clearHideTimer();
    if (
      !this.isOpen ||
      this.els.video.paused ||
      this.els.video.ended ||
      this.isSeeking ||
      !this.els.speedMenu.hidden ||
      !this.els.shortcutsPopover.hidden ||
      !this.els.errorCard.hidden
    ) {
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.els.stage.classList.add('controls-hidden');
    }, HIDE_DELAY_MS);
  }

  clearHideTimer() {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  closePopovers() {
    this.els.speedMenu.hidden = true;
    this.els.speedBtn.setAttribute('aria-expanded', 'false');
    this.els.shortcutsPopover.hidden = true;
  }

  showFeedback(label) {
    const el = this.els.feedback;
    el.textContent = label;
    el.classList.remove('show');
    // Force reflow so rapid presses re-trigger animation
    void el.offsetWidth;
    el.classList.add('show');
  }

  handleKeydown(e) {
    if (!this.isOpen) return;
    if (e.target.tagName === 'INPUT') return;

    const key = e.key.toLowerCase();

    if (e.key === 'Escape') {
      e.preventDefault();
      if (!this.els.shortcutsPopover.hidden || !this.els.speedMenu.hidden) {
        this.closePopovers();
      } else if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else {
        this.close();
      }
      return;
    }

    if (e.key === ' ' || key === 'k') {
      e.preventDefault();
      this.togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.seekBy(-5);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.seekBy(5);
    } else if (key === 'j') {
      e.preventDefault();
      this.seekBy(-10);
    } else if (key === 'l') {
      e.preventDefault();
      this.seekBy(10);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.adjustVolume(0.05);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.adjustVolume(-0.05);
    } else if (key === 'm') {
      e.preventDefault();
      this.toggleMute();
    } else if (key === 'f') {
      e.preventDefault();
      this.toggleFullscreen();
    } else if ((e.shiftKey && key === 'n') || e.key === 'PageDown') {
      e.preventDefault();
      this.playNext();
    } else if ((e.shiftKey && key === 'p') || e.key === 'PageUp') {
      e.preventDefault();
      this.playPrevious();
    } else if (e.key === '?') {
      e.preventDefault();
      this.els.shortcutsPopover.hidden = !this.els.shortcutsPopover.hidden;
      this.showControls();
    }
  }
}
