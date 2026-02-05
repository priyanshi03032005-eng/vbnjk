import { CATEGORY_ORDER, PLAYLIST_SOURCES } from "./js/data.js";

// ---------------------------
// Tiny helpers
// ---------------------------

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const uniq = (arr) => Array.from(new Set(arr));

const getListIdFromUrl = (url) => {
  try {
    const u = new URL(url);
    return u.searchParams.get("list");
  } catch {
    return null;
  }
};

// ---------------------------
// DOM
// ---------------------------

const el = {
  categoryList: document.getElementById("categoryList"),
  guideCategoryList: document.getElementById("guideCategoryList"),

  selectAll: document.getElementById("selectAll"),
  selectNone: document.getElementById("selectNone"),
  selectAll2: document.getElementById("selectAll2"),
  selectNone2: document.getElementById("selectNone2"),

  openGuideTop: document.getElementById("openGuideTop"),
  guide: document.getElementById("guide"),
  closeGuide: document.getElementById("closeGuide"),

  power: document.getElementById("power"),
  menu: document.getElementById("menu"),
  chUp: document.getElementById("chUp"),
  chDown: document.getElementById("chDown"),
  volUp: document.getElementById("volUp"),
  volDown: document.getElementById("volDown"),
  random: document.getElementById("random"),
  mute: document.getElementById("mute"),

  volumeValue: document.getElementById("volumeValue"),
  volumeFill: document.getElementById("volumeFill"),
  status: document.getElementById("status"),
  nowPlaying: document.getElementById("nowPlaying"),

  tvVideo: document.getElementById("tvVideo"),
  screenOverlay: document.getElementById("screenOverlay"),
  overlayState: document.getElementById("overlayState"),
  overlayHint: document.getElementById("overlayHint"),
  static: document.getElementById("static"),

  player: document.getElementById("player"),
  probe: document.getElementById("probe"),
};

// ---------------------------
// State
// ---------------------------

const state = {
  categories: CATEGORY_ORDER.filter((c) => PLAYLIST_SOURCES.some((p) => p.category === c)),
  selected: new Set(),

  powerOn: false,
  muted: false,
  volume: 60,

  channelIndex: 0,
  channels: [], // { category, videoId, listId }

  // YouTube
  ytReady: false,
  playerReady: false,
  probeReady: false,
  player: null,
  probePlayer: null,

  // Playlist cache
  playlistCache: new Map(), // listId -> { status: 'loaded'|'loading'|'failed', ids: string[], lastAttemptAt?: number, promise?: Promise }

  tunedVideoId: null,
  errorStreak: 0,
};

state.categories.forEach((c) => state.selected.add(c));

// ---------------------------
// UI rendering
// ---------------------------

const updateVolumeUI = () => {
  const shown = state.muted ? 0 : state.volume;
  el.volumeValue.textContent = String(shown);
  el.volumeFill.style.width = `${shown}%`;
  el.mute.textContent = state.muted ? "Unmute" : "Mute";
};

const setOverlay = (title, hint) => {
  el.overlayState.textContent = title;
  el.overlayHint.textContent = hint;
  el.screenOverlay.style.display = "grid";
};

const hideOverlay = () => {
  el.screenOverlay.style.display = "none";
};

const setStatic = (opacity) => {
  el.static.style.opacity = String(opacity);
};

const setStatus = (text) => {
  el.status.textContent = text;
};

const buildCategoryRow = (category, container, onChange) => {
  const label = document.createElement("label");
  label.className = "cat";

  const left = document.createElement("span");
  left.className = "cat__left";

  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = state.selected.has(category);
  input.addEventListener("change", () => onChange(category, input.checked));

  const name = document.createElement("span");
  name.textContent = category;

  left.appendChild(input);
  left.appendChild(name);

  const meta = document.createElement("span");
  meta.className = "cat__meta";
  meta.id = `meta-${container.id}-${category}`;
  meta.textContent = "—";

  label.appendChild(left);
  label.appendChild(meta);

  container.appendChild(label);
};

const updateCategoryMeta = () => {
  // Show playlist indexing progress per category.
  state.categories.forEach((category) => {
    const sources = PLAYLIST_SOURCES.filter((p) => p.category === category);
    const total = sources.length;

    let loaded = 0;
    let failed = 0;
    sources.forEach((s) => {
      const st = state.playlistCache.get(s.listId)?.status;
      if (st === "loaded") loaded += 1;
      if (st === "failed") failed += 1;
    });

    const text =
      total === 0
        ? "no playlists"
        : loaded + failed < total
          ? `indexing ${loaded + failed}/${total}`
          : failed > 0
            ? "some blocked"
            : "ready";

    const ids = [`meta-categoryList-${category}`, `meta-guideCategoryList-${category}`];
    ids.forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    });
  });
};

