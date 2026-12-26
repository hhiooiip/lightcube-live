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
      groupLabel: "首组登场",
      teamLabel: "即将登场"
    },
    ongoing: {
      eyebrow: "当前进行",
      badge: "答辩进行中",
      groupLabel: "当前组别",
      teamLabel: "现在进行"
    },
    break: {
      eyebrow: "中场休息",
      badge: "中场休息",
      groupLabel: "稍后继续",
      teamLabel: "稍后登场"
    },
    finished: {
      eyebrow: "决赛圆满结束",
      badge: "已结束",
      groupLabel: "最后一组",
      teamLabel: "压轴队伍"
    }
  };

  const $ = (id) => document.getElementById(id);

  const heroCopy = $("heroCopy");
  const stateEyebrow = $("stateEyebrow");
  const statusBadge = $("statusBadge");
  const statusText = $("statusText");
  const groupLabel = $("groupLabel");
  const teamLabel = $("teamLabel");
  const currentNumber = $("currentNumber");
  const teamName = $("teamName");
  const teamCode = $("teamCode");
  const drawNo = $("drawNo");
  const leader = $("leader");
  const doneCountEl = $("doneCount");
  const totalCountEl = $("totalCount");
  const footDone = $("footDone");
  const footRemain = $("footRemain");
  const progressPercent = $("progressPercent");
  const progressSegments = $("progressSegments");
  const lastUpdated = $("lastUpdated");

  const nextCard = $("nextCard");
  const nextIndexLabel = $("nextIndexLabel");
  const nextIndexNumber = $("nextIndexNumber");
  const nextKicker = $("nextKicker");
  const nextName = $("nextName");
  const nextMeta = $("nextMeta");
  const nextArrow = $("nextArrow");

  const statProgressNum = $("statProgressNum");
  const statViewers = $("statViewers");

  const teamGrid = $("teamGrid");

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
  const groupSelect = $("groupSelect");

  const toastEl = $("toast");

  let state = { current: 1, status: "upcoming", updatedAt: null };
  let configured = true;
  let authenticated = false;
  let viewers = 0;
  let busy = false;
  let modalMode = "login";
  let modalHideTimer = 0;
  let lastFocused = null;
  let eventSource = null;
  let everConnected = false;
  let submitBusy = false;
  let loggingOut = false;
  let toastTimer = 0;

  const pad = (value) => String(value).padStart(2, "0");

  // ---------- Build static pieces ----------
  const segEls = [];
  for (let i = 0; i < TOTAL; i += 1) {
    const seg = document.createElement("span");
    seg.className = "seg";
    progressSegments.appendChild(seg);
    segEls.push(seg);
  }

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

  totalCountEl.textContent = String(TOTAL);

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

  async function api(path, options = {}) {
    const { headers, ...rest } = options;
    let response;
    try {
      response = await fetch(path, {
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
  function animateHero() {
    heroCopy.classList.remove("is-swapping");
    void heroCopy.offsetWidth;
    heroCopy.classList.add("is-swapping");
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

    renderState();
    if (changed && options.animate !== false) animateHero();
  }

  function renderState() {
    const status = state.status;
    const meta = STATUS[status];
    const idx = Math.min(TOTAL - 1, Math.max(0, state.current - 1));
    const isFinished = status === "finished";
    const displayIndex = isFinished ? TOTAL - 1 : idx;
    const displayNumber = isFinished ? TOTAL : state.current;
    const team = teams[displayIndex];

    let doneCount = 0;
    if (isFinished) doneCount = TOTAL;
    else if (status === "upcoming") doneCount = 0;
    else doneCount = idx;

    const percent = Math.round((doneCount / TOTAL) * 100);

    document.body.dataset.status = status;
    stateEyebrow.textContent = meta.eyebrow;
    statusBadge.dataset.status = status;
    statusText.textContent = meta.badge;
    groupLabel.textContent = meta.groupLabel;
    teamLabel.textContent = meta.teamLabel;
    currentNumber.textContent = pad(displayNumber);
    teamName.textContent = team.name;
    teamCode.textContent = team.code || "—";
    drawNo.textContent = team.draw !== undefined ? String(team.draw) : "—";
    leader.textContent = team.leader;

    doneCountEl.textContent = String(doneCount);
    footDone.textContent = String(doneCount);
    footRemain.textContent = String(TOTAL - doneCount);
    progressPercent.textContent = `${percent}%`;
    statProgressNum.textContent = pad(displayNumber);
    lastUpdated.textContent = `最近同步 ${formatTime(state.updatedAt)}`;
    document.title = `第 ${pad(displayNumber)} 组 · ${team.name} | 第七届光立方大赛`;

    segEls.forEach((seg, i) => {
      seg.classList.toggle("is-done", i < doneCount);
      const isCurrent = !isFinished && i === idx;
      seg.classList.toggle("is-current", isCurrent);
    });

    // Next up card + team list states
    let nextIndex = null;
    if (!isFinished) {
      if (status === "ongoing") {
        nextIndex = idx + 1 < TOTAL ? idx + 1 : null;
      } else {
        nextIndex = idx;
      }
    }

    nextCard.classList.toggle("is-finished", isFinished);
    nextArrow.hidden = isFinished || nextIndex === null;

    if (isFinished) {
      nextIndexLabel.textContent = "FINISHED";
      nextIndexNumber.textContent = "✓";
      nextIndexNumber.classList.add("is-word");
      nextKicker.textContent = "全部完成";
      nextName.textContent = `${TOTAL} 支队伍已完成答辩`;
      nextMeta.textContent = "感谢每一束光，第七届光立方大赛决赛圆满结束";
    } else if (nextIndex === null) {
      nextIndexLabel.textContent = "LAST GROUP";
      nextIndexNumber.textContent = pad(TOTAL);
      nextIndexNumber.classList.remove("is-word");
      nextKicker.textContent = "压轴进行中";
      nextName.textContent = team.name;
      nextMeta.textContent = "本组为最后一组，全部答辩即将结束";
    } else {
      const nextTeam = teams[nextIndex];
      nextIndexLabel.textContent = "UP NEXT";
      nextIndexNumber.textContent = pad(nextIndex + 1);
      nextIndexNumber.classList.remove("is-word");
      if (status === "break") {
        nextKicker.textContent = nextIndex === idx ? "休息结束后继续" : "接下来";
      } else if (status === "upcoming") {
        nextKicker.textContent = "即将登场";
      } else {
        nextKicker.textContent = "接下来";
      }
      nextName.textContent = nextTeam.name;
      nextMeta.textContent = `队伍编号 ${nextTeam.code} · 队长 ${nextTeam.leader}`;
    }

    const nextListIndex =
      status === "ongoing" && idx + 1 < TOTAL ? idx + 1 : (status === "upcoming" || status === "break") ? idx : -1;

    teams.forEach((_, i) => {
      let cardState = "upcoming";
      if (isFinished || i < idx) cardState = "done";
      else if (i === idx) cardState = status === "ongoing" ? "current" : "next";
      else if (i === nextListIndex) cardState = "next";

      const entry = cardEls[i];
      entry.card.classList.remove("is-done", "is-current", "is-next", "is-upcoming");
      entry.card.classList.add(`is-${cardState}`);

      let label = "待答辩";
      if (cardState === "done") label = "已完成";
      else if (cardState === "current") label = "进行中";
      else if (cardState === "next") {
        if (status === "upcoming") label = "即将开始";
        else if (status === "break") label = i === idx ? "休息后继续" : "待答辩";
        else label = "下一组";
      }
      entry.stateLabel.textContent = label;

      if (i === displayIndex) entry.card.setAttribute("aria-current", "step");
      else entry.card.removeAttribute("aria-current");
    });
  }

  function renderPresence() {
    statViewers.textContent = viewers > 0 ? String(viewers) : "—";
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

    nextBtn.disabled = busy || state.status === "finished";
    nextBtn.title = state.current >= TOTAL ? "完成最后一组并结束决赛" : "切换到下一组";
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
      const data = await api("/api/state", {
        method: "PATCH",
        body: JSON.stringify(patch)
      });
      if (data.state) applyState(data.state, { animate: true });
      dockSync.classList.remove("is-saving");
      dockSync.textContent = "已同步";
      showToast("进度已同步给所有观众");
    } catch (error) {
      dockSync.classList.remove("is-saving");
      if (error.status === 401) {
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
    patchState({ current: state.current - 1 });
  }

  function goNext() {
    if (busy || !authenticated || state.status === "finished") return;
    if (state.current >= TOTAL) {
      patchState({ status: "finished" });
      return;
    }
    patchState({ current: state.current + 1 });
  }

  function setStatus(nextStatus) {
    if (busy || !authenticated || !STATUS[nextStatus] || nextStatus === state.status) return;
    patchState({ status: nextStatus });
  }

  async function logout() {
    if (loggingOut) return;
    loggingOut = true;
    try {
      await api("/api/admin/logout", { method: "POST" });
    } catch {
      // Logging out locally is still the right move if the request fails.
    }
    loggingOut = false;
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
      modalSub.textContent = "登录后可手动切换当前答辩组别与现场状态，所有观众页面会立即同步。";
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
      await api(endpoint, {
        method: "POST",
        body: JSON.stringify({ password })
      });
      configured = true;
      authenticated = true;
      closeModal();
      applyAdminUI();
      showToast(modalMode === "setup" ? "管理员密码已设置，已进入管理模式" : "已进入管理员模式");
    } catch (error) {
      if (error.code === "SETUP_REQUIRED") {
        configured = false;
        openModal("setup");
        return;
      }
      if (error.code === "ALREADY_CONFIGURED") {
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
    const patch = { current };
    if (state.status === "finished") patch.status = "ongoing";
    patchState(patch);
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
  function connectStream() {
    if (!("EventSource" in window)) {
      setConnection("offline");
      return;
    }
    if (eventSource) eventSource.close();
    setConnection("connecting");

    const source = new EventSource("/api/stream");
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

    source.addEventListener("presence", (message) => {
      if (eventSource !== source) return;
      try {
        const data = JSON.parse(message.data);
        viewers = Math.max(0, Number(data.viewers) || 0);
        renderPresence();
      } catch {
        // Ignore malformed frames.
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
    try {
      const data = await api("/api/state");
      applyState(data.state, { animate: true });
      if (typeof data.viewers === "number") {
        viewers = Math.max(0, data.viewers);
        renderPresence();
      }
      configured = Boolean(data.configured);
    } catch {
      // Keep showing the last known state; SSE or the next poll will recover.
    }
  }

  async function loadInitial() {
    try {
      const data = await api("/api/state");
      configured = Boolean(data.configured);
      viewers = Math.max(0, Number(data.viewers) || 0);
      applyState(data.state, { animate: false });
      renderPresence();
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
  }

  // ---------- Boot ----------
  renderState();
  renderPresence();
  applyAdminUI();
  setConnection("connecting");
  loadInitial();

  window.setInterval(refreshState, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshState();
  });
  window.addEventListener("online", refreshState);
})();
