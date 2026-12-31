import {
  STORAGE_KEYS,
  SORT_LABELS,
  formatBytes,
  formatDuration,
  formatShortDate,
  folderBaseName,
  normalizePathKey,
  naturalCompare,
  debounce,
  readStorage,
  writeStorage
} from './utils.js';
import { ThumbnailQueue } from './thumbnails.js';
import { VideoPlayer } from './player.js';

const api = window.framevaultAPI;

const state = {
  platform: 'win32',
  folders: [],
  recursive: true,
  sortBy: 'newest',
  searchQuery: '',
  formatFilter: 'ALL',
  videos: [],
  filteredVideos: [],
  folderCounts: {},
  cacheMap: {},
  drives: [],
  quickFolders: [],
  isScanning: false,
  savedScrollTop: 0
};

const cardRefs = new Map();
let toastTimer = null;

const els = {
  galleryView: document.getElementById('gallery-view'),
  galleryScroll: document.getElementById('gallery-scroll'),
  galleryGrid: document.getElementById('gallery-grid'),

  searchWrap: document.querySelector('.search-wrap'),
  searchInput: document.getElementById('search-input'),
  searchClear: document.getElementById('search-clear'),

  sortBtn: document.getElementById('sort-btn'),
  sortLabel: document.getElementById('sort-label'),
  sortMenu: document.getElementById('sort-menu'),
  sortItems: Array.from(document.querySelectorAll('#sort-menu .menu-item')),

  foldersBtn: document.getElementById('folders-btn'),
  foldersCount: document.getElementById('folders-count'),
  foldersPopover: document.getElementById('folders-popover'),
  foldersList: document.getElementById('folders-list'),
  rescanBtn: document.getElementById('rescan-btn'),
  recursiveToggle: document.getElementById('recursive-toggle'),
  popoverDrivesSection: document.getElementById('popover-drives-section'),
  popoverDrivesList: document.getElementById('popover-drives-list'),
  popoverAddFolderBtn: document.getElementById('popover-add-folder-btn'),

  addFolderBtn: document.getElementById('add-folder-btn'),

  subbar: document.getElementById('subbar'),
  libraryStats: document.getElementById('library-stats'),
  formatChips: document.getElementById('format-chips'),
  scanPill: document.getElementById('scan-pill'),
  scanStatusText: document.getElementById('scan-status-text'),
  scanCancelBtn: document.getElementById('scan-cancel-btn'),

  errorBanner: document.getElementById('error-banner'),
  errorBannerText: document.getElementById('error-banner-text'),
  errorBannerDismiss: document.getElementById('error-banner-dismiss'),

  emptyState: document.getElementById('empty-state'),
  emptyAddFolderBtn: document.getElementById('empty-add-folder-btn'),
  emptyDrivesSection: document.getElementById('empty-drives-section'),
  emptyDrivesGrid: document.getElementById('empty-drives-grid'),

  noResults: document.getElementById('no-results'),
  noResultsTitle: document.getElementById('no-results-title'),
  noResultsDesc: document.getElementById('no-results-desc'),
  noResultsAction: document.getElementById('no-results-action'),

  toast: document.getElementById('toast')
};

const thumbQueue = new ThumbnailQueue({
  onResult: (id, entry) => {
    state.cacheMap[id] = entry;
    updateCardVisuals(id, entry);
  },
  saveToCache: (payload) => api?.saveThumbnail(payload)
});

const player = new VideoPlayer({
  onClose: () => {
    els.galleryView.inert = false;
    thumbQueue.setPaused(false);
    els.galleryScroll.scrollTop = state.savedScrollTop;
  },
  onMetadataUpdate: (id, meta) => {
    const existing = state.cacheMap[id] || {};
    const merged = {
      ...existing,
      duration: meta.duration ?? existing.duration ?? null,
      width: meta.width ?? existing.width ?? null,
      height: meta.height ?? existing.height ?? null,
      unplayable: false
    };
    state.cacheMap[id] = merged;
    updateCardVisuals(id, merged);
  }
});

/* ── Toast Helper ── */
function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

/* ── Folder Helpers ── */
function saveFolders() {
  writeStorage(STORAGE_KEYS.folders, state.folders);
  updateFoldersCountBadge();
}

function updateFoldersCountBadge() {
  const count = state.folders.length;
  els.foldersCount.textContent = String(count);
  els.foldersCount.hidden = count === 0;
}