const renderCategories = () => {
  el.categoryList.innerHTML = "";
  el.guideCategoryList.innerHTML = "";

  const onChange = (category, checked) => {
    if (checked) state.selected.add(category);
    else state.selected.delete(category);

    // Rebuild channels and tune immediately to avoid cross-category mismatch.
    state.channelIndex = 0;
    state.tunedVideoId = null;
    rebuildChannels();
    tuneCurrent();
    renderCategories();
  };

  state.categories.forEach((c) => {
    buildCategoryRow(c, el.categoryList, onChange);
    buildCategoryRow(c, el.guideCategoryList, onChange);
  });

  updateCategoryMeta();
};

const openGuide = () => {
  el.guide.classList.add("is-open");
  el.guide.setAttribute("aria-hidden", "false");
};

const closeGuide = () => {
  el.guide.classList.remove("is-open");
  el.guide.setAttribute("aria-hidden", "true");
};

// ---------------------------
// Channels + playlists
// ---------------------------

const rebuildChannels = () => {
  const channels = [];
  const seen = new Set();

  state.categories.forEach((category) => {
    if (!state.selected.has(category)) return;

    PLAYLIST_SOURCES.filter((p) => p.category === category).forEach((src) => {
      const cached = state.playlistCache.get(src.listId);
      const ids =
        cached?.status === "loaded" && Array.isArray(cached.ids) && cached.ids.length > 0
          ? cached.ids
          : [src.seedVideoId];

      ids.forEach((videoId) => {
        if (!videoId || seen.has(videoId)) return;
        seen.add(videoId);
        channels.push({ category, videoId, listId: src.listId });
      });
    });
  });

  state.channels = channels;
  if (state.channelIndex >= state.channels.length) {
    state.channelIndex = 0;
  }

  updateStatusLine();
};

const updateStatusLine = () => {
  if (!state.powerOn) {
    setStatus("Power Off");
    return;
  }

  if (state.selected.size === 0) {
    setStatus("Select a category");
    return;
  }

  if (!state.playerReady) {
    setStatus("Loading player...");
    return;
  }

  if (state.channels.length === 0) {
    setStatus("No videos found");
    return;
  }

  const idx = ((state.channelIndex % state.channels.length) + state.channels.length) % state.channels.length;
  const ch = state.channels[idx];
  const n = String(idx + 1).padStart(2, "0");
  const total = String(state.channels.length).padStart(2, "0");

  // If any selected playlist is marked failed, hint it.
  const selectedListIds = PLAYLIST_SOURCES.filter((p) => state.selected.has(p.category)).map((p) => p.listId);
  const hasFailures = selectedListIds.some((id) => state.playlistCache.get(id)?.status === "failed");

  setStatus(`CH ${n}/${total} · ${ch.category}${hasFailures ? " · some blocked" : ""}`);
};

const fetchPlaylistIds = async (listId) => {
  const RETRY_MS = 25_000;

  const cached = state.playlistCache.get(listId);
  if (cached?.status === "loaded") return cached.ids;
  if (cached?.status === "loading" && cached.promise) return cached.promise;
  if (cached?.status === "failed" && cached.lastAttemptAt && Date.now() - cached.lastAttemptAt < RETRY_MS) {
    return [];
  }

  const promise = (async () => {
    if (!state.probeReady || !state.probePlayer) return [];

    try {
      state.probePlayer.cuePlaylist({ listType: "playlist", list: listId, index: 0 });
    } catch {
      state.playlistCache.set(listId, { status: "failed", ids: [], lastAttemptAt: Date.now() });
      return [];
    }

    const started = Date.now();
    while (Date.now() - started < 12_000) {
      await sleep(200);

      try {
        const loadedList = getListIdFromUrl(state.probePlayer.getVideoUrl?.());
        const ids = state.probePlayer.getPlaylist?.();
        if (loadedList === listId && Array.isArray(ids) && ids.length > 0) {
          const unique = uniq(ids).filter(Boolean);
          state.playlistCache.set(listId, { status: "loaded", ids: unique });
          return unique;
        }
      } catch {
        // keep polling
      }
    }

    state.playlistCache.set(listId, { status: "failed", ids: [], lastAttemptAt: Date.now() });
    return [];
  })();

  state.playlistCache.set(listId, { status: "loading", ids: [], promise });
  return promise;
};

