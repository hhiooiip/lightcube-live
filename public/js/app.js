(() => {
  "use strict";

  const event = window.LIGHTCUBE_EVENT;
  if (!event || !Array.isArray(event.teams) || !event.teams.length) return;

  const teams = event.teams;
  const TOTAL = teams.length;
  const STATUS_KEYS = ["upcoming", "ongoing", "break", "finished"];
  const MY_TEAM_KEY = "lightcube_my_team_v1";
  const HELLO_THROTTLE_MS = 10_000;
  const HELLO_RECENT_STATE_MS = 1500;
  const VISIBILITY_SYNC_STALE_MS = 15_000;

  const STATUS = {
    upcoming: {
      badge: "即将开始",
      eyebrowPrefix: "首组候场"
    },
    ongoing: {
      badge: "答辩中",
      eyebrowPrefix: "正在答辩"
    },
    break: {
      badge: "中场休息",
      eyebrowPrefix: "中场休息"
    },
    finished: {
      badge: "已结束",
      eyebrowPrefix: "答辩圆满结束"
    }
  };

  const $ = (id) => document.getElementById(id);

  const stateEyebrow = $("stateEyebrow");
  const statusBadge = $("statusBadge");
  const statusText = $("statusText");
  const currentStage = $("currentStage");
  const currentBlock = $("currentBlock");
  const currentNumber = $("currentNumber");
  const teamName = $("teamName");
  const teamMeta = $("teamMeta");

  const reservePanel = $("reservePanel");
  const reserveLabel = $("reserveLabel");
  const reserveCount = $("reserveCount");
  const reserveList = $("reserveList");

  const myTeamBar = $("myTeamBar");
  const myTeamTitle = $("myTeamTitle");
  const myTeamEta = $("myTeamEta");
  const myTeamClear = $("myTeamClear");

  const teamGrid = $("teamGrid");
  const teamPanelTip = $("teamPanelTip");
  const teamsToggle = $("teamsToggle");
  const teamsToggleLabel = $("teamsToggleLabel");
  const teamsToggleAction = $("teamsToggleAction");
  const teamListPanel = $("teamListPanel");

  const livePill = $("livePill");
  const syncLabel = $("syncLabel");
  const adminBtn = $("adminBtn");
  const adminBtnLabel = $("adminBtnLabel");

  const loginModal = $("loginModal");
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
  let lastFocused = null;
  let eventSource = null;
  let everConnected = false;
  let submitBusy = false;
  let loggingOut = false;
  let toastTimer = 0;

  // Non-blocking latest-wins optimistic sync queue
  let editSeq = 0;
  let pendingSyncPatch = null;
  let syncInFlight = false;
  let failedTarget = null;
  let lastSignedTimestamp = 0;

  // Contestant "我的队伍" pin
  let myTeamOrder = readMyTeam();

  // Active WAAPI animations for clean interruption
  let activeAnimations = [];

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

  // Resolves once the boot probe has decided between API mode and static MQTT mode.
  let markModeReady;
  const modeReady = new Promise((resolve) => {
    markModeReady = resolve;
  });

  const pad = (value) => String(value).padStart(2, "0");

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

  // ---------- Build static pieces ----------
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
    code.textContent = `队伍编号 ${team.code}`;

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
    teamListPanel.inert = !open;
    teamsToggleAction.textContent = open ? "收起" : "查看全部顺序";
  });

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

  function setConnection(mode) {
    livePill.dataset.conn = mode;
    if (mode === "live") {
      syncLabel.textContent = "实时同步";
    } else if (mode === "offline") {
      syncLabel.textContent = "等待连接";
    } else {
      syncLabel.textContent = everConnected ? "重连中…" : "连接中…";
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
      if (targetState.status === "break") return { text: "休息后继续", tone: "soon" };
      return { text: "即将首组上场", tone: "soon" };
    }
    if (diff === 1) return { text: "即将上场 · 下一组就是你", tone: "soon" };
    if (diff === 2) return { text: "距你还有 2 组 · 预备候场", tone: "soon" };
    return { text: `距你还有 ${diff} 组`, tone: "wait" };
  }

  function renderMyTeamBar() {
    if (!myTeamOrder || myTeamOrder < 1 || myTeamOrder > TOTAL) {
      myTeamBar.hidden = true;
      myTeamBar.classList.remove("is-soon", "is-now", "is-done");
      return;
    }
    const mine = teams[myTeamOrder - 1];
    const info = computeMyTeamStatus(myTeamOrder, state);
    myTeamBar.hidden = false;
    myTeamBar.classList.toggle("is-soon", info.tone === "soon");
    myTeamBar.classList.toggle("is-now", info.tone === "now");
    myTeamBar.classList.toggle("is-done", info.tone === "done");
    myTeamTitle.textContent = `第 ${pad(myTeamOrder)} 组 · ${mine.name}`;
    myTeamEta.textContent = info.text;
  }

  function maybeNotifyMyTeam(prev, next) {
    if (authenticated || !myTeamOrder || myTeamOrder < 1 || myTeamOrder > TOTAL) return;
    const prevDiff = myTeamOrder - prev.current;
    const nextDiff = myTeamOrder - next.current;
    const enteredNow =
      nextDiff === 0 &&
      next.status === "ongoing" &&
      (prevDiff !== 0 || prev.status !== "ongoing");
    const enteredSoon =
      next.status !== "finished" &&
      (nextDiff === 1 || nextDiff === 2) &&
      (prevDiff > 2 || prev.status === "finished");

    if (!enteredNow && !enteredSoon) return;
    try {
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate([120, 60, 120]);
      }
    } catch {
      // Vibration may be blocked.
    }
    if (enteredNow) {
      showToast(`轮到第 ${pad(myTeamOrder)} 组上场答辩！`);
    } else {
      showToast(`第 ${pad(myTeamOrder)} 组即将上场，请做好候场准备`);
    }
  }

  // ---------- Directional Cross-Glide Animation ----------
  function clearActiveAnimations() {
    for (const anim of activeAnimations) {
      try {
        anim.cancel();
      } catch {
        // Already finished/cancelled.
      }
    }
    activeAnimations = [];
    if (currentStage) {
      currentStage.querySelectorAll(".current-ghost").forEach((node) => node.remove());
    }
  }

  function stripIds(root) {
    root.removeAttribute("id");
    root.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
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
    const groupChanged = normalized.current !== prev.current || prevFinished !== nextFinished;
    const statusChanged = normalized.status !== prev.status;

    state = normalized;

    const animate = options.animate !== false && !prefersReducedMotion() && typeof currentBlock.animate === "function";

    if (animate && groupChanged) {
      let dir = 1;
      if (normalized.current < prev.current || (prevFinished && !nextFinished)) {
        dir = -1;
      } else if (normalized.current > prev.current || (!prevFinished && nextFinished)) {
        dir = 1;
      }

      clearActiveAnimations();

      const ghost = currentBlock.cloneNode(true);
      stripIds(ghost);
      ghost.classList.add("current-ghost");
      ghost.setAttribute("aria-hidden", "true");
      currentStage.appendChild(ghost);

      renderState();

      const ghostAnim = ghost.animate(
        [
          { opacity: 1, transform: "translateY(0) scale(1)" },
          { opacity: 0, transform: `translateY(${dir * -14}px) scale(0.985)` }
        ],
        { duration: 165, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
      );
      const cleanupGhost = () => ghost.remove();
      ghostAnim.onfinish = cleanupGhost;
      ghostAnim.oncancel = cleanupGhost;
      activeAnimations.push(ghostAnim);

      const enterAnim = currentBlock.animate(
        [
          { opacity: 0, transform: `translateY(${dir * 16}px)` },
          { opacity: 1, transform: "translateY(0)" }
        ],
        { duration: 270, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" }
      );
      activeAnimations.push(enterAnim);

      const reserveItems = Array.from(reserveList.querySelectorAll(".reserve-row, .reserve-empty"));
      reserveItems.forEach((item, idx) => {
        const anim = item.animate(
          [
            { opacity: 0, transform: `translateY(${dir * 12}px)` },
            { opacity: 1, transform: "translateY(0)" }
          ],
          {
            duration: 240,
            delay: idx * 35,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "backwards"
          }
        );
        activeAnimations.push(anim);
      });
    } else if (animate && !groupChanged && statusChanged) {
      clearActiveAnimations();
      renderState();
      if (typeof statusBadge.animate === "function") {
        const badgeAnim = statusBadge.animate(
          [
            { transform: "scale(0.94)" },
            { transform: "scale(1)" }
          ],
          { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        activeAnimations.push(badgeAnim);
      }
    } else {
      clearActiveAnimations();
      renderState();
    }

    if (options.animate !== false && (groupChanged || statusChanged)) {
      maybeNotifyMyTeam(prev, normalized);
    }

    if (authenticated) updateDockControls();
  }

  function renderTeamMeta(team) {
    teamMeta.replaceChildren();
    const parts = [
      `队长 ${team.leader}`,
      `队伍编号 ${team.code ?? "—"}`,
      `抽签 ${team.draw ?? "—"}`
    ];
    parts.forEach((text) => {
      const chip = document.createElement("span");
      chip.className = "meta-chip";
      chip.textContent = text;
      teamMeta.appendChild(chip);
    });
  }

  function renderState() {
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
    currentNumber.textContent = pad(displayNumber);
    teamName.textContent = team.name;
    renderTeamMeta(team);
    document.title = `第 ${pad(displayNumber)} 组 · ${team.name} | 第七届光立方大赛`;

    // 预备队伍：始终是当前组之后的两个组，两支都标为“即将开始”。
    const reserveIndexes = [];
    if (!isFinished) {
      if (idx + 1 < TOTAL) reserveIndexes.push(idx + 1);
      if (idx + 2 < TOTAL) reserveIndexes.push(idx + 2);
    }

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
        const row = document.createElement("div");
        row.className = "reserve-row";

        const number = document.createElement("span");
        number.className = "reserve-number";
        number.textContent = pad(i + 1);

        const info = document.createElement("div");
        info.className = "reserve-info";
        const name = document.createElement("strong");
        name.textContent = nextTeam.name;
        const details = document.createElement("span");
        details.textContent = `队长 ${nextTeam.leader} · 队伍编号 ${nextTeam.code ?? "—"}`;
        info.append(name, details);

        const tag = document.createElement("span");
        tag.className = slotIdx === 0 ? "reserve-tag is-next-up" : "reserve-tag";
        tag.textContent = slotIdx === 0 ? "下一组" : "预备";

        row.append(number, info, tag);
        reserveList.appendChild(row);
      });
    }

    teams.forEach((_, i) => {
      const entry = cardEls[i];
      entry.card.classList.remove("is-done", "is-current", "is-next", "is-upcoming");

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
      } else if (reserveIndexes.includes(i)) {
        cardState = "next";
        label = "即将开始";
      }

      entry.card.classList.add(`is-${cardState}`);
      entry.stateLabel.textContent = label;

      if (i === displayIndex) entry.card.setAttribute("aria-current", "step");
      else entry.card.removeAttribute("aria-current");
    });

    updateTeamCardsMineState();
    renderMyTeamBar();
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
    if (nextBtnLabel) nextBtnLabel.textContent = isFinished ? "已结束" : nextFinishes ? "结束" : "下一组";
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
        void adminDock.offsetWidth;
      }
      adminDock.classList.add("is-open");
    } else if (!adminDock.hidden) {
      adminDock.classList.remove("is-open");
      dockHideTimer = window.setTimeout(() => {
        if (!authenticated) adminDock.hidden = true;
      }, 260);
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

    const optimistic = { current, status, updatedAt: state.updatedAt };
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
              }
            }
            updatedAny = true;
          }
          failedTarget = null;
        } catch (error) {
          if (pendingSyncPatch) {
            // A newer click arrived while this request failed; let the loop send the latest target.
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
        setDockSync("synced", "已同步");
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
      patchState({ status: "finished" });
      return;
    }
    // Stepping to the next group starts it immediately; no extra "答辩中" click needed.
    patchState({ current: state.current + 1, status: "ongoing" });
  }

  function setStatus(nextStatus) {
    if (!authenticated || !STATUS[nextStatus] || nextStatus === state.status) return;
    patchState({ status: nextStatus });
  }

  async function logout() {
    if (loggingOut) return;
    loggingOut = true;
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
  function openModal(mode) {
    window.clearTimeout(modalHideTimer);
    modalMode = mode === "setup" || !configured ? "setup" : "login";
    lastFocused = document.activeElement;

    loginModal.hidden = false;
    loginModal.classList.remove("is-open");
    void loginModal.offsetWidth;
    loginModal.classList.add("is-open");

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
    }, 80);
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
    }, 240);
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
        setupPassword.focus();
        return;
      }
      if (password !== setupConfirm.value) {
        formError.textContent = "两次输入的密码不一致";
        setupConfirm.focus();
        return;
      }
      endpoint = "/api/admin/setup";
    } else {
      password = loginPassword.value;
      if (!password) {
        formError.textContent = "请输入管理员密码";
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
  livePill.addEventListener("click", () => {
    if (staticMode) {
      if (!staticClient || !staticClient.connected) {
        connectStaticMqtt();
        showToast("正在重新连接实时通道…");
      } else {
        staticRequestSync(true);
        showToast("已检查最新进度");
      }
    } else {
      refreshState();
      showToast("已刷新最新进度");
    }
  });

  dockSync.addEventListener("click", () => {
    if (dockSync.classList.contains("is-error") && failedTarget && authenticated) {
      patchState(failedTarget);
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

    if (!authenticated) return;
    if (keyEvent.defaultPrevented || keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.shiftKey) return;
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

      // Fast path: exact signature match suppresses redundant hello replies with zero crypto cost.
      if (latestSignedMessage && message.sig === latestSignedMessage.sig) {
        lastStateSeenAt = Date.now();
        return;
      }

      const incomingTs = Date.parse(message.state.updatedAt);
      const currentTs = latestSignedMessage ? Date.parse(latestSignedMessage.state.updatedAt) : 0;

      if (Number.isFinite(incomingTs) && Number.isFinite(currentTs) && currentTs > 0) {
        if (incomingTs < currentTs) return;
        if (incomingTs === currentTs) {
          verifySignedMessage(message)
            .then((ok) => {
              if (ok) lastStateSeenAt = Date.now();
            })
            .catch(() => {});
          return;
        }
      }

      acceptStaticMessage(message, true).catch(() => {});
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
        script.src = "./js/vendor/mqtt.min.js?v=11";
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(Boolean(window.mqtt && window.mqtt.connect));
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
      client.subscribe([stateTopic, helloTopic], { qos: 0 }, (error) => {
        if (staticClient !== client) return;
        if (error) {
          setConnection("connecting");
          return;
        }
        everConnected = true;
        setConnection("live");
        staticRequestSync(true);
      });
    });

    client.on("message", (topic, payload) => {
      if (staticClient !== client) return;
      handleStaticMessage(topic, payload);
    });

    const markReconnecting = () => {
      if (staticClient === client) setConnection("connecting");
    };
    client.on("reconnect", markReconnecting);
    client.on("close", markReconnecting);
    client.on("error", markReconnecting);
  }

  function loadStaticConfigScript() {
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = `./js/static-config.js?v=11&retry=${Date.now()}`;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(staticConfigValid());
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
    if (eventSource) eventSource.close();
    setConnection("connecting");

    const source = new EventSource(apiEndpoint("/api/stream"));
    eventSource = source;

    source.addEventListener("open", () => {
      if (eventSource !== source) return;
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
      setConnection("connecting");
      if (source.readyState === EventSource.CLOSED) {
        window.setTimeout(() => {
          if (eventSource === source) connectStream();
        }, 4000);
      }
    };
  }

  async function refreshState() {
    if (staticMode) return;
    try {
      const data = await api("/api/state");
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
      const forceStatic =
        window.location.hostname.endsWith(".github.io") ||
        new URLSearchParams(window.location.search).get("mode") === "static";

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
        configured = Boolean(backendData.configured);
        confirmedState = { ...backendData.state };
        applyState(backendData.state, { animate: false });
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
  renderState();
  applyAdminUI();
  setConnection("connecting");
  loadInitial();

  window.setInterval(() => {
    if (!staticMode) refreshState();
  }, 30_000);

  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("is-page-hidden", document.hidden);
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

  window.addEventListener("online", () => {
    if (staticMode) staticRequestSync(true);
    else refreshState();
  });
})();