function hasFolder(folderPath) {
  const targetKey = normalizePathKey(folderPath, state.platform);
  return state.folders.some((f) => normalizePathKey(f, state.platform) === targetKey);
}

async function addFolderPaths(newPaths) {
  if (!Array.isArray(newPaths) || newPaths.length === 0) return;
  let added = 0;
  for (const p of newPaths) {
    if (!p || hasFolder(p)) continue;
    state.folders.push(p);
    added += 1;
  }
  if (added === 0) {
    showToast('Folder is already in your library');
    return;
  }
  saveFolders();
  renderFoldersManager();
  renderEmptyDrives();
  await scanLibrary();
}

async function removeFolder(folderPath) {
  const targetKey = normalizePathKey(folderPath, state.platform);
  state.folders = state.folders.filter((f) => normalizePathKey(f, state.platform) !== targetKey);
  saveFolders();
  renderFoldersManager();
  renderEmptyDrives();

  if (state.folders.length === 0) {
    thumbQueue.reset();
    state.videos = [];
    state.filteredVideos = [];
    state.folderCounts = {};
    state.formatFilter = 'ALL';
    await api?.authorizeFolders([]);
    renderView();
  } else {
    await scanLibrary();
  }
}

async function pickAndAddFolders() {
  closeAllPopovers();
  const picked = await api?.selectFolders();
  if (picked && picked.length > 0) {
    await addFolderPaths(picked);
  }
}

/* ── Scanning ── */
async function scanLibrary() {
  if (state.folders.length === 0) {
    renderView();
    return;
  }

  state.isScanning = true;
  els.errorBanner.hidden = true;
  els.subbar.hidden = false;
  els.scanPill.hidden = false;
  els.scanStatusText.textContent = 'Scanning folders...';
  thumbQueue.reset();

  try {
    const result = await api.scanFolders(state.folders, { recursive: state.recursive });
    state.videos = result.videos || [];
    state.folderCounts = result.folderCounts || {};

    if (result.errors && result.errors.length > 0) {
      const first = result.errors[0];
      const extra = result.errors.length > 1 ? ` (+${result.errors.length - 1} more)` : '';
      els.errorBannerText.textContent = `Could not access ${folderBaseName(first.path)}: ${first.message}${extra}`;
      els.errorBanner.hidden = false;
    }

    // Load cached durations & thumbnails immediately
    const keys = state.videos.map((v) => v.id);
    if (keys.length > 0) {
      const cached = await api.getCacheBulk(keys);
      state.cacheMap = { ...state.cacheMap, ...cached };
      // Gentle prune in background when scan finished cleanly
      if (!result.cancelled) {
        api.pruneCache(keys).catch(() => {});
      }
    }

    renderFoldersManager();
    renderFormatChips();
    applyFilterAndSort();

    // Queue thumbnail extraction only for videos not yet cached (or missing thumb while playable)
    const missing = state.videos.filter((v) => {
      const c = state.cacheMap[v.id];
      if (!c) return true;
      if (c.unplayable) return false;
      return !c.thumbDataUrl;
    });

    if (missing.length > 0) {
      thumbQueue.enqueue(missing);
    }

    if (result.cancelled) {
      showToast('Scan stopped');
    }
  } catch {
    showToast('Failed to scan folders');
  } finally {
    state.isScanning = false;
    els.scanPill.hidden = true;
    renderView();
  }
}

/* ── Filtering & Sorting ── */
function applyFilterAndSort() {
  const query = state.searchQuery.trim().toLowerCase();

  let list = state.videos.filter((video) => {
    if (state.formatFilter !== 'ALL' && video.ext !== state.formatFilter) {
      return false;
    }
    if (!query) return true;
    return (
      video.name.toLowerCase().includes(query) ||
      video.fileName.toLowerCase().includes(query) ||
      video.folderName.toLowerCase().includes(query)
    );
  });

  switch (state.sortBy) {
    case 'oldest':
      list.sort((a, b) => a.mtimeMs - b.mtimeMs || naturalCompare(a.name, b.name));
      break;
    case 'name':
      list.sort((a, b) => naturalCompare(a.name, b.name));
      break;
    case 'size':
      list.sort((a, b) => b.size - a.size || naturalCompare(a.name, b.name));
      break;
    case 'newest':
    default:
      list.sort((a, b) => b.mtimeMs - a.mtimeMs || naturalCompare(a.name, b.name));
      break;
  }

  state.filteredVideos = list;
  renderView();
}