const indexSelectedPlaylistsInBackground = async () => {
  if (!state.probeReady) return;

  const listIds = PLAYLIST_SOURCES.filter((p) => state.selected.has(p.category)).map((p) => p.listId);

  for (const listId of listIds) {
    // eslint-disable-next-line no-await-in-loop
    await fetchPlaylistIds(listId);
    rebuildChannels();
    updateCategoryMeta();
  }
};

// ---------------------------
// Playback
// ---------------------------

const applyVolumeToPlayer = () => {
  if (!state.playerReady || !state.player) return;

  try {
    if (state.muted) {
      state.player.mute();
      state.player.setVolume(0);
    } else {
      state.player.unMute();
      state.player.setVolume(state.volume);
    }
  } catch {
    // ignore
  }
};

const loadVideo = (videoId) => {
  if (!state.playerReady || !state.player || !videoId) return;

  try {
    state.player.loadVideoById({ videoId, startSeconds: 0 });
  } catch {
    // ignore
  }
  applyVolumeToPlayer();
};

const tuneCurrent = () => {
  if (!state.powerOn) {
    el.tvVideo.style.opacity = "0";
    setStatic(0);
    setOverlay("Power Off", "Press Power to begin");
    updateStatusLine();
    el.nowPlaying.textContent = "—";
    return;
  }

  if (state.selected.size === 0) {
    el.tvVideo.style.opacity = "0";
    setStatic(0.25);
    setOverlay("No Categories", "Tick a category to watch");
    updateStatusLine();
    el.nowPlaying.textContent = "—";
    return;
  }

  if (!state.playerReady) {
    el.tvVideo.style.opacity = "0";
    setStatic(0.25);
    setOverlay("Loading…", "Starting YouTube player");
    updateStatusLine();
    el.nowPlaying.textContent = "Loading…";
    return;
  }

  if (state.channels.length === 0) {
    el.tvVideo.style.opacity = "0";
    setStatic(0.25);
    setOverlay("No Videos", "Try selecting more playlists");
    updateStatusLine();
    el.nowPlaying.textContent = "—";
    return;
  }

  const idx = ((state.channelIndex % state.channels.length) + state.channels.length) % state.channels.length;
  const ch = state.channels[idx];

  hideOverlay();
  el.tvVideo.style.opacity = "1";

  // static burst for channel flip feel
  setStatic(0.55);
  setTimeout(() => setStatic(0.25), 550);

  updateStatusLine();
  el.nowPlaying.textContent = "Loading…";

  if (state.tunedVideoId === ch.videoId) return;
  state.tunedVideoId = ch.videoId;
  state.errorStreak = 0;
  loadVideo(ch.videoId);
};

const cycleChannel = (dir) => {
  if (!state.powerOn) return;
  if (state.channels.length === 0) return;
  state.channelIndex = (state.channelIndex + dir + state.channels.length) % state.channels.length;
  state.tunedVideoId = null;
  tuneCurrent();
};

const randomChannel = () => {
  if (!state.powerOn) return;
  if (state.channels.length === 0) return;
  state.channelIndex = Math.floor(Math.random() * state.channels.length);
  state.tunedVideoId = null;
  tuneCurrent();
};

const togglePower = () => {
  state.powerOn = !state.powerOn;
  tuneCurrent();

  // Kick indexing once the probe is ready.
  if (state.powerOn && state.probeReady) {
    void indexSelectedPlaylistsInBackground();
  }
};

// ---------------------------
// YouTube wiring
// ---------------------------

const initPlayers = () => {
  if (!window.YT || !window.YT.Player) return;

  const origin = window.location.origin && window.location.origin !== "null" ? window.location.origin : undefined;

  state.player = new YT.Player(el.player, {
    width: "100%",
    height: "100%",
    videoId: PLAYLIST_SOURCES[0]?.seedVideoId || "UMaUYCifwfw",
    host: "https://www.youtube-nocookie.com",
    playerVars: {
      autoplay: 1,
      controls: 1,
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
      mute: 1,
      ...(origin ? { origin } : {}),
    },
    events: {
      onReady: () => {
        state.playerReady = true;
        updateVolumeUI();
        applyVolumeToPlayer();
        rebuildChannels();
        tuneCurrent();
      },
      onStateChange: (event) => {
        if (event.data === YT.PlayerState.PLAYING) {
          setStatic(0.25);
          try {
            const title = state.player.getVideoData?.()?.title;
            el.nowPlaying.textContent = title && title.trim() ? title : "—";
          } catch {
            el.nowPlaying.textContent = "—";
          }
        }
      },
      onError: () => {
        if (!state.powerOn) return;
        state.errorStreak += 1;
        el.nowPlaying.textContent = "Embed blocked — skipping…";

        // Try skipping a bunch, but don't loop forever.
        const maxSkips = Math.min(Math.max(state.channels.length, 1), 20);
        if (state.errorStreak >= maxSkips) {
          setOverlay("Embed Blocked", "Many videos blocked by embed. Try other playlists.");
          return;
        }

        setTimeout(() => cycleChannel(1), 700);
      },
    },
  });

  state.probePlayer = new YT.Player(el.probe, {
    width: "1",
    height: "1",
    videoId: PLAYLIST_SOURCES[0]?.seedVideoId || "UMaUYCifwfw",
    host: "https://www.youtube-nocookie.com",
    playerVars: {
      autoplay: 0,
      controls: 0,
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
      mute: 1,
      ...(origin ? { origin } : {}),
    },
    events: {
      onReady: async () => {
        state.probeReady = true;
        updateCategoryMeta();
        // Start background indexing even before power on.
        await sleep(250);
        void indexSelectedPlaylistsInBackground();
      },
    },
  });
};

