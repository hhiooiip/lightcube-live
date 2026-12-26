(() => {
  "use strict";

  const event = window.LIGHTCUBE_EVENT;
  if (!event || !Array.isArray(event.teams) || !event.teams.length) return;

  const teams = event.teams;
  const TOTAL = teams.length;
  const STATUS_KEYS = ["upcoming", "ongoing", "break", "finished"];
  const MY_TEAM_KEY = "lightcube_my_team_v1";
  const THEME_KEY = "lightcube_theme_v1";
  const SOUND_KEY = "lightcube_sound_v1";
  const ASSET_VERSION = "12";
  const HELLO_THROTTLE_MS = 10_000;
  const HELLO_RECENT_STATE_MS = 1500;
  const VISIBILITY_SYNC_STALE_MS = 15_000;
  const FINISH_CONFIRM_MS = 3500;
  const OFFLINE_TIMEOUT_MS = 12_000;

  const STATUS = {
    upcoming: { badge: "即将开始", eyebrowPrefix: "首组候场" },
    ongoing:  { badge: "答辩中",   eyebrowPrefix: "正在答辩" },
    break:    { badge: "中场休息", eyebrowPrefix: "中场休息" },
    finished: { badge: "已结束",   eyebrowPrefix: "答辩圆满结束" }
  };

  const $ = (id) => document.getElementById(id);

  const heroCopy = $("heroCopy");
  const stateEyebrow = $("stateEyebrow");
  const elapsedTimerEl = $("elapsedTimer");
  const statusBadge = $("statusBadge");
  const statusText = $("statusText");
  const currentBlock = $("currentBlock");
  const currentNumber = $("currentNumber");
  const teamName = $("teamName");
  const teamMeta = $("teamMeta");
  const progressRail = $("progressRail");

  const reservePanel = $("reservePanel");
  const reserveLabel = $("reserveLabel");
  const reserveCount = $("reserveCount");
  const reserveList = $("reserveList");

  const myTeamWrap = $("myTeamWrap");
  const myTeamBar = $("myTeamBar");
  const myTeamTitle = $("myTeamTitle");
  const myTeamEta = $("myTeamEta");
  const myTeamSound = $("myTeamSound");
  const myTeamClear = $("myTeamClear");

  const teamGrid = $("teamGrid");
  const teamPanelTip = $("teamPanelTip");
  const locateCurrentBtn = $("locateCurrentBtn");
  const teamsToggle = $("teamsToggle");
  const teamsToggleLabel = $("teamsToggleLabel");
  const teamsToggleSub = $("teamsToggleSub");
  const teamsToggleAction = $("teamsToggleAction");
  const teamListPanel = $("teamListPanel");

  const livePill = $("livePill");
  const syncLabel = $("syncLabel");
  const themeBtn = $("themeBtn");
  const stageBtn = $("stageBtn");
  const adminBtn = $("adminBtn");
  const adminBtnLabel = $("adminBtnLabel");

  const loginModal = $("loginModal");
  const modalCard = $("modalCard");
  const modalClose = $("modalClose");
  const modalTitle = $("modalTitle");
  const modalSub = $("modalSub");
  const loginForm = $("loginForm");
  const loginFields = $("loginFields");
  const setupFields = $("setupFields");
  const setupConfirmField = $("setupConfirmField");
  const loginPassword = $("loginPassword");
  const setupPassword = $("setupPassword");
  const setupConfirm = $("setupConfirm");
  const formError = $("formError");
  const modalSubmit = $("modalSubmit");

  const adminDock = $("adminDock");
  const dockSync = $("dockSync");
  const dockLogout = $("dockLogout");
  const statusSeg = $("statusSeg");
  const statusButtons = Array.from(statusSeg.querySelectorAll("button[data-status]"));
  const prevBtn = $("prevBtn");
  const nextBtn = $("nextBtn");
  const nextBtnLabel = $("nextBtnLabel");
  const groupSelect = $("groupSelect");

  const toastEl = $("toast");

  let state = { current: 1, status: "upcoming", updatedAt: null };
  let confirmedState = { current: 1, status: "upcoming", updatedAt: null };
  let configured = true;
  let authenticated = false;
  let modalMode = "login";
  let modalHideTimer = 0;
  let dockHideTimer = 0;
  let myTeamHideTimer = 0;
  let lastFocused = null;
  let eventSource = null;
  let sseRetryTimer = 0;
  let sseFailCount = 0;
  let everConnected = false;
  let submitBusy = false;
  let loggingOut = false;
  let toastTimer = 0;
  let hasCompletedInitialSync = false;

  // Clock offset for elapsed timer (serverTime - Date.now())
  let clockOffsetMs = 0;
  let elapsedInterval = 0;

  // Two-step finish confirmation
  let finishConfirmTimer = 0;
  let finishConfirmSource = null; // "next" | "seg"

  // Non-blocking latest-wins optimistic sync queue
  let editSeq = 0;
  let pendingSyncPatch = null;
  let syncInFlight = false;
  let failedTarget = null;
  let lastSignedTimestamp = 0;

  // Contestant preferences
  let myTeamOrder = readMyTeam();
  let soundEnabled = readSoundPref();
  let audioCtx = null;

  // Active WAAPI animations (Set with auto-cleanup) + monotonic token
  const activeAnimations = new Set();
  let transitionToken = 0;
  let digitSlots = [];

  // Static mode (GitHub Pages): no backend, state is signed and synced over MQTT.
  let staticMode = false;
  let staticConfig = null;
  let staticPrivateKey = null;
  let staticPublicKey = null;
  let staticClient = null;
  let staticClientId = "";
  let stateTopic = "";
  let helloTopic = "";
  let latestSignedMessage = null;
  let confirmedSignedMessage = null;
  let lastStateSeenAt = 0;
  let lastHelloSentAt = 0;
  let pendingHelloReplyTimer = 0;
  let helloWindowStart = 0;
  let mqttLibraryPromise = null;
  let mqttReconnectCount = 0;
  let offlineGuardTimer = 0;

  // Stage / Theme state
  let stageMode = false;
  let preStageTheme = null;

  // Resolves once the boot probe has decided between API mode and static MQTT mode.
  let markModeReady;
  const modeReady = new Promise((resolve) => {
    markModeReady = resolve;
  });

  const pad = (value) => String(value).padStart(2, "0");

  function trackAnimation(anim) {
    if (!anim) return anim;
    activeAnimations.add(anim);
    const cleanup = () => activeAnimations.delete(anim);
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
    return anim;
  }

  function formatTimeOfDay(date = new Date()) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  // ---------- Storage helpers ----------
  function readMyTeam() {
    try {
      const value = Number(window.localStorage.getItem(MY_TEAM_KEY));
      if (Number.isInteger(value) && value >= 1 && value <= TOTAL) return value;
    } catch {
      // Storage may be unavailable.
    }
    return null;
  }

  function saveMyTeam(order) {
    try {
      if (order === null) window.localStorage.removeItem(MY_TEAM_KEY);
      else window.localStorage.setItem(MY_TEAM_KEY, String(order));
    } catch {
      // Storage may be unavailable.
    }
  }

  function readSoundPref() {
    try {
      return window.localStorage.getItem(SOUND_KEY) === "1";
    } catch {
      return false;
    }
  }

  function saveSoundPref(enabled) {
    try {
      window.localStorage.setItem(SOUND_KEY, enabled ? "1" : "0");
    } catch {
      // Ignore.
    }
  }

  function adminSessionKey() {
    return staticConfig ? `lightcube_admin_jwk_v1_${staticConfig.channel}` : "";
  }

  function saveStaticAdminJwk(privateJwk) {
    const key = adminSessionKey();
    if (!key) return;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(privateJwk));
    } catch {
      // sessionStorage may be unavailable.
    }
  }

  function clearStaticAdminJwk() {
    const key = adminSessionKey();
    if (!key) return;
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Ignore.
    }
  }

  async function tryRestoreStaticAdmin() {
    const key = adminSessionKey();
    if (!key || !window.crypto || !window.crypto.subtle) return false;
    try {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return false;
      const privateJwk = JSON.parse(raw);
      staticPrivateKey = await window.crypto.subtle.importKey(
        "jwk",
        privateJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      return true;
    } catch {
      staticPrivateKey = null;
      clearStaticAdminJwk();
      return false;
    }
  }

  // ---------- Theme & Stage Mode ----------
  function getTheme() {
    return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  }

  function applyTheme(nextTheme, persist = true) {
    const theme = nextTheme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0b0f17" : "#f4f6f9");
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
      themeBtn.title = theme === "dark" ? "切换到浅色主题 (T)" : "切换到深色会场主题 (T)";
    }
    if (persist) {
      try {
        window.localStorage.setItem(THEME_KEY, theme);
      } catch {
        // Ignore.
      }
    }
  }

  function toggleTheme() {
    const next = getTheme() === "dark" ? "light" : "dark";
    applyTheme(next, true);
    showToast(next === "dark" ? "已切换至深色会场主题" : "已切换至浅色主题");
  }

  function setStageMode(enabled, tryFullscreen = true) {
    if (stageMode === enabled) return;
    stageMode = enabled;
    document.body.classList.toggle("stage-mode", enabled);
    if (stageBtn) {
      stageBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
      stageBtn.setAttribute("aria-label", enabled ? "退出大屏投屏模式" : "进入大屏投屏模式");
      stageBtn.title = enabled ? "退出大屏模式 (F / Esc)" : "大屏投屏模式 (F)";
    }

    if (enabled) {
      preStageTheme = getTheme();
      if (preStageTheme !== "dark") {
        applyTheme("dark", false);
      }
      if (tryFullscreen && document.documentElement.requestFullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
      showToast("已进入大屏投屏模式 · 按 Esc 或 F 退出");
    } else {
      if (preStageTheme && preStageTheme !== getTheme()) {
        applyTheme(preStageTheme, false);
      }
      preStageTheme = null;
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    }
  }

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && stageMode) {
      setStageMode(false, false);
    }
  });

  // ---------- Web Audio API Gentle Chime ----------
  function ensureAudioContext() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playChime(level) {
    if (!soundEnabled) return;
    const ctx = ensureAudioContext();
    if (!ctx || ctx.state !== "running") return;

    const patterns = {
      prep: [{ f: 523.25, d: 0.16, t: 0 }],
      next: [
        { f: 523.25, d: 0.13, t: 0 },
        { f: 659.25, d: 0.18, t: 0.15 }
      ],
      now: [
        { f: 523.25, d: 0.12, t: 0 },
        { f: 659.25, d: 0.12, t: 0.14 },
        { f: 783.99, d: 0.24, t: 0.28 }
      ]
    };
    const notes = patterns[level] || patterns.prep;
    const now = ctx.currentTime;

    notes.forEach(({ f, d, t }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now + t);
      gain.gain.setValueAtTime(0.0001, now + t);
      gain.gain.exponentialRampToValueAtTime(0.075, now + t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t + d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t);
      osc.stop(now + t + d + 0.02);
    });
  }

  function updateSoundButtonUI() {
    if (!myTeamSound) return;
    myTeamSound.setAttribute("aria-pressed", soundEnabled ? "true" : "false");
    myTeamSound.setAttribute("aria-label", soundEnabled ? "关闭候场提示音" : "开启候场提示音");
    myTeamSound.title = soundEnabled ? "提示音已开启（点击静音）" : "开启候场提示音";
  }

  // ---------- Build Static DOM Pieces ----------
  function initDigitSlots() {
    currentNumber.replaceChildren();
    digitSlots = [0, 1].map((pos) => {
      const slot = document.createElement("span");
      slot.className = "digit-slot";
      slot.dataset.pos = String(pos);
      const curr = document.createElement("span");
      curr.className = "digit-curr";
      curr.textContent = "0";
      slot.appendChild(curr);
      currentNumber.appendChild(slot);
      return { slot, curr };
    });
  }

  const railSegs = [];
  function initProgressRail() {
    if (!progressRail) return;
    progressRail.style.gridTemplateColumns = `repeat(${TOTAL}, minmax(0, 1fr))`;
    progressRail.replaceChildren();
    for (let i = 0; i < TOTAL; i += 1) {
      const seg = document.createElement("span");
      seg.className = "rail-seg";
      progressRail.appendChild(seg);
      railSegs.push(seg);
    }
  }

  initDigitSlots();
  initProgressRail();

  const cardEls = teams.map((team, index) => {
    const orderNumber = index + 1;
    const card = document.createElement("article");
    card.className = "team-card is-upcoming";
    card.dataset.index = String(index);
    card.tabIndex = 0;

    const order = document.createElement("div");
    order.className = "team-order";
    order.setAttribute("aria-hidden", "true");
    order.textContent = pad(orderNumber);

    const info = document.createElement("div");
    info.className = "team-info";

    const nameRow = document.createElement("div");
    nameRow.className = "team-name-row";

    const name = document.createElement("h3");
    name.textContent = team.name;

    const mineBadge = document.createElement("span");
    mineBadge.className = "mine-badge";
    mineBadge.textContent = "我的";

    nameRow.append(name, mineBadge);

    const meta = document.createElement("p");
    const leaderWrap = document.createElement("span");
    leaderWrap.append("队长 ");
    const leaderBold = document.createElement("b");
    leaderBold.textContent = team.leader;
    leaderWrap.appendChild(leaderBold);

    const sep = document.createElement("span");
    sep.className = "dot-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "·";

    const code = document.createElement("span");
    code.textContent = `编号 ${team.code}`;

    meta.append(leaderWrap, sep, code);
    info.append(nameRow, meta);

    const tail = document.createElement("div");
    tail.className = "team-tail";

    const stateWrap = document.createElement("div");
    stateWrap.className = "team-state";
    const dot = document.createElement("i");
    dot.setAttribute("aria-hidden", "true");
    const stateLabel = document.createElement("span");
    stateLabel.textContent = "待答辩";
    stateWrap.append(dot, stateLabel);

    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "team-jump-btn";
    jumpBtn.textContent = "切到此组";
    jumpBtn.setAttribute("aria-label", `切换到第 ${pad(orderNumber)} 组 ${team.name}`);
    jumpBtn.addEventListener("click", (clickEvent) => {
      clickEvent.stopPropagation();
      if (!authenticated) return;
      clearFinishConfirm();
      patchState({ current: orderNumber, status: "ongoing" });
    });

    tail.append(stateWrap, jumpBtn);
    card.append(order, info, tail);

    const handleCardSelect = () => {
      if (authenticated) return;
      toggleMyTeam(orderNumber);
    };
    card.addEventListener("click", handleCardSelect);
    card.addEventListener("keydown", (keyEvent) => {
      if (authenticated) return;
      if (keyEvent.key === "Enter" || keyEvent.key === " ") {
        keyEvent.preventDefault();
        handleCardSelect();
      }
    });

    teamGrid.appendChild(card);

    return { card, stateLabel };
  });

  teams.forEach((team, index) => {
    const option = document.createElement("option");
    option.value = String(index + 1);
    option.textContent = `第 ${pad(index + 1)} 组 · ${team.name}`;
    groupSelect.appendChild(option);
  });

  teamsToggleLabel.textContent = `共 ${TOTAL} 支队伍`;
  teamsToggle.addEventListener("click", () => {
    const open = teamsToggle.getAttribute("aria-expanded") !== "true";
    teamsToggle.setAttribute("aria-expanded", open ? "true" : "false");
    teamsToggle.classList.toggle("is-open", open);
    teamListPanel.dataset.open = open ? "true" : "false";
    teamListPanel.setAttribute("aria-hidden", open ? "false" : "true");
    teamListPanel.inert = !open;
    teamsToggleAction.textContent = open ? "收起" : "查看全部顺序";

    if (open && !prefersReducedMotion()) {
      const limit = Math.min(cardEls.length, 10);
      for (let i = 0; i < limit; i += 1) {
        const el = cardEls[i].card;
        if (typeof el.animate === "function") {
          trackAnimation(
            el.animate(
              [
                { opacity: 0, transform: "translate3d(0, 10px, 0)" },
                { opacity: 1, transform: "translate3d(0, 0, 0)" }
              ],
              {
                duration: 210,
                delay: i * 20,
                easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                fill: "backwards"
              }
            )
          );
        }
      }
    }
  });

  if (locateCurrentBtn) {
    locateCurrentBtn.addEventListener("click", () => {
      const idx = Math.min(TOTAL - 1, Math.max(0, state.current - 1));
      const target = cardEls[idx] && cardEls[idx].card;
      if (!target) return;
      target.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
      target.classList.remove("is-located");
      window.requestAnimationFrame(() => {
        target.classList.add("is-located");
        target.addEventListener("animationend", () => target.classList.remove("is-located"), { once: true });
      });
    });
  }

  if (myTeamSound) {
    myTeamSound.addEventListener("click", () => {
      soundEnabled = !soundEnabled;
      saveSoundPref(soundEnabled);
      updateSoundButtonUI();
      if (soundEnabled) {
        const ctx = ensureAudioContext();
        if (ctx) playChime("prep");
        showToast("已开启候场提示音（仅本机生效）");
      } else {
        showToast("已静音候场提示音");
      }
    });
  }

  myTeamClear.addEventListener("click", () => {
    setMyTeam(null);
    showToast("已取消队伍标记");
  });

  // ---------- Helpers ----------
  function showToast(message, type = "success") {
    toastEl.textContent = message;
    toastEl.dataset.type = type;
    toastEl.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove("is-visible");
    }, 2600);
  }

  function apiEndpoint(pathname) {
    return pathname.startsWith("/api/") ? `./api/${pathname.slice(5)}` : pathname;
  }

  async function api(path, options = {}) {
    const { headers, ...rest } = options;
    let response;
    try {
      response = await fetch(apiEndpoint(path), {
        credentials: "same-origin",
        cache: "no-store",
        ...rest,
        headers: {
          Accept: "application/json",
          ...(rest.body ? { "Content-Type": "application/json" } : {}),
          ...(headers || {})
        }
      });
    } catch (error) {
      const err = new Error(error && error.name === "AbortError" ? "请求超时，请重试" : "网络连接失败，请检查网络后重试");
      err.network = true;
      throw err;
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const error = new Error((data && data.error) || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = data && data.code;
      throw error;
    }
    return data || {};
  }

  function clearOfflineGuard() {
    if (offlineGuardTimer) {
      window.clearTimeout(offlineGuardTimer);
      offlineGuardTimer = 0;
    }
  }

  function armOfflineGuard() {
    clearOfflineGuard();
    offlineGuardTimer = window.setTimeout(() => {
      offlineGuardTimer = 0;
      if (livePill.dataset.conn === "connecting") {
        setConnection("offline");
      }
    }, OFFLINE_TIMEOUT_MS);
  }

  function setConnection(mode) {
    livePill.dataset.conn = mode;
    if (mode === "live") {
      clearOfflineGuard();
      syncLabel.textContent = "实时同步";
    } else if (mode === "offline") {
      clearOfflineGuard();
      syncLabel.textContent = "等待连接";
    } else {
      syncLabel.textContent = everConnected ? "重连中…" : "连接中…";
      armOfflineGuard();
    }
  }

  function setDockSync(mode, text) {
    dockSync.classList.toggle("is-saving", mode === "saving");
    dockSync.classList.toggle("is-error", mode === "error");
    dockSync.textContent = text;
    if (mode === "error") {
      dockSync.title = "点击重新同步";
      dockSync.setAttribute("aria-label", "同步失败，点击重试");
    } else {
      dockSync.title = "同步状态";
      dockSync.removeAttribute("aria-label");
    }
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  // ---------- Elapsed Stage Timer ----------
  function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
    return `${pad(mins)}:${pad(secs)}`;
  }

  function renderElapsedTimer() {
    if (!elapsedTimerEl) return;
    if (state.status !== "ongoing" || !state.updatedAt) {
      elapsedTimerEl.hidden = true;
      return;
    }
    const startTs = Date.parse(state.updatedAt);
    if (!Number.isFinite(startTs)) {
      elapsedTimerEl.hidden = true;
      return;
    }
    const elapsedMs = Date.now() + clockOffsetMs - startTs;
    if (elapsedMs < -5000 || elapsedMs > 3 * 3600 * 1000) {
      elapsedTimerEl.hidden = true;
      return;
    }
    elapsedTimerEl.textContent = formatElapsed(Math.max(0, elapsedMs));
    elapsedTimerEl.hidden = false;
  }

  function syncElapsedInterval() {
    if (elapsedInterval) {
      window.clearInterval(elapsedInterval);
      elapsedInterval = 0;
    }
    renderElapsedTimer();
    if (state.status === "ongoing" && !document.hidden) {
      elapsedInterval = window.setInterval(renderElapsedTimer, 1000);
    }
  }

  // ---------- My Team ----------
  function updateTeamPanelTip() {
    if (!teamPanelTip) return;
    teamPanelTip.textContent = authenticated
      ? "点击任意非当前组的「切到此组」可直接跳组并设为答辩中"
      : "点选队伍可标记为「我的队伍」，置顶提醒候场进度";
  }

  function setMyTeam(order) {
    myTeamOrder = order;
    saveMyTeam(order);
    renderMyTeamBar();
    updateTeamCardsMineState();
  }

  function toggleMyTeam(order) {
    if (myTeamOrder === order) {
      setMyTeam(null);
      showToast("已取消队伍标记");
    } else {
      setMyTeam(order);
      showToast(`已标记第 ${pad(order)} 组为我的队伍`);
    }
  }

  function updateTeamCardsMineState() {
    cardEls.forEach((entry, i) => {
      const isMine = myTeamOrder === i + 1;
      entry.card.classList.toggle("is-mine", isMine);
      entry.card.tabIndex = authenticated ? -1 : 0;
      if (authenticated) {
        entry.card.removeAttribute("aria-pressed");
      } else {
        entry.card.setAttribute("aria-pressed", isMine ? "true" : "false");
      }
    });
  }

  function computeMyTeamStatus(targetOrder, targetState) {
    const diff = targetOrder - targetState.current;
    if (targetState.status === "finished" || diff < 0) {
      return { text: "已完成答辩", tone: "done" };
    }
    if (diff === 0) {
      if (targetState.status === "ongoing") return { text: "正在答辩中", tone: "now" };
      if (targetState.status === "break") return { text: "休息后继续", tone: "next-up" };
      return { text: "即将首组上场", tone: "next-up" };
    }
    if (diff === 1) return { text: "下一组就是你", tone: "next-up" };
    if (diff === 2) return { text: "距你 2 组 · 预备", tone: "prep" };
    return { text: `距你还有 ${diff} 组`, tone: "wait" };
  }

  function renderMyTeamBar() {
    window.clearTimeout(myTeamHideTimer);
    if (!myTeamOrder || myTeamOrder < 1 || myTeamOrder > TOTAL) {
      if (myTeamWrap) myTeamWrap.dataset.visible = "false";
      myTeamHideTimer = window.setTimeout(() => {
        if (!myTeamOrder) {
          myTeamBar.hidden = true;
          myTeamBar.classList.remove("is-prep", "is-next-up", "is-now", "is-done");
        }
      }, 240);
      return;
    }
    const mine = teams[myTeamOrder - 1];
    const info = computeMyTeamStatus(myTeamOrder, state);
    myTeamBar.hidden = false;
    myTeamBar.classList.toggle("is-prep", info.tone === "prep");
    myTeamBar.classList.toggle("is-next-up", info.tone === "next-up");
    myTeamBar.classList.toggle("is-now", info.tone === "now");
    myTeamBar.classList.toggle("is-done", info.tone === "done");
    myTeamTitle.textContent = `第 ${pad(myTeamOrder)} 组 · ${mine.name}`;
    myTeamEta.textContent = info.text;
    if (myTeamWrap) {
      window.requestAnimationFrame(() => {
        myTeamWrap.dataset.visible = "true";
      });
    }
  }

  function maybeNotifyMyTeam(prev, next) {
    if (!hasCompletedInitialSync || authenticated || !myTeamOrder || myTeamOrder < 1 || myTeamOrder > TOTAL) {
      return;
    }
    const prevDiff = myTeamOrder - prev.current;
    const nextDiff = myTeamOrder - next.current;

    const enteredNow =
      nextDiff === 0 &&
      next.status === "ongoing" &&
      (prevDiff !== 0 || prev.status !== "ongoing");
    const enteredNext =
      next.status !== "finished" &&
      nextDiff === 1 &&
      (prevDiff > 1 || prev.status === "finished");
    const enteredPrep =
      next.status !== "finished" &&
      nextDiff === 2 &&
      (prevDiff > 2 || prev.status === "finished");

    if (!enteredNow && !enteredNext && !enteredPrep) return;

    try {
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(enteredNow ? [140, 60, 140] : [90, 50, 90]);
      }
    } catch {
      // Vibration may be blocked.
    }

    if (enteredNow) {
      playChime("now");
      showToast(`轮到第 ${pad(myTeamOrder)} 组上场答辩！`);
    } else if (enteredNext) {
      playChime("next");
      showToast(`下一组就是第 ${pad(myTeamOrder)} 组，请立即候场`);
    } else {
      playChime("prep");
      showToast(`距第 ${pad(myTeamOrder)} 组还有 2 组，请做好准备`);
    }
  }

  // ---------- Optical Motion Engine ----------
  function clearActiveAnimations() {
    for (const anim of activeAnimations) {
      try {
        anim.cancel();
      } catch {
        // Already finished/cancelled.
      }
    }
    activeAnimations.clear();
    digitSlots.forEach(({ slot }) => {
      slot.querySelectorAll(".digit-ghost").forEach((node) => node.remove());
    });
  }

  function triggerBoardSweep(kind) {
    if (!heroCopy || prefersReducedMotion()) return;
    const cls = kind === "finish" ? "is-finishing" : "is-sweeping";
    heroCopy.classList.remove("is-sweeping", "is-finishing");
    window.requestAnimationFrame(() => {
      heroCopy.classList.add(cls);
      heroCopy.addEventListener("animationend", () => heroCopy.classList.remove(cls), { once: true });
    });
  }

  function updateDigits(nextText, prevText, dir, animate, token) {
    const chars = nextText.split("");
    const prevChars = (prevText || nextText).split("");

    digitSlots.forEach(({ slot, curr }, pos) => {
      slot.querySelectorAll(".digit-ghost").forEach((node) => node.remove());
      const nextChar = chars[pos] || "0";
      const prevChar = prevChars[pos] || nextChar;

      if (!animate || nextChar === prevChar || typeof curr.animate !== "function") {
        curr.textContent = nextChar;
        return;
      }

      const ghost = document.createElement("span");
      ghost.className = "digit-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = prevChar;
      slot.appendChild(ghost);

      curr.textContent = nextChar;

      const delay = pos * 36;
      const outY = dir >= 0 ? "-100%" : "100%";
      const inY = dir >= 0 ? "100%" : "-100%";

      const outAnim = trackAnimation(
        ghost.animate(
          [
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
            { transform: `translate3d(0, ${outY}, 0)`, opacity: 0 }
          ],
          { duration: 210, delay, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
        )
      );
      const removeGhost = () => ghost.remove();
      outAnim.addEventListener("finish", removeGhost, { once: true });
      outAnim.addEventListener("cancel", removeGhost, { once: true });

      const inAnim = trackAnimation(
        curr.animate(
          [
            { transform: `translate3d(0, ${inY}, 0)`, opacity: 0 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 }
          ],
          { duration: 300, delay, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" }
        )
      );
      inAnim.addEventListener(
        "finish",
        () => {
          if (token !== transitionToken) return;
          curr.textContent = nextChar;
        },
        { once: true }
      );
    });
  }

  function renderTeamNameFormatted(rawName) {
    teamName.replaceChildren();
    const match = rawName.match(/^(.*?)([（(][^）)]+[）)])$/);
    if (match && match[1]) {
      teamName.append(document.createTextNode(match[1]));
      const sub = document.createElement("span");
      sub.className = "team-name-sub";
      sub.textContent = match[2];
      teamName.appendChild(sub);
    } else {
      teamName.textContent = rawName;
    }
  }

  function renderTeamMeta(team) {
    teamMeta.replaceChildren();
    const items = [
      { label: "队长", value: team.leader },
      { label: "编号", value: team.code ?? "—" },
      { label: "抽签", value: team.draw ?? "—" }
    ];
    items.forEach(({ label, value }) => {
      const chip = document.createElement("span");
      chip.className = "meta-chip";
      const k = document.createElement("small");
      k.textContent = label;
      const v = document.createElement("b");
      v.textContent = String(value);
      chip.append(k, v);
      teamMeta.appendChild(chip);
    });
  }

  function applyState(next, options = {}) {
    if (!next || typeof next !== "object") return;
    const current = Number(next.current);
    if (!Number.isInteger(current) || !STATUS[next.status]) return;

    const normalized = {
      current: Math.min(TOTAL, Math.max(1, current)),
      status: next.status,
      updatedAt: next.updatedAt || state.updatedAt
    };

    const prev = state;
    const prevFinished = prev.status === "finished";
    const nextFinished = normalized.status === "finished";
    const prevDisplayNum = prevFinished ? TOTAL : prev.current;
    const nextDisplayNum = nextFinished ? TOTAL : normalized.current;
    const groupChanged = normalized.current !== prev.current || prevFinished !== nextFinished;
    const statusChanged = normalized.status !== prev.status;

    state = normalized;

    const animate =
      options.animate !== false &&
      !prefersReducedMotion() &&
      typeof currentBlock.animate === "function";
    const token = ++transitionToken;

    if (animate && groupChanged) {
      let dir = 1;
      if (normalized.current < prev.current || (prevFinished && !nextFinished)) {
        dir = -1;
      }

      clearActiveAnimations();
      renderState({ skipDigits: true });
      updateDigits(pad(nextDisplayNum), pad(prevDisplayNum), dir, true, token);

      // Optical light-beam sweep on forward promotion or completion
      if (nextFinished) {
        triggerBoardSweep("finish");
      } else if (dir === 1) {
        triggerBoardSweep("promote");
      }

      // Staggered team name & meta chips (GPU-only translate3d + opacity + subtle scale)
      trackAnimation(
        teamName.animate(
          [
            { opacity: 0, transform: `translate3d(0, ${dir * 12}px, 0) scale(0.985)` },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" }
          ],
          { duration: 280, delay: 35, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" }
        )
      );

      Array.from(teamMeta.children).forEach((chip, idx) => {
        trackAnimation(
          chip.animate(
            [
              { opacity: 0, transform: `translate3d(0, ${dir * 8}px, 0)` },
              { opacity: 1, transform: "translate3d(0, 0, 0)" }
            ],
            {
              duration: 220,
              delay: 70 + idx * 28,
              easing: "cubic-bezier(0.16, 1, 0.3, 1)",
              fill: "backwards"
            }
          )
        );
      });

      const reserveItems = Array.from(reserveList.querySelectorAll(".reserve-row, .reserve-empty"));
      reserveItems.forEach((item, idx) => {
        const yOffset = dir === 1 ? (idx === 0 ? 24 : 14) : -14;
        trackAnimation(
          item.animate(
            [
              { opacity: 0, transform: `translate3d(0, ${yOffset}px, 0)` },
              { opacity: 1, transform: "translate3d(0, 0, 0)" }
            ],
            {
              duration: 260,
              delay: idx * 55,
              easing: "cubic-bezier(0.16, 1, 0.3, 1)",
              fill: "backwards"
            }
          )
        );
      });
    } else if (animate && !groupChanged && statusChanged) {
      clearActiveAnimations();
      renderState();
      if (nextFinished) triggerBoardSweep("finish");
      if (typeof statusBadge.animate === "function") {
        trackAnimation(
          statusBadge.animate(
            [{ transform: "scale(0.92)" }, { transform: "scale(1)" }],
            { duration: 220, easing: "cubic-bezier(0.34, 1.32, 0.64, 1)" }
          )
        );
      }
    } else {
      clearActiveAnimations();
      renderState();
    }

    syncElapsedInterval();

    if (options.animate !== false && (groupChanged || statusChanged)) {
      maybeNotifyMyTeam(prev, normalized);
    }

    if (authenticated) updateDockControls();
  }

  function renderState(opts = {}) {
    const status = state.status;
    const meta = STATUS[status];
    const idx = Math.min(TOTAL - 1, Math.max(0, state.current - 1));
    const isFinished = status === "finished";
    const displayIndex = isFinished ? TOTAL - 1 : idx;
    const displayNumber = isFinished ? TOTAL : state.current;
    const team = teams[displayIndex];

    document.body.dataset.status = status;
    stateEyebrow.textContent = `${meta.eyebrowPrefix} · ${pad(displayNumber)} / ${pad(TOTAL)}`;
    statusBadge.dataset.status = status;
    statusText.textContent = meta.badge;

    if (!opts.skipDigits) {
      const text = pad(displayNumber);
      digitSlots.forEach(({ curr }, pos) => {
        curr.textContent = text[pos] || "0";
      });
    }

    renderTeamNameFormatted(team.name);
    renderTeamMeta(team);
    document.title = `第 ${pad(displayNumber)} 组 · ${team.name} | 第七届光立方大赛`;

    const doneCount = isFinished ? TOTAL : idx;
    if (teamsToggleSub) {
      teamsToggleSub.textContent = isFinished ? "全部已完成" : `已完成 ${doneCount} / ${TOTAL}`;
    }

    // Reserve teams: next 2 groups
    const reserveIndexes = [];
    if (!isFinished) {
      if (idx + 1 < TOTAL) reserveIndexes.push(idx + 1);
      if (idx + 2 < TOTAL) reserveIndexes.push(idx + 2);
    }

    // Update 16-segment optical progress rail
    railSegs.forEach((seg, i) => {
      seg.classList.remove("is-done", "is-current", "is-next");
      if (isFinished || i < idx) {
        seg.classList.add("is-done");
      } else if (i === idx) {
        seg.classList.add("is-current");
      } else if (reserveIndexes.includes(i)) {
        seg.classList.add("is-next");
      }
    });

    reservePanel.classList.toggle("is-finished", isFinished);
    reservePanel.classList.toggle("is-empty", reserveIndexes.length === 0);
    reserveList.replaceChildren();

    if (isFinished) {
      reserveLabel.textContent = "已结束";
      reserveCount.textContent = "";
      const empty = document.createElement("div");
      empty.className = "reserve-empty";
      empty.textContent = `决赛圆满结束 · 全部 ${TOTAL} 支队伍已完成答辩`;
      reserveList.appendChild(empty);
    } else if (reserveIndexes.length === 0) {
      reserveLabel.textContent = "预备队伍";
      reserveCount.textContent = "";
      const empty = document.createElement("div");
      empty.className = "reserve-empty";
      empty.textContent = "本组为最后一组，暂无预备队伍";
      reserveList.appendChild(empty);
    } else {
      reserveLabel.textContent = "即将开始";
      reserveCount.textContent = `${reserveIndexes.length} 支预备队伍`;
      reserveIndexes.forEach((i, slotIdx) => {
        const nextTeam = teams[i];
        const isFirst = slotIdx === 0;
        const row = document.createElement("div");
        row.className = isFirst ? "reserve-row is-next-up" : "reserve-row is-standby";

        const number = document.createElement("span");
        number.className = "reserve-number";
        number.textContent = pad(i + 1);

        const info = document.createElement("div");
        info.className = "reserve-info";
        const name = document.createElement("strong");
        name.textContent = nextTeam.name;
        const details = document.createElement("span");
        details.textContent = `队长 ${nextTeam.leader} · 编号 ${nextTeam.code ?? "—"}`;
        info.append(name, details);

        const tag = document.createElement("span");
        tag.className = isFirst ? "reserve-tag is-next-up" : "reserve-tag";
        tag.textContent = isFirst ? "立即候场" : "准备中";

        row.append(number, info, tag);
        reserveList.appendChild(row);
      });
    }

    teams.forEach((_, i) => {
      const entry = cardEls[i];
      entry.card.classList.remove("is-done", "is-current", "is-next-1", "is-next-2", "is-upcoming");

      let cardState = "upcoming";
      let label = "待答辩";
      if (isFinished || i < idx) {
        cardState = "done";
        label = "已完成";
      } else if (i === idx) {
        cardState = "current";
        if (status === "break") label = "休息后继续";
        else if (status === "upcoming") label = "即将开始";
        else label = "答辩中";
      } else if (reserveIndexes[0] === i) {
        cardState = "next-1";
        label = "下一组";
      } else if (reserveIndexes[1] === i) {
        cardState = "next-2";
        label = "准备中";
      }

      entry.card.classList.add(`is-${cardState}`);
      entry.stateLabel.textContent = label;

      if (i === displayIndex) entry.card.setAttribute("aria-current", "step");
      else entry.card.removeAttribute("aria-current");
    });

    updateTeamCardsMineState();
    renderMyTeamBar();
  }

  // ---------- Two-step Finish Confirmation ----------
  function clearFinishConfirm() {
    window.clearTimeout(finishConfirmTimer);
    finishConfirmTimer = 0;
    finishConfirmSource = null;
    nextBtn.classList.remove("is-confirming");
    statusButtons.forEach((btn) => {
      btn.classList.remove("is-confirming");
      if (btn.dataset.status === "finished") btn.textContent = "已结束";
    });
    if (authenticated) updateDockControls();
  }

  function requestFinishConfirm(source) {
    if (finishConfirmSource === source) {
      clearFinishConfirm();
      patchState({ status: "finished" });
      return;
    }
    clearFinishConfirm();
    finishConfirmSource = source;
    if (source === "next") {
      nextBtn.classList.add("is-confirming");
      if (nextBtnLabel) nextBtnLabel.textContent = "确认结束？";
    } else if (source === "seg") {
      const finBtn = statusButtons.find((b) => b.dataset.status === "finished");
      if (finBtn) {
        finBtn.classList.add("is-confirming");
        finBtn.textContent = "确认结束？";
      }
    }
    showToast("再次点击确认结束本场决赛");
    finishConfirmTimer = window.setTimeout(clearFinishConfirm, FINISH_CONFIRM_MS);
  }

  // ---------- Admin controls ----------
  function updateDockControls() {
    const activeIndex = Math.max(0, STATUS_KEYS.indexOf(state.status));
    statusSeg.dataset.activeIndex = String(activeIndex);

    statusButtons.forEach((btn) => {
      const active = btn.dataset.status === state.status;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.disabled = false;
    });

    if (groupSelect.value !== String(state.current)) groupSelect.value = String(state.current);
    groupSelect.disabled = false;

    const prevDisabled = state.status !== "finished" && state.current <= 1;
    prevBtn.disabled = prevDisabled;
    prevBtn.title = state.status === "finished" ? "回到最后一组并继续答辩" : "切换到上一组";

    const isFinished = state.status === "finished";
    const nextFinishes = state.current >= TOTAL && !isFinished;
    nextBtn.disabled = isFinished;
    nextBtn.dataset.finish = nextFinishes ? "true" : "false";
    if (finishConfirmSource !== "next" && nextBtnLabel) {
      nextBtnLabel.textContent = isFinished ? "已结束" : nextFinishes ? "结束" : "下一组";
    }
    nextBtn.setAttribute("aria-label", isFinished ? "已结束" : nextFinishes ? "结束决赛" : "切换到下一组");
    nextBtn.title = isFinished ? "决赛已结束" : nextFinishes ? "完成最后一组并结束决赛" : "切换到下一组（自动设为答辩中）";
  }

  function applyAdminUI() {
    document.body.classList.toggle("admin-mode", authenticated);
    adminBtn.classList.toggle("is-admin", authenticated);
    adminBtnLabel.textContent = authenticated ? "退出管理" : "管理员登录";
    adminBtn.setAttribute("aria-label", authenticated ? "退出管理员模式" : "管理员登录");
    updateTeamPanelTip();
    updateTeamCardsMineState();

    window.clearTimeout(dockHideTimer);
    if (authenticated) {
      updateDockControls();
      if (adminDock.hidden) {
        adminDock.hidden = false;
        adminDock.classList.remove("is-open");
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (authenticated) adminDock.classList.add("is-open");
          });
        });
      } else {
        adminDock.classList.add("is-open");
      }
    } else if (!adminDock.hidden) {
      clearFinishConfirm();
      adminDock.classList.remove("is-open");
      dockHideTimer = window.setTimeout(() => {
        if (!authenticated) adminDock.hidden = true;
      }, 270);
    }
  }

  function patchState(patch) {
    if (!authenticated) return;

    const current = patch.current !== undefined ? Number(patch.current) : state.current;
    const status = patch.status !== undefined ? patch.status : state.status;
    if (!Number.isInteger(current) || current < 1 || current > TOTAL) return;
    if (!STATUS[status]) return;

    editSeq += 1;
    failedTarget = null;
    const target = { current, status };
    pendingSyncPatch = target;

    const optimisticUpdatedAt = new Date(Date.now() + clockOffsetMs).toISOString();
    const optimistic = { current, status, updatedAt: optimisticUpdatedAt };
    applyState(optimistic, { animate: true });
    updateDockControls();
    setDockSync("saving", "同步中…");

    flushSyncQueue();
  }

  async function flushSyncQueue() {
    if (syncInFlight) return;
    syncInFlight = true;

    let hadError = false;
    let updatedAny = false;

    try {
      while (pendingSyncPatch && authenticated) {
        const target = pendingSyncPatch;
        pendingSyncPatch = null;
        const seqAtSend = editSeq;

        try {
          if (staticMode) {
            const committed = await publishStaticState(target);
            confirmedState = { ...committed };
            if (seqAtSend === editSeq && !pendingSyncPatch) {
              state = { ...committed };
              renderElapsedTimer();
            }
            updatedAny = true;
          } else {
            const data = await api("/api/state", {
              method: "PATCH",
              body: JSON.stringify(target)
            });
            if (data.state) {
              confirmedState = { ...data.state };
              if (seqAtSend === editSeq && !pendingSyncPatch) {
                state = { ...data.state };
                updateDockControls();
                renderElapsedTimer();
              }
            }
            updatedAny = true;
          }
          failedTarget = null;
        } catch (error) {
          if (pendingSyncPatch) {
            continue;
          }
          hadError = true;
          if (!staticMode && error.status === 401) {
            applyState(confirmedState, { animate: true });
            authenticated = false;
            pendingSyncPatch = null;
            failedTarget = null;
            applyAdminUI();
            openModal("login");
            showToast("登录已失效，请重新登录", "error");
            return;
          }

          failedTarget = target;
          if (staticMode && confirmedSignedMessage) {
            latestSignedMessage = confirmedSignedMessage;
            saveStaticCache(confirmedSignedMessage);
          }
          applyState(confirmedState, { animate: true });
          updateDockControls();
          setDockSync("error", "同步失败 · 重试");
          showToast(error.message || "同步失败，请重试", "error");
        }
      }

      if (!hadError && updatedAny && authenticated) {
        setDockSync("synced", `已同步 · ${formatTimeOfDay()}`);
        showToast("进度已更新");
      } else if (!hadError && !updatedAny && authenticated) {
        setDockSync("synced", "已同步");
      }
    } finally {
      syncInFlight = false;
      if (pendingSyncPatch && authenticated) {
        flushSyncQueue();
      }
    }
  }

  function goPrev() {
    if (!authenticated) return;
    clearFinishConfirm();
    if (state.status === "finished") {
      patchState({ status: "ongoing" });
      return;
    }
    if (state.current <= 1) return;
    patchState({ current: state.current - 1, status: "ongoing" });
  }

  function goNext() {
    if (!authenticated || state.status === "finished") return;
    if (state.current >= TOTAL) {
      requestFinishConfirm("next");
      return;
    }
    clearFinishConfirm();
    patchState({ current: state.current + 1, status: "ongoing" });
  }

  function setStatus(nextStatus) {
    if (!authenticated || !STATUS[nextStatus] || nextStatus === state.status) return;
    if (nextStatus === "finished") {
      requestFinishConfirm("seg");
      return;
    }
    clearFinishConfirm();
    patchState({ status: nextStatus });
  }

  async function logout() {
    if (loggingOut) return;
    loggingOut = true;
    clearFinishConfirm();
    if (!staticMode) {
      try {
        await api("/api/admin/logout", { method: "POST" });
      } catch {
        // Logging out locally is still the right move if the request fails.
      }
    }
    loggingOut = false;
    pendingSyncPatch = null;
    failedTarget = null;
    staticPrivateKey = null;
    clearStaticAdminJwk();
    authenticated = false;
    setDockSync("synced", "已同步");
    applyAdminUI();
    showToast("已退出管理员模式");
  }

  // ---------- Modal ----------
  function shakeModal() {
    if (!modalCard || prefersReducedMotion()) return;
    modalCard.classList.remove("is-shaking");
    window.requestAnimationFrame(() => {
      modalCard.classList.add("is-shaking");
    });
  }

  function openModal(mode) {
    window.clearTimeout(modalHideTimer);
    modalMode = mode === "setup" || !configured ? "setup" : "login";
    lastFocused = document.activeElement;

    loginModal.hidden = false;
    loginModal.classList.remove("is-open");
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!loginModal.hidden) loginModal.classList.add("is-open");
      });
    });

    loginForm.reset();
    formError.textContent = "";
    modalSubmit.disabled = false;
    submitBusy = false;

    if (modalMode === "setup") {
      modalTitle.textContent = "设置管理员密码";
      modalSub.textContent = "首次使用，请先设置管理员密码。之后只有管理员可以手动切换当前组别与现场状态。";
      loginFields.hidden = true;
      setupFields.hidden = false;
      setupConfirmField.hidden = false;
      modalSubmit.textContent = "设置并进入管理";
    } else {
      modalTitle.textContent = "管理员登录";
      modalSub.textContent = "登录后可手动切换当前答辩组别与现场状态，所有已打开的页面会立即同步。";
      loginFields.hidden = false;
      setupFields.hidden = true;
      setupConfirmField.hidden = true;
      modalSubmit.textContent = "进入管理";
    }

    document.body.style.overflow = "hidden";
    window.setTimeout(() => {
      if (loginModal.hidden) return;
      (modalMode === "setup" ? setupPassword : loginPassword).focus();
    }, 90);
  }

  function closeModal() {
    if (loginModal.hidden) return;
    loginModal.classList.remove("is-open");
    document.body.style.overflow = "";
    window.clearTimeout(modalHideTimer);
    modalHideTimer = window.setTimeout(() => {
      loginModal.hidden = true;
      if (lastFocused && typeof lastFocused.focus === "function") {
        lastFocused.focus();
      }
    }, 280);
  }

  loginForm.addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    if (submitBusy) return;

    formError.textContent = "";
    let password;
    let endpoint;

    if (modalMode === "setup") {
      password = setupPassword.value;
      if (password.length < 8) {
        formError.textContent = "密码至少需要 8 位";
        shakeModal();
        setupPassword.focus();
        return;
      }
      if (password !== setupConfirm.value) {
        formError.textContent = "两次输入的密码不一致";
        shakeModal();
        setupConfirm.focus();
        return;
      }
      endpoint = "/api/admin/setup";
    } else {
      password = loginPassword.value;
      if (!password) {
        formError.textContent = "请输入管理员密码";
        shakeModal();
        loginPassword.focus();
        return;
      }
      endpoint = "/api/admin/login";
    }

    submitBusy = true;
    modalSubmit.disabled = true;
    modalSubmit.textContent = modalMode === "setup" ? "正在设置…" : "正在登录…";

    try {
      await modeReady;
      if (staticMode) {
        await staticAdminLogin(password);
      } else {
        await api(endpoint, {
          method: "POST",
          body: JSON.stringify({ password })
        });
      }
      configured = true;
      authenticated = true;
      confirmedState = { ...state };
      setDockSync("synced", "已同步");
      closeModal();
      applyAdminUI();
      showToast(modalMode === "setup" ? "管理员密码已设置，已进入管理模式" : "已进入管理员模式");
    } catch (error) {
      if (!staticMode && error.code === "SETUP_REQUIRED") {
        configured = false;
        openModal("setup");
        return;
      }
      if (!staticMode && error.code === "ALREADY_CONFIGURED") {
        configured = true;
        openModal("login");
        formError.textContent = "管理员密码已设置，请直接登录";
        return;
      }
      formError.textContent = error.message || "操作失败，请重试";
      shakeModal();
    } finally {
      submitBusy = false;
      modalSubmit.disabled = false;
      modalSubmit.textContent = modalMode === "setup" ? "设置并进入管理" : "进入管理";
    }
  });

  modalClose.addEventListener("click", closeModal);
  loginModal.addEventListener("click", (clickEvent) => {
    if (clickEvent.target === loginModal) closeModal();
  });

  // ---------- Event bindings ----------
  if (themeBtn) {
    themeBtn.addEventListener("click", toggleTheme);
  }

  if (stageBtn) {
    stageBtn.addEventListener("click", () => {
      setStageMode(!stageMode, true);
    });
  }

  livePill.addEventListener("click", () => {
    if (staticMode) {
      if (!staticClient || !staticClient.connected) {
        mqttReconnectCount = 0;
        connectStaticMqtt();
        showToast("正在重新连接实时通道…");
      } else {
        staticRequestSync(true);
        showToast("已检查最新进度");
      }
    } else {
      sseFailCount = 0;
      refreshState();
      if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
        connectStream();
      }
      showToast("已刷新最新进度");
    }
  });

  dockSync.addEventListener("click", () => {
    if (dockSync.classList.contains("is-error") && failedTarget && authenticated) {
      patchState(failedTarget);
    } else if (staticMode && (!staticClient || !staticClient.connected)) {
      mqttReconnectCount = 0;
      connectStaticMqtt();
      showToast("正在重新连接实时通道…");
    }
  });

  adminBtn.addEventListener("click", () => {
    if (authenticated) {
      logout();
    } else {
      openModal(configured ? "login" : "setup");
    }
  });

  dockLogout.addEventListener("click", logout);

  statusSeg.addEventListener("click", (clickEvent) => {
    const btn = clickEvent.target.closest("button[data-status]");
    if (btn) setStatus(btn.dataset.status);
  });

  groupSelect.addEventListener("change", () => {
    const current = Number(groupSelect.value);
    if (!Number.isInteger(current)) return;
    clearFinishConfirm();
    patchState({ current, status: "ongoing" });
  });

  prevBtn.addEventListener("click", goPrev);
  nextBtn.addEventListener("click", goNext);

  document.addEventListener("keydown", (keyEvent) => {
    if (!loginModal.hidden) {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        closeModal();
        return;
      }
      if (keyEvent.key === "Tab") {
        const focusable = Array.from(
          loginModal.querySelectorAll('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')
        ).filter((node) => !node.disabled && node.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (keyEvent.shiftKey && document.activeElement === first) {
          keyEvent.preventDefault();
          last.focus();
        } else if (!keyEvent.shiftKey && document.activeElement === last) {
          keyEvent.preventDefault();
          first.focus();
        }
      }
      return;
    }

    if (keyEvent.defaultPrevented || keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.shiftKey) {
      return;
    }
    const target = keyEvent.target;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (keyEvent.key === "Escape" && stageMode) {
      keyEvent.preventDefault();
      setStageMode(false, false);
      return;
    }

    if (keyEvent.repeat) return;

    const lower = keyEvent.key.toLowerCase();
    if (lower === "t") {
      keyEvent.preventDefault();
      toggleTheme();
      return;
    }
    if (lower === "f") {
      keyEvent.preventDefault();
      setStageMode(!stageMode, true);
      return;
    }

    if (!authenticated) return;

    if (keyEvent.key === "ArrowLeft") {
      keyEvent.preventDefault();
      goPrev();
    } else if (keyEvent.key === "ArrowRight") {
      keyEvent.preventDefault();
      goNext();
    }
  });

  // ---------- Live updates ----------
  // Static mode (GitHub Pages): signed state over MQTT, no backend server.
  function staticConfigValid() {
    const config = window.LIGHTCUBE_STATIC;
    return Boolean(
      config &&
        config.brokerUrl &&
        config.channel &&
        config.publicJwk &&
        config.initialMessage &&
        config.encryptedPrivateKey
    );
  }

  function canonicalState(next) {
    return `v1|${next.current}|${next.status}|${next.updatedAt}`;
  }

  function toBase64Url(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToBytes(value) {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = window.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function validStateShape(next) {
    return Boolean(
      next &&
        Number.isInteger(Number(next.current)) &&
        Number(next.current) >= 1 &&
        Number(next.current) <= TOTAL &&
        STATUS[next.status] &&
        typeof next.updatedAt === "string" &&
        next.updatedAt.length > 0
    );
  }

  async function ensureStaticPublicKey() {
    if (staticPublicKey) return staticPublicKey;
    staticPublicKey = await window.crypto.subtle.importKey(
      "jwk",
      staticConfig.publicJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    return staticPublicKey;
  }

  async function verifySignedMessage(message) {
    if (!message || message.v !== 1 || !validStateShape(message.state) || typeof message.sig !== "string") {
      return false;
    }
    if (!window.crypto || !window.crypto.subtle) return false;
    try {
      const key = await ensureStaticPublicKey();
      const normalized = {
        current: Number(message.state.current),
        status: message.state.status,
        updatedAt: message.state.updatedAt
      };
      return await window.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        base64UrlToBytes(message.sig),
        new TextEncoder().encode(canonicalState(normalized))
      );
    } catch {
      return false;
    }
  }

  function staticCacheKey() {
    return `lightcube_static_v1_${staticConfig.channel}`;
  }

  function readStaticCache() {
    try {
      const raw = window.localStorage.getItem(staticCacheKey());
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveStaticCache(message) {
    try {
      window.localStorage.setItem(staticCacheKey(), JSON.stringify(message));
    } catch {
      // Storage may be unavailable in private mode; realtime still works.
    }
  }

  async function acceptStaticMessage(message, animate = true) {
    if (!(await verifySignedMessage(message))) return false;
    const normalized = {
      v: 1,
      state: {
        current: Number(message.state.current),
        status: message.state.status,
        updatedAt: message.state.updatedAt
      },
      sig: message.sig
    };
    const msgTs = Date.parse(normalized.state.updatedAt);
    // Guard against async verification race overwriting newer state
    if (Number.isFinite(msgTs) && msgTs < lastSignedTimestamp) {
      return false;
    }
    if (Number.isFinite(msgTs) && msgTs > lastSignedTimestamp) {
      lastSignedTimestamp = msgTs;
    }
    latestSignedMessage = normalized;
    if (!syncInFlight && !pendingSyncPatch) {
      confirmedSignedMessage = normalized;
      confirmedState = { ...normalized.state };
    }
    lastStateSeenAt = Date.now();
    saveStaticCache(normalized);
    applyState(normalized.state, { animate });
    return true;
  }

  async function staticAdminLogin(password) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前页面环境不支持管理员登录，请使用 HTTPS 打开");
    }
    const encrypted = staticConfig.encryptedPrivateKey;
    try {
      const baseKey = await window.crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveKey"]
      );
      const aesKey = await window.crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: base64UrlToBytes(encrypted.salt),
          iterations: encrypted.iterations,
          hash: "SHA-256"
        },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"]
      );
      const plain = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64UrlToBytes(encrypted.iv) },
        aesKey,
        base64UrlToBytes(encrypted.data)
      );
      const privateJwk = JSON.parse(new TextDecoder().decode(plain));
      staticPrivateKey = await window.crypto.subtle.importKey(
        "jwk",
        privateJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      saveStaticAdminJwk(privateJwk);
    } catch {
      staticPrivateKey = null;
      throw new Error("密码不正确，请重新输入");
    }
  }

  async function publishStaticState(target) {
    if (!staticPrivateKey) throw new Error("请先登录管理员");
    if (!staticClient || !staticClient.connected) throw new Error("实时通道尚未连接，请稍后重试");

    const ts = Math.max(Date.now(), lastSignedTimestamp + 1);
    lastSignedTimestamp = ts;
    const nextState = {
      current: target.current,
      status: target.status,
      updatedAt: new Date(ts).toISOString()
    };

    const signature = await window.crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      staticPrivateKey,
      new TextEncoder().encode(canonicalState(nextState))
    );
    const message = { v: 1, state: nextState, sig: toBase64Url(new Uint8Array(signature)) };

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("同步超时，请重试"));
      }, 5000);
      staticClient.publish(stateTopic, JSON.stringify(message), { qos: 1, retain: false }, (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (error) reject(new Error("同步失败，请检查网络后重试"));
        else resolve();
      });
    });

    latestSignedMessage = message;
    confirmedSignedMessage = message;
    lastStateSeenAt = Date.now();
    saveStaticCache(message);
    return nextState;
  }

  function staticRequestSync(force = false) {
    if (!staticMode || !staticClient || !staticClient.connected) return;
    const now = Date.now();
    if (!force && now - lastHelloSentAt < HELLO_THROTTLE_MS) return;
    lastHelloSentAt = now;
    staticClient.publish(
      helloTopic,
      JSON.stringify({ type: "hello", from: staticClientId, ts: now }),
      { qos: 0 }
    );
  }

  function handleStaticMessage(topic, payload) {
    if (!staticMode || !staticConfig) return;

    let message;
    try {
      message = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      return;
    }

    if (topic === stateTopic) {
      if (!message || message.v !== 1 || !message.state || typeof message.sig !== "string") return;
      if (!validStateShape(message.state)) return;

      if (latestSignedMessage && message.sig === latestSignedMessage.sig) {
        lastStateSeenAt = Date.now();
        hasCompletedInitialSync = true;
        return;
      }

      const incomingTs = Date.parse(message.state.updatedAt);
      const currentTs = latestSignedMessage ? Date.parse(latestSignedMessage.state.updatedAt) : 0;

      if (Number.isFinite(incomingTs) && Number.isFinite(currentTs) && currentTs > 0) {
        if (incomingTs < currentTs) return;
        if (incomingTs === currentTs) {
          verifySignedMessage(message)
            .then((ok) => {
              if (ok) {
                lastStateSeenAt = Date.now();
                hasCompletedInitialSync = true;
              }
            })
            .catch(() => {});
          return;
        }
      }

      acceptStaticMessage(message, true)
        .then(() => {
          hasCompletedInitialSync = true;
        })
        .catch(() => {});
      return;
    }

    if (topic === helloTopic) {
      if (!message || message.type !== "hello" || message.from === staticClientId) return;
      if (!latestSignedMessage || pendingHelloReplyTimer) return;
      const now = Date.now();
      if (now - lastStateSeenAt < HELLO_RECENT_STATE_MS) return;

      helloWindowStart = now;
      const isAdmin = Boolean(staticPrivateKey && authenticated);
      const delay = isAdmin ? 40 + Math.random() * 80 : 700 + Math.random() * 1500;
      pendingHelloReplyTimer = window.setTimeout(() => {
        pendingHelloReplyTimer = 0;
        if (!staticClient || !staticClient.connected) return;
        if (lastStateSeenAt >= helloWindowStart) return;
        if (!latestSignedMessage) return;
        staticClient.publish(stateTopic, JSON.stringify(latestSignedMessage), { qos: 0 });
      }, delay);
    }
  }

  function loadMqttLibrary() {
    if (window.mqtt && typeof window.mqtt.connect === "function") return Promise.resolve(true);
    if (!mqttLibraryPromise) {
      mqttLibraryPromise = new Promise((resolve) => {
        const script = document.createElement("script");
        script.src = `./js/vendor/mqtt.min.js?v=${ASSET_VERSION}`;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          const ok = Boolean(window.mqtt && window.mqtt.connect);
          if (!ok) {
            script.remove();
            mqttLibraryPromise = null;
          }
          resolve(ok);
        };
        script.onload = finish;
        script.onerror = finish;
        window.setTimeout(finish, 15000);
        document.head.appendChild(script);
      });
    }
    return mqttLibraryPromise;
  }

  async function connectStaticMqtt() {
    if (!staticConfig) {
      setConnection("offline");
      return;
    }
    setConnection("connecting");
    if (!(await loadMqttLibrary())) {
      setConnection("offline");
      return;
    }
    if (!staticMode || !staticConfig) return;

    if (staticClient) {
      try {
        staticClient.end(true);
      } catch {
        // Already closed.
      }
      staticClient = null;
    }

    staticClientId = `lc_${Math.random().toString(16).slice(2, 12)}${Date.now().toString(36)}`;
    setConnection("connecting");

    let client;
    try {
      client = window.mqtt.connect(staticConfig.brokerUrl, {
        clientId: staticClientId,
        clean: true,
        reconnectPeriod: 3000 + Math.floor(Math.random() * 2500),
        connectTimeout: 20000,
        keepalive: 30
      });
    } catch {
      setConnection("offline");
      return;
    }
    staticClient = client;

    client.on("connect", () => {
      if (staticClient !== client) return;
      mqttReconnectCount = 0;
      client.subscribe([stateTopic, helloTopic], { qos: 0 }, (error) => {
        if (staticClient !== client) return;
        if (error) {
          setConnection("connecting");
          return;
        }
        everConnected = true;
        setConnection("live");
        staticRequestSync(true);
        window.setTimeout(() => {
          hasCompletedInitialSync = true;
        }, 3000);
      });
    });

    client.on("message", (topic, payload) => {
      if (staticClient !== client) return;
      handleStaticMessage(topic, payload);
    });

    const markReconnecting = () => {
      if (staticClient !== client) return;
      mqttReconnectCount += 1;
      setConnection(mqttReconnectCount >= 3 ? "offline" : "connecting");
    };
    client.on("reconnect", markReconnecting);
    client.on("close", markReconnecting);
    client.on("error", markReconnecting);
  }

  function loadStaticConfigScript() {
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = `./js/static-config.js?v=${ASSET_VERSION}&retry=${Date.now()}`;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        const ok = staticConfigValid();
        if (!ok) script.remove();
        resolve(ok);
      };
      script.onload = finish;
      script.onerror = finish;
      window.setTimeout(finish, 3000);
      document.head.appendChild(script);
    });
  }

  async function enterStaticMode() {
    staticMode = true;
    if (!staticConfigValid()) await loadStaticConfigScript();
    staticConfig = staticConfigValid() ? window.LIGHTCUBE_STATIC : null;
    if (!staticConfig) {
      setConnection("offline");
      return;
    }

    stateTopic = `lightcube/${staticConfig.channel}/state`;
    helloTopic = `lightcube/${staticConfig.channel}/hello`;
    configured = true;

    await acceptStaticMessage(staticConfig.initialMessage, false).catch(() => {});
    const cached = readStaticCache();
    if (cached) {
      try {
        const cachedTs = Date.parse(cached && cached.state ? cached.state.updatedAt : "");
        const currentTs = Date.parse(latestSignedMessage ? latestSignedMessage.state.updatedAt : "");
        if (Number.isFinite(cachedTs) && (!Number.isFinite(currentTs) || cachedTs > currentTs)) {
          await acceptStaticMessage(cached, false);
        }
      } catch {
        // Ignore unusable cached state.
      }
    }

    authenticated = await tryRestoreStaticAdmin();
    applyAdminUI();
    connectStaticMqtt();
  }

  function connectStream() {
    if (!("EventSource" in window)) {
      setConnection("offline");
      return;
    }
    window.clearTimeout(sseRetryTimer);
    sseRetryTimer = 0;
    if (eventSource) eventSource.close();
    setConnection("connecting");

    const source = new EventSource(apiEndpoint("/api/stream"));
    eventSource = source;

    source.addEventListener("open", () => {
      if (eventSource !== source) return;
      sseFailCount = 0;
      everConnected = true;
      setConnection("live");
    });

    source.addEventListener("state", (message) => {
      if (eventSource !== source) return;
      try {
        const incoming = JSON.parse(message.data);
        if (!syncInFlight && !pendingSyncPatch) {
          confirmedState = { ...incoming };
          applyState(incoming, { animate: true });
        }
        if (!everConnected) {
          everConnected = true;
          setConnection("live");
        }
      } catch {
        // Ignore malformed frames and wait for the next one.
      }
    });

    source.onerror = () => {
      if (eventSource !== source) return;
      sseFailCount += 1;
      setConnection(sseFailCount >= 3 ? "offline" : "connecting");
      if (source.readyState === EventSource.CLOSED) {
        window.clearTimeout(sseRetryTimer);
        sseRetryTimer = window.setTimeout(() => {
          sseRetryTimer = 0;
          if (eventSource === source) connectStream();
        }, 4000);
      }
    };
  }

  async function refreshState() {
    if (staticMode) return;
    try {
      const data = await api("/api/state");
      if (data.serverTime) {
        const srvTs = Date.parse(data.serverTime);
        if (Number.isFinite(srvTs)) clockOffsetMs = srvTs - Date.now();
      }
      if (data.state && !syncInFlight && !pendingSyncPatch) {
        confirmedState = { ...data.state };
        applyState(data.state, { animate: true });
      }
      configured = Boolean(data.configured);
    } catch {
      // Keep showing the last known state; SSE or the next poll will recover.
    }
  }

  async function loadInitial() {
    try {
      const params = new URLSearchParams(window.location.search);
      const forceStatic =
        window.location.hostname.endsWith(".github.io") ||
        params.get("mode") === "static";

      if (params.get("mode") === "stage") {
        setStageMode(true, false);
      }

      if (forceStatic && staticConfigValid()) {
        await enterStaticMode();
        return;
      }

      let backendData = null;
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller ? window.setTimeout(() => controller.abort(), 2500) : 0;
      try {
        const probe = await fetch(apiEndpoint("/api/state"), {
          credentials: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller ? controller.signal : undefined
        });
        const contentType = probe.headers.get("content-type") || "";
        if (probe.ok && contentType.includes("application/json")) {
          const data = await probe.json();
          if (data && data.state) backendData = data;
        }
      } catch {
        backendData = null;
      } finally {
        if (timer) window.clearTimeout(timer);
      }

      if (!backendData) {
        await enterStaticMode();
        return;
      }

      try {
        if (backendData.serverTime) {
          const srvTs = Date.parse(backendData.serverTime);
          if (Number.isFinite(srvTs)) clockOffsetMs = srvTs - Date.now();
        }
        configured = Boolean(backendData.configured);
        confirmedState = { ...backendData.state };
        applyState(backendData.state, { animate: false });
        hasCompletedInitialSync = true;
      } catch {
        setConnection("offline");
      }

      try {
        const session = await api("/api/admin/session");
        configured = Boolean(session.configured);
        authenticated = Boolean(session.authenticated);
      } catch {
        authenticated = false;
      }

      applyAdminUI();
      connectStream();
    } finally {
      markModeReady();
    }
  }

  // ---------- Boot ----------
  applyTheme(getTheme(), false);
  updateSoundButtonUI();
  renderState();
  applyAdminUI();
  setConnection("connecting");
  loadInitial();

  window.setInterval(() => {
    if (!staticMode && !document.hidden) refreshState();
  }, 30_000);

  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("is-page-hidden", document.hidden);
    syncElapsedInterval();
    if (!document.hidden) {
      if (staticMode) {
        if (Date.now() - lastStateSeenAt > VISIBILITY_SYNC_STALE_MS) {
          staticRequestSync(false);
        }
      } else {
        refreshState();
      }
    }
  });

  window.addEventListener("pagehide", () => {
    window.clearTimeout(sseRetryTimer);
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (staticClient) {
      try {
        staticClient.end(true);
      } catch {
        // Ignore.
      }
      staticClient = null;
    }
  });

  window.addEventListener("pageshow", (pageEvent) => {
    if (!pageEvent.persisted) return;
    if (staticMode) connectStaticMqtt();
    else {
      refreshState();
      connectStream();
    }
  });

  window.addEventListener("online", () => {
    if (staticMode) {
      mqttReconnectCount = 0;
      if (!staticClient || !staticClient.connected) connectStaticMqtt();
      else staticRequestSync(true);
    } else {
      sseFailCount = 0;
      refreshState();
      if (!eventSource || eventSource.readyState === EventSource.CLOSED) connectStream();
    }
  });
})();