function updateSortUI() {
  els.sortLabel.textContent = SORT_LABELS[state.sortBy] || 'Newest';
  els.sortItems.forEach((btn) => {
    const active = btn.dataset.sort === state.sortBy;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

/* ── Rendering ── */
function renderFormatChips() {
  const counts = new Map();
  for (const v of state.videos) {
    counts.set(v.ext, (counts.get(v.ext) || 0) + 1);
  }

  if (counts.size <= 1) {
    if (state.formatFilter !== 'ALL') state.formatFilter = 'ALL';
    els.formatChips.replaceChildren();
    return;
  }

  if (state.formatFilter !== 'ALL' && !counts.has(state.formatFilter)) {
    state.formatFilter = 'ALL';
  }

  const fragment = document.createDocumentFragment();
  const makeChip = (ext, label) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `format-chip${state.formatFilter === ext ? ' active' : ''}`;
    btn.textContent = label;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(state.formatFilter === ext));
    btn.addEventListener('click', () => {
      state.formatFilter = ext;
      renderFormatChips();
      applyFilterAndSort();
    });
    return btn;
  };

  fragment.appendChild(makeChip('ALL', 'All'));
  Array.from(counts.keys())
    .sort()
    .forEach((ext) => fragment.appendChild(makeChip(ext, ext)));

  els.formatChips.replaceChildren(fragment);
}

function updateStatsText() {
  const totalCount = state.videos.length;
  const shownCount = state.filteredVideos.length;
  const totalBytes = state.videos.reduce((sum, v) => sum + v.size, 0);

  if (totalCount === 0) {
    els.libraryStats.textContent = state.isScanning ? 'Searching for videos...' : '0 videos';
    return;
  }

  if (shownCount !== totalCount) {
    els.libraryStats.textContent = `Showing ${shownCount} of ${totalCount} videos`;
  } else {
    els.libraryStats.textContent = `${totalCount} ${totalCount === 1 ? 'video' : 'videos'} · ${formatBytes(totalBytes)}`;
  }
}

function buildSvgIcon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (kind === 'play-filled') {
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('stroke', 'none');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M7 5.2v13.6a1 1 0 0 0 1.52.85l11.2-6.8a1 1 0 0 0 0-1.7L8.52 4.35A1 1 0 0 0 7 5.2z');
    svg.appendChild(path);
  } else if (kind === 'film') {
    svg.setAttribute('width', '26');
    svg.setAttribute('height', '26');
    svg.setAttribute('stroke-width', '1.5');
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '5');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '14');
    rect.setAttribute('rx', '2.5');
    svg.appendChild(rect);
    const tri = document.createElementNS(ns, 'path');
    tri.setAttribute('d', 'm10 9.5 4.5 2.5-4.5 2.5Z');
    tri.setAttribute('fill', 'currentColor');
    tri.setAttribute('stroke', 'none');
    svg.appendChild(tri);
  } else if (kind === 'drive') {
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M4 14h16v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5Z');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'm4 14 2.4-7.5A2 2 0 0 1 8.3 5h7.4a2 2 0 0 1 1.9 1.5L20 14');
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '8');
    c.setAttribute('cy', '17');
    c.setAttribute('r', '0.8');
    c.setAttribute('fill', 'currentColor');
    c.setAttribute('stroke', 'none');
    svg.append(p1, p2, c);
  } else if (kind === 'folder') {
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z');
    svg.appendChild(path);
  } else if (kind === 'close') {
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('stroke-width', '2');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M18 6 6 18M6 6l12 12');
    svg.appendChild(path);
  }
  return svg;
}