// YT calls this global when its script is ready.
window.onYouTubeIframeAPIReady = () => {
  state.ytReady = true;
  initPlayers();
};

// Safety: if YT is already available (cached), init.
if (window.YT && window.YT.Player) {
  window.onYouTubeIframeAPIReady();
} else {
  // Fallback: if API doesn't arrive, show a helpful message.
  setTimeout(() => {
    if (!state.ytReady) {
      setOverlay("YouTube Blocked", "Disable adblock/tracking protection, then refresh");
      setStatic(0.25);
      setStatus("YouTube API blocked");
    }
  }, 10_000);
}

// ---------------------------
// Events
// ---------------------------

const setAllSelected = (on) => {
  if (on) state.categories.forEach((c) => state.selected.add(c));
  else state.selected.clear();

  state.channelIndex = 0;
  state.tunedVideoId = null;
  rebuildChannels();
  tuneCurrent();
  renderCategories();

  if (state.probeReady) {
    void indexSelectedPlaylistsInBackground();
  }
};

const wireEvents = () => {
  el.openGuideTop.addEventListener("click", openGuide);
  el.menu.addEventListener("click", openGuide);
  el.closeGuide.addEventListener("click", closeGuide);
  el.guide.addEventListener("click", (e) => {
    if (e.target === el.guide) closeGuide();
  });

  el.selectAll.addEventListener("click", () => setAllSelected(true));
  el.selectNone.addEventListener("click", () => setAllSelected(false));
  el.selectAll2.addEventListener("click", () => setAllSelected(true));
  el.selectNone2.addEventListener("click", () => setAllSelected(false));

  el.power.addEventListener("click", togglePower);
  el.chUp.addEventListener("click", () => cycleChannel(1));
  el.chDown.addEventListener("click", () => cycleChannel(-1));
  el.random.addEventListener("click", randomChannel);

  el.volUp.addEventListener("click", () => {
    state.volume = clamp(state.volume + 10, 0, 100);
    state.muted = false;
    updateVolumeUI();
    applyVolumeToPlayer();
  });

  el.volDown.addEventListener("click", () => {
    state.volume = clamp(state.volume - 10, 0, 100);
    state.muted = false;
    updateVolumeUI();
    applyVolumeToPlayer();
  });

  el.mute.addEventListener("click", () => {
    state.muted = !state.muted;
    updateVolumeUI();
    applyVolumeToPlayer();
    updateStatusLine();
  });

  window.addEventListener("keydown", (e) => {
    const guideOpen = el.guide.classList.contains("is-open");
    if (guideOpen) {
      if (e.key === "Escape") closeGuide();
      return;
    }

    if (e.key === "g" || e.key === "G") openGuide();
    if (e.key === "p" || e.key === "P") togglePower();
    if (e.key === "m" || e.key === "M") {
      state.muted = !state.muted;
      updateVolumeUI();
      applyVolumeToPlayer();
      updateStatusLine();
    }

    if (e.key === "ArrowUp") cycleChannel(1);
    if (e.key === "ArrowDown") cycleChannel(-1);
    if (e.key === "+" || e.key === "=") {
      state.volume = clamp(state.volume + 10, 0, 100);
      state.muted = false;
      updateVolumeUI();
      applyVolumeToPlayer();
    }
    if (e.key === "-" || e.key === "_") {
      state.volume = clamp(state.volume - 10, 0, 100);
      state.muted = false;
      updateVolumeUI();
      applyVolumeToPlayer();
    }
  });
};

// ---------------------------
// Boot
// ---------------------------

renderCategories();
rebuildChannels();
updateVolumeUI();
wireEvents();

// Initial screen state.
setOverlay("Power Off", "Press Power to begin");
setStatic(0);
updateStatusLine();
