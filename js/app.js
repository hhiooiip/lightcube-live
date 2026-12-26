(() => {
  "use strict";

  const event = window.LIGHTCUBE_EVENT;
  if (!event || !Array.isArray(event.teams) || !event.teams.length) return;

  const teams = event.teams;
  const TOTAL = teams.length;

  const STATUS = {
    upcoming: {
      eyebrow: "决赛即将开始",
      badge: "即将开始",
      groupLabel: "即将开始"
    },
    ongoing: {
      eyebrow: "当前进行",
      badge: "答辩进行中",
      groupLabel: "当前组别"
    },
    break: {
      eyebrow: "中场休息",
      badge: "中场休息",
      groupLabel: "稍后继续"
    },
    finished: {
      eyebrow: "决赛已结束",
      badge: "已结束",
      groupLabel: "最后一组"
    }
  };

  const $ = (id) => document.getElementById(id);

  const boardEl = document.querySelector(".board");
  const heroCopy = $("heroCopy");
  const stateEyebrow = $("stateEyebrow");
  const statusBadge = $("statusBadge");
  const statusText = $("statusText");
  const groupLabel = $("groupLabel");
  const currentNumber = $("currentNumber");
  const teamName = $("teamName");
  const teamMeta = $("teamMeta");

  const reservePanel = $("reservePanel");
  const reserveLabel = $("reserveLabel");
  const reserveCount = $("reserveCount");
  const reserveList = $("reserveList");

  const teamGrid = $("teamGrid");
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
  let configured = true;
  let authenticated = false;
  let busy = false;
  let modalMode = "login";
  let modalHideTimer = 0;
  let lastFocused = null;
  let eventSource = null;
  let everConnected = false;
  let submitBusy = false;
  let loggingOut = false;
  let toastTimer = 0;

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
  let lastValidStateAt = 0;
  let mqttLibraryPromise = null;
  let activeViewTransition = null;

  // Resolves once the backend probe has decided between API mode and static MQTT mode.
  let modeReady;
  let markModeReady;
  modeReady = new Promise((resolve) => {
    markModeReady = resolve;
  });

  const pad = (value) => String(value).padStart(2, "0");

  // ---------- Build static pieces ----------
  const cardEls = teams.map((team, index) => {
    const card = document.createElement("article");
    card.className = "team-card is-upcoming";
    card.dataset.index = String(index);

    const order = document.createElement("div");
    order.className = "team-order";
    order.setAttribute("aria-hidden", "true");
    order.textContent = pad(index + 1);

    const info = document.createElement("div");
    info.className = "team-info";

    const name = document.createElement("h3");
    name.textContent = team.name;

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
    info.append(name, meta);

    const stateWrap = document.createElement("div");
    stateWrap.className = "team-state";
    const dot = document.createElement("i");
    dot.setAttribute("aria-hidden", "true");
    const stateLabel = document.createElement("span");
    stateLabel.textContent = "待答辩";
    stateWrap.append(dot, stateLabel);

    card.append(order, info, stateWrap);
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
    teamListPanel.hidden = !open;
    teamsToggleAction.textContent = open ? "收起" : "查看全部顺序";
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
    } catch {
      const error = new Error("网络连接失败，请检查网络后重试");
      error.network = true;
      throw error;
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

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    const now = new Date();
    const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    if (date.toDateString() === now.toDateString()) return hm;
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`;
  }

  function setConnection(mode) {
    livePill.dataset.conn = mode;
    if (mode === "live") {
      syncLabel.textContent = "实时同步";
    } else if (mode === "offline") {
      syncLabel.textContent = "等待连接";
    } else {
      syncLabel.textContent = everConnected ? "重新连接中…" : "连接中…";
    }
  }

  // ---------- Rendering ----------
  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  // Fallback entrance for browsers without View Transitions.
  function animateBoard() {
    if (!boardEl) return;
    boardEl.classList.remove("is-swapping");
    void boardEl.offsetWidth;
    boardEl.classList.add("is-swapping");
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

    const changed = normalized.current !== state.current || normalized.status !== state.status;
    state = normalized;

    const animate = changed && options.animate !== false;
    const useViewTransition =
      animate &&
      !prefersReducedMotion() &&
      typeof document.startViewTransition === "function";

    if (useViewTransition) {
      try {
        if (activeViewTransition && typeof activeViewTransition.skipTransition === "function") {
          activeViewTransition.skipTransition();
        }
        const transition = document.startViewTransition(() => {
          renderState();
        });
        activeViewTransition = transition;
        transition.finished
          .catch(() => {})
          .finally(() => {
            if (activeViewTransition === transition) activeViewTransition = null;
          });
        return;
      } catch {
        // Fall back to the CSS entrance animation if View Transitions are unavailable.
      }
    }

    renderState();
    if (animate) animateBoard();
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
    stateEyebrow.textContent = meta.eyebrow;
    statusBadge.dataset.status = status;
    statusText.textContent = meta.badge;
    groupLabel.textContent = meta.groupLabel;
    currentNumber.textContent = pad(displayNumber);
    teamName.textContent = team.name;
    teamMeta.textContent = `队长 ${team.leader} · 队伍编号 ${team.code ?? "—"} · 抽签 ${team.draw ?? "—"}`;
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
      reserveIndexes.forEach((i) => {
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
        row.append(number, info);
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
  }

  // ---------- Admin controls ----------
  function updateDockControls() {
    statusButtons.forEach((btn) => {
      const active = btn.dataset.status === state.status;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.disabled = busy;
    });

    if (groupSelect.value !== String(state.current)) groupSelect.value = String(state.current);
    groupSelect.disabled = busy;

    const prevDisabled = busy || (state.status !== "finished" && state.current <= 1);
    prevBtn.disabled = prevDisabled;
    prevBtn.title = state.status === "finished" ? "回到最后一组并继续答辩" : "切换到上一组";

    const isFinished = state.status === "finished";
    const nextFinishes = state.current >= TOTAL && !isFinished;
    nextBtn.disabled = busy || isFinished;
    if (nextBtnLabel) nextBtnLabel.textContent = isFinished ? "已结束" : nextFinishes ? "结束" : "下一组";
    nextBtn.setAttribute("aria-label", isFinished ? "已结束" : nextFinishes ? "结束决赛" : "切换到下一组");
    nextBtn.title = isFinished ? "决赛已结束" : nextFinishes ? "完成最后一组并结束决赛" : "切换到下一组（自动设为答辩中）";
  }

  function applyAdminUI() {
    document.body.classList.toggle("admin-mode", authenticated);
    adminDock.hidden = !authenticated;
    adminBtn.classList.toggle("is-admin", authenticated);
    adminBtnLabel.textContent = authenticated ? "退出管理" : "管理员登录";
    adminBtn.setAttribute("aria-label", authenticated ? "退出管理员模式" : "管理员登录");
    if (authenticated) updateDockControls();
  }

  async function patchState(patch) {
    if (busy || !authenticated) return;

    busy = true;
    dockSync.classList.remove("is-error");
    dockSync.classList.add("is-saving");
    dockSync.textContent = "同步中…";
    updateDockControls();

    try {
      if (staticMode) {
        await commitStaticState(patch);
      } else {
        const data = await api("/api/state", {
          method: "PATCH",
          body: JSON.stringify(patch)
        });
        if (data.state) applyState(data.state, { animate: true });
      }
      dockSync.classList.remove("is-saving");
      dockSync.textContent = "已同步";
      showToast("进度已更新");
    } catch (error) {
      dockSync.classList.remove("is-saving");
      if (!staticMode && error.status === 401) {
        authenticated = false;
        applyAdminUI();
        openModal("login");
        showToast("登录已失效，请重新登录", "error");
      } else {
        dockSync.classList.add("is-error");
        dockSync.textContent = "同步失败";
        showToast(error.message || "同步失败，请重试", "error");
      }
    } finally {
      busy = false;
      updateDockControls();
    }
  }

  function goPrev() {
    if (busy || !authenticated) return;
    if (state.status === "finished") {
      patchState({ status: "ongoing" });
      return;
    }
    if (state.current <= 1) return;
    patchState({ current: state.current - 1, status: "ongoing" });
  }

  function goNext() {
    if (busy || !authenticated || state.status === "finished") return;
    if (state.current >= TOTAL) {
      patchState({ status: "finished" });
      return;
    }
    // Stepping to the next group starts it immediately; no extra "答辩中" click needed.
    patchState({ current: state.current + 1, status: "ongoing" });
  }

  function setStatus(nextStatus) {
    if (busy || !authenticated || !STATUS[nextStatus] || nextStatus === state.status) return;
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
    staticPrivateKey = null;
    authenticated = false;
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
      // If the page was just opened, let the backend probe finish before choosing API vs static login.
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
    // Picking a group in the dropdown also starts it right away.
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
    latestSignedMessage = normalized;
    lastValidStateAt = Date.now();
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
    } catch {
      staticPrivateKey = null;
      throw new Error("密码不正确，请重新输入");
    }
  }

  async function commitStaticState(patch) {
    if (!staticPrivateKey) throw new Error("请先登录管理员");
    if (!staticClient || !staticClient.connected) throw new Error("实时通道尚未连接，请稍后重试");

    const current = patch.current !== undefined ? Number(patch.current) : state.current;
    const status = patch.status !== undefined ? patch.status : state.status;
    if (!Number.isInteger(current) || current < 1 || current > TOTAL) {
      throw new Error(`当前组别必须在 1 到 ${TOTAL} 之间`);
    }
    if (!STATUS[status]) throw new Error("现场状态不正确");

    const nextState = { current, status, updatedAt: new Date().toISOString() };
    const signature = await window.crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      staticPrivateKey,
      new TextEncoder().encode(canonicalState(nextState))
    );
    const message = { v: 1, state: nextState, sig: toBase64Url(new Uint8Array(signature)) };
    const previousMessage = latestSignedMessage;
    const previousValidAt = lastValidStateAt;

    // Optimistic UI: switch immediately, then publish; roll back only if publishing fails.
    latestSignedMessage = message;
    lastValidStateAt = Date.now();
    saveStaticCache(message);
    applyState(nextState, { animate: true });

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error("同步超时，请重试"));
        }, 4000);
        staticClient.publish(stateTopic, JSON.stringify(message), { qos: 1, retain: false }, (error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (error) reject(new Error("同步失败，请检查网络后重试"));
          else resolve();
        });
      });
    } catch (error) {
      if (state.updatedAt === nextState.updatedAt && previousMessage) {
        latestSignedMessage = previousMessage;
        lastValidStateAt = previousValidAt;
        saveStaticCache(previousMessage);
        applyState(previousMessage.state, { animate: true });
      }
      throw error;
    }

    return nextState;
  }

  function staticRequestSync() {
    if (!staticMode || !staticClient || !staticClient.connected) return;
    staticClient.publish(
      helloTopic,
      JSON.stringify({ type: "hello", from: staticClientId, ts: Date.now() }),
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
      const incomingTs = Date.parse(message.state.updatedAt);
      const currentTs = latestSignedMessage ? Date.parse(latestSignedMessage.state.updatedAt) : 0;
      if (Number.isFinite(incomingTs) && Number.isFinite(currentTs) && currentTs > 0 && incomingTs <= currentTs) {
        return;
      }
      acceptStaticMessage(message, true).catch(() => {});
      return;
    }

    if (topic === helloTopic) {
      if (!message || message.type !== "hello" || message.from === staticClientId) return;
      const receivedAt = Date.now();
      const isAdmin = Boolean(staticPrivateKey && authenticated);
      const delay = isAdmin ? 50 + Math.random() * 90 : 650 + Math.random() * 550;
      window.setTimeout(() => {
        if (!staticClient || !staticClient.connected) return;
        if (lastValidStateAt >= receivedAt) return;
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
        script.src = "./js/vendor/mqtt.min.js?v=10";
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
    // mqtt.min.js is loaded on demand so the page and admin login stay usable while it downloads.
    if (!(await loadMqttLibrary())) {
      setConnection("offline");
      return;
    }
    if (!staticMode || !staticConfig) return;

    if (staticClient) {
      try {
        staticClient.end(true);
      } catch {
        // already closed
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
        reconnectPeriod: 4000,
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
        // Ask the admin (or any viewer holding the signed state) for the latest progress.
        staticRequestSync();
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
      script.src = `./js/static-config.js?v=10&retry=${Date.now()}`;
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
    // Defensive retry: if the deferred config script was dropped on a slow network, fetch it once more.
    if (!staticConfigValid()) await loadStaticConfigScript();
    staticConfig = staticConfigValid() ? window.LIGHTCUBE_STATIC : null;
    if (!staticConfig) {
      setConnection("offline");
      return;
    }

    stateTopic = `lightcube/${staticConfig.channel}/state`;
    helloTopic = `lightcube/${staticConfig.channel}/hello`;
    configured = true;
    authenticated = false;

    // Embedded initial signed state gives an instant first paint.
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
        applyState(JSON.parse(message.data), { animate: true });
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
      applyState(data.state, { animate: true });
      configured = Boolean(data.configured);
    } catch {
      // Keep showing the last known state; SSE or the next poll will recover.
    }
  }

  async function loadInitial() {
    try {
      // Probe the same-origin backend first; GitHub Pages has none, so it falls back to static MQTT mode.
      let backendData = null;
      try {
        const probe = await fetch(apiEndpoint("/api/state"), {
          credentials: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" }
        });
        const contentType = probe.headers.get("content-type") || "";
        if (probe.ok && contentType.includes("application/json")) {
          const data = await probe.json();
          if (data && data.state) backendData = data;
        }
      } catch {
        backendData = null;
      }

      if (!backendData) {
        await enterStaticMode();
        return;
      }

      try {
        configured = Boolean(backendData.configured);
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

  function refreshNow() {
    if (staticMode) staticRequestSync();
    else refreshState();
  }

  // ---------- Boot ----------
  renderState();
  applyAdminUI();
  setConnection("connecting");
  loadInitial();

  window.setInterval(refreshNow, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshNow();
  });
  window.addEventListener("online", refreshNow);
})();