function createVideoCard(video, index) {
  const cached = state.cacheMap[video.id];

  const card = document.createElement('article');
  card.className = 'video-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Play ${video.name}`);
  card.title = `${video.fileName}\n${video.dirPath}`;
  card.style.animationDelay = `${Math.min(index * 16, 200)}ms`;

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'card-thumb-wrap';

  const img = document.createElement('img');
  img.className = 'card-thumb';
  img.alt = '';
  img.decoding = 'async';

  const fallback = document.createElement('div');
  fallback.className = 'card-fallback';
  fallback.appendChild(buildSvgIcon('film'));
  const extBadge = document.createElement('span');
  extBadge.className = 'card-fallback-ext';
  extBadge.textContent = video.ext;
  fallback.appendChild(extBadge);
  fallback.hidden = true;

  const scrim = document.createElement('div');
  scrim.className = 'card-hover-scrim';
  const playCircle = document.createElement('div');
  playCircle.className = 'card-play-circle';
  playCircle.appendChild(buildSvgIcon('play-filled'));
  scrim.appendChild(playCircle);

  const durationEl = document.createElement('span');
  durationEl.className = 'card-duration';
  durationEl.hidden = true;

  thumbWrap.append(fallback, img, scrim, durationEl);

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const titleEl = document.createElement('div');
  titleEl.className = 'card-title';
  titleEl.textContent = video.name;

  const details = document.createElement('div');
  details.className = 'card-details';

  const extTag = document.createElement('span');
  extTag.className = 'card-ext-tag';
  extTag.textContent = video.ext;

  const sizeSpan = document.createElement('span');
  sizeSpan.textContent = formatBytes(video.size);

  const dot = document.createElement('span');
  dot.className = 'meta-dot';
  dot.textContent = '·';

  const dateSpan = document.createElement('span');
  dateSpan.textContent = formatShortDate(video.mtimeMs);

  details.append(extTag, sizeSpan, dot, dateSpan);
  meta.append(titleEl, details);
  card.append(thumbWrap, meta);

  const openVideo = () => {
    const idx = state.filteredVideos.findIndex((v) => v.id === video.id);
    if (idx === -1) return;
    state.savedScrollTop = els.galleryScroll.scrollTop;
    els.galleryView.inert = true;
    thumbQueue.setPaused(true);
    player.open(state.filteredVideos, idx);
  };

  card.addEventListener('click', openVideo);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openVideo();
    }
  });

  const ref = { el: card, thumbWrap, img, fallback, durationEl };
  cardRefs.set(video.id, ref);
  applyCacheToCardRef(ref, cached);

  return card;
}

function applyCacheToCardRef(ref, cached) {
  if (!ref) return;
  if (!cached) {
    ref.thumbWrap.classList.add('loading');
    ref.fallback.hidden = true;
    ref.durationEl.hidden = true;
    return;
  }

  if (cached.duration) {
    ref.durationEl.textContent = formatDuration(cached.duration);
    ref.durationEl.hidden = false;
  } else {
    ref.durationEl.hidden = true;
  }

  if (cached.thumbDataUrl) {
    ref.thumbWrap.classList.remove('loading');
    ref.fallback.hidden = true;
    if (ref.img.src !== cached.thumbDataUrl) {
      ref.img.src = cached.thumbDataUrl;
    }
    ref.img.classList.add('loaded');
  } else if (cached.unplayable || cached.duration !== null) {
    ref.thumbWrap.classList.remove('loading');
    ref.img.classList.remove('loaded');
    ref.fallback.hidden = false;
  } else {
    ref.thumbWrap.classList.add('loading');
    ref.fallback.hidden = true;
  }
}

function updateCardVisuals(id, entry) {
  applyCacheToCardRef(cardRefs.get(id), entry);
}

function renderView() {
  const hasFolders = state.folders.length > 0;
  const totalCount = state.videos.length;
  const shownCount = state.filteredVideos.length;

  updateStatsText();

  if (!hasFolders) {
    els.emptyState.hidden = false;
    els.subbar.hidden = true;
    els.noResults.hidden = true;
    els.galleryGrid.hidden = true;
    renderEmptyDrives();
    return;
  }

  els.emptyState.hidden = true;
  els.subbar.hidden = false;

  if (totalCount === 0 && state.isScanning) {
    els.noResults.hidden = true;
    els.galleryGrid.hidden = true;
    return;
  }

  if (shownCount === 0) {
    els.galleryGrid.hidden = true;
    els.noResults.hidden = false;

    if (totalCount === 0) {
      els.noResultsTitle.textContent = 'No videos found in selected folders';
      els.noResultsDesc.textContent = 'Supported formats: MP4, MKV, MOV, AVI, and WebM.';
      els.noResultsAction.textContent = 'Add Another Folder';
      els.noResultsAction.onclick = () => pickAndAddFolders();
    } else {
      els.noResultsTitle.textContent = 'No matching videos';
      els.noResultsDesc.textContent = state.searchQuery
        ? `Nothing matched "${state.searchQuery}".`
        : `No ${state.formatFilter} videos found.`;
      els.noResultsAction.textContent = 'Reset Filters';
      els.noResultsAction.onclick = () => {
        state.searchQuery = '';
        state.formatFilter = 'ALL';
        els.searchInput.value = '';
        els.searchClear.hidden = true;
        els.searchWrap.classList.remove('has-value');
        renderFormatChips();
        applyFilterAndSort();
      };
    }
    return;
  }

  els.noResults.hidden = true;
  els.galleryGrid.hidden = false;

  cardRefs.clear();
  const fragment = document.createDocumentFragment();
  state.filteredVideos.forEach((video, idx) => {
    fragment.appendChild(createVideoCard(video, idx));
  });
  els.galleryGrid.replaceChildren(fragment);
}

function renderEmptyDrives() {
  const locations = [...state.quickFolders, ...state.drives];
  if (locations.length === 0) {
    els.emptyDrivesSection.hidden = true;
    return;
  }

  els.emptyDrivesSection.hidden = false;
  const fragment = document.createDocumentFragment();

  for (const loc of locations) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'drive-tile';
    btn.addEventListener('click', () => addFolderPaths([loc.path]));

    const icon = buildSvgIcon(loc.kind === 'folder' ? 'folder' : 'drive');
    icon.classList.add('drive-tile-icon');

    const textWrap = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.className = 'drive-tile-name';
    nameEl.textContent = loc.name;
    textWrap.appendChild(nameEl);

    if (loc.totalBytes > 0) {
      const sub = document.createElement('div');
      sub.className = 'drive-tile-sub';
      sub.textContent = `${formatBytes(loc.freeBytes)} free of ${formatBytes(loc.totalBytes)}`;
      textWrap.appendChild(sub);
    }

    btn.append(icon, textWrap);
    fragment.appendChild(btn);
  }

  els.emptyDrivesGrid.replaceChildren(fragment);
}

function renderFoldersManager() {
  if (state.folders.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'folders-empty';
    empty.textContent = 'No folders added yet.';
    els.foldersList.replaceChildren(empty);
  } else {
    const fragment = document.createDocumentFragment();
    for (const folderPath of state.folders) {
      const row = document.createElement('div');
      row.className = 'folder-item';

      const icon = buildSvgIcon('folder');
      icon.classList.add('folder-item-icon');

      const info = document.createElement('div');
      info.className = 'folder-item-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'folder-item-name';
      nameEl.textContent = folderBaseName(folderPath);

      const pathEl = document.createElement('div');
      pathEl.className = 'folder-item-path';
      pathEl.textContent = folderPath;
      pathEl.title = folderPath;

      info.append(nameEl, pathEl);

      const countVal = state.folderCounts[folderPath];
      const countEl = document.createElement('span');
      countEl.className = 'folder-item-count';
      countEl.textContent = typeof countVal === 'number' ? String(countVal) : '';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'folder-remove-btn';
      removeBtn.title = 'Remove folder from library';
      removeBtn.setAttribute('aria-label', `Remove ${folderBaseName(folderPath)}`);
      removeBtn.appendChild(buildSvgIcon('close'));
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFolder(folderPath);
      });

      row.append(icon, info, countEl, removeBtn);
      fragment.appendChild(row);
    }
    els.foldersList.replaceChildren(fragment);
  }

  // Quick-add drives in popover
  const locations = [...state.quickFolders, ...state.drives];
  if (locations.length === 0) {
    els.popoverDrivesSection.hidden = true;
    return;
  }

  els.popoverDrivesSection.hidden = false;
  const qFrag = document.createDocumentFragment();
  for (const loc of locations) {
    const added = hasFolder(loc.path);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `quick-chip${added ? ' added' : ''}`;
    chip.disabled = added;
    chip.appendChild(buildSvgIcon(loc.kind === 'folder' ? 'folder' : 'drive'));
    const label = document.createElement('span');
    label.textContent = loc.name;
    chip.appendChild(label);
    chip.addEventListener('click', () => addFolderPaths([loc.path]));
    qFrag.appendChild(chip);
  }
  els.popoverDrivesList.replaceChildren(qFrag);
}

/* ── Popovers ── */
function closeAllPopovers() {
  els.sortMenu.hidden = true;
  els.sortBtn.setAttribute('aria-expanded', 'false');
  els.foldersPopover.hidden = true;
  els.foldersBtn.setAttribute('aria-expanded', 'false');
}

/* ── Event Wiring ── */
function bindEvents() {
  const debouncedSearch = debounce(() => applyFilterAndSort(), 60);

  els.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    const hasVal = state.searchQuery.length > 0;
    els.searchClear.hidden = !hasVal;
    els.searchWrap.classList.toggle('has-value', hasVal);
    debouncedSearch();
  });

  els.searchClear.addEventListener('click', () => {
    state.searchQuery = '';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    els.searchWrap.classList.remove('has-value');
    els.searchInput.focus();
    applyFilterAndSort();
  });

  // Sort dropdown
  els.sortBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = els.sortMenu.hidden;
    closeAllPopovers();
    els.sortMenu.hidden = !willOpen;
    els.sortBtn.setAttribute('aria-expanded', String(willOpen));
  });

  els.sortItems.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.sortBy = btn.dataset.sort;
      writeStorage(STORAGE_KEYS.sortBy, state.sortBy);
      updateSortUI();
      closeAllPopovers();
      applyFilterAndSort();
    });
  });

  // Folders popover
  els.foldersBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = els.foldersPopover.hidden;
    closeAllPopovers();
    if (willOpen) renderFoldersManager();
    els.foldersPopover.hidden = !willOpen;
    els.foldersBtn.setAttribute('aria-expanded', String(willOpen));
  });

  els.rescanBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.folders.length === 0) {
      showToast('Add a folder first');
      return;
    }
    scanLibrary();
    showToast('Rescanning library...');
  });

  els.recursiveToggle.addEventListener('change', (e) => {
    state.recursive = e.target.checked;
    writeStorage(STORAGE_KEYS.recursive, state.recursive);
    if (state.folders.length > 0) {
      scanLibrary();
    }
  });

  els.addFolderBtn.addEventListener('click', pickAndAddFolders);
  els.popoverAddFolderBtn.addEventListener('click', pickAndAddFolders);
  els.emptyAddFolderBtn.addEventListener('click', pickAndAddFolders);

  els.scanCancelBtn.addEventListener('click', () => {
    api?.cancelScan();
  });

  els.errorBannerDismiss.addEventListener('click', () => {
    els.errorBanner.hidden = true;
  });

  // Outside click closes popovers
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.dropdown-wrap')) {
      closeAllPopovers();
    }
  });

  // Global gallery shortcuts
  document.addEventListener('keydown', (e) => {
    if (player.isOpen) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    } else if (e.key === '/' && document.activeElement !== els.searchInput) {
      e.preventDefault();
      els.searchInput.focus();
    } else if (e.key === 'Escape') {
      if (!els.sortMenu.hidden || !els.foldersPopover.hidden) {
        closeAllPopovers();
      } else if (state.searchQuery) {
        state.searchQuery = '';
        els.searchInput.value = '';
        els.searchClear.hidden = true;
        els.searchWrap.classList.remove('has-value');
        applyFilterAndSort();
      }
    }
  });

  // Live scan progress updates
  api?.onScanProgress((progress) => {
    if (!state.isScanning) return;
    els.scanStatusText.textContent = `Scanning · ${progress.foundCount} found`;
  });
}

/* ── Boot ── */
async function init() {
  bindEvents();

  // Restore saved preferences from localStorage
  const savedFolders = readStorage(STORAGE_KEYS.folders, []);
  state.folders = Array.isArray(savedFolders)
    ? savedFolders.filter((p) => typeof p === 'string' && p.trim())
    : [];

  const savedSort = readStorage(STORAGE_KEYS.sortBy, 'newest');
  state.sortBy = SORT_LABELS[savedSort] ? savedSort : 'newest';
  updateSortUI();

  const savedRecursive = readStorage(STORAGE_KEYS.recursive, true);
  state.recursive = savedRecursive !== false;
  els.recursiveToggle.checked = state.recursive;

  updateFoldersCountBadge();

  if (api) {
    try {
      const meta = await api.getSystemMeta();
      state.platform = meta?.platform || 'win32';
      document.body.dataset.platform = state.platform;
    } catch {
      document.body.dataset.platform = 'win32';
    }

    try {
      const locationData = await api.getDrives();
      state.drives = locationData?.drives || [];
      state.quickFolders = locationData?.quickFolders || [];
    } catch {
      state.drives = [];
      state.quickFolders = [];
    }
  }

  renderFoldersManager();
  renderView();

  // Automatically load saved folders on launch
  if (api && state.folders.length > 0) {
    await scanLibrary();
  }
}

init();
