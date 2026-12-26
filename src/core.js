import {
  SESSION_TTL_MS,
  TEAM_COUNT,
  clearSessionCookie,
  defaultState,
  extractSessionToken,
  isSecureRequest,
  makeAdminRecord,
  publicState,
  randomHex,
  sessionCookie,
  validatePassword,
  validateStatePatch,
  verifyPassword
} from "./shared.js";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};
const LOGIN_WINDOW_MS = 15_000;
const MAX_LOGIN_FAILURES = 5;

async function readJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function clientKey(request) {
  const ip =
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for") ||
    request.headers.get("x-real-ip") ||
    "local";
  return ip.split(",")[0].trim();
}

/**
 * Storage-agnostic API implementation shared by the Node server and the Durable Object.
 * `store` provides load()/save(data); `bus` provides broadcast(event, data) and getViewerCount().
 */
export class LiveService {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.data = null;
    this.failures = new Map();
    this.ready = this.init();
  }

  async init() {
    let data = null;
    try {
      data = await this.store.load();
    } catch (error) {
      console.error("Failed to load data:", error);
    }

    const base = data && typeof data === "object" ? data : {};
    const state = base.state && typeof base.state === "object" ? base.state : {};
    const restored = { ...defaultState(), ...state };
    let dirty = !data || typeof data !== "object" || !data.state;

    if (!Number.isInteger(restored.current) || restored.current < 1 || restored.current > TEAM_COUNT) {
      restored.current = Math.min(TEAM_COUNT, Math.max(1, Number.isInteger(restored.current) ? restored.current : 1));
      dirty = true;
    }
    if (!["upcoming", "ongoing", "break", "finished"].includes(restored.status)) {
      restored.status = "upcoming";
      dirty = true;
    }
    if (!restored.updatedAt) {
      restored.updatedAt = new Date().toISOString();
      dirty = true;
    }
    if (!("admin" in base) || !("sessions" in base)) dirty = true;

    this.data = {
      ...base,
      admin: base.admin || null,
      sessions: base.sessions && typeof base.sessions === "object" ? base.sessions : {},
      state: restored
    };
    if (this.cleanupSessions()) dirty = true;
    if (dirty) await this.persist();
  }

  cleanupSessions() {
    if (!this.data || !this.data.sessions) return false;
    const now = Date.now();
    let removed = false;
    for (const [token, expiresAt] of Object.entries(this.data.sessions)) {
      if (!expiresAt || expiresAt <= now) {
        delete this.data.sessions[token];
        removed = true;
      }
    }
    return removed;
  }

  async persist() {
    await this.store.save(this.data);
  }

  json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...JSON_HEADERS, ...headers }
    });
  }

  stateInfo() {
    return {
      state: publicState(this.data.state),
      configured: Boolean(this.data.admin),
      viewers: this.bus.getViewerCount(),
      serverTime: new Date().toISOString()
    };
  }

  async isAuthenticated(request) {
    const token = extractSessionToken(request);
    if (!token) return false;
    const expiresAt = this.data.sessions[token];
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      delete this.data.sessions[token];
      await this.persist();
      return false;
    }
    return true;
  }

  async createSession() {
    this.cleanupSessions();
    const token = randomHex(32);
    this.data.sessions[token] = Date.now() + SESSION_TTL_MS;
    await this.persist();
    return token;
  }

  async handle(request) {
    await this.ready;
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    try {
      if (path === "/api/state" && method === "GET") {
        return this.json(this.stateInfo());
      }
      if (path === "/api/admin/session" && method === "GET") {
        return this.json({
          authenticated: await this.isAuthenticated(request),
          configured: Boolean(this.data.admin)
        });
      }
      if (path === "/api/admin/setup" && method === "POST") {
        return await this.handleSetup(request);
      }
      if (path === "/api/admin/login" && method === "POST") {
        return await this.handleLogin(request);
      }
      if (path === "/api/admin/logout" && method === "POST") {
        return await this.handleLogout(request);
      }
      if (path === "/api/state" && method === "PATCH") {
        return await this.handlePatch(request);
      }
      return this.json({ error: "接口不存在" }, 404);
    } catch (error) {
      console.error("API error:", error);
      return this.json({ error: "服务器开小差了，请稍后重试" }, 500);
    }
  }

  async handleSetup(request) {
    if (this.data.admin) {
      return this.json({ error: "管理员密码已经设置过了，请直接登录", code: "ALREADY_CONFIGURED" }, 409);
    }
    const body = await readJson(request);
    if (!body) return this.json({ error: "请求格式不正确" }, 400);
    const problem = validatePassword(body.password);
    if (problem) return this.json({ error: problem }, 400);

    this.data.admin = await makeAdminRecord(body.password);
    const token = await this.createSession();
    return this.json(
      { ok: true, authenticated: true, configured: true },
      200,
      { "Set-Cookie": sessionCookie(token, isSecureRequest(request)) }
    );
  }

  async handleLogin(request) {
    if (!this.data.admin) {
      return this.json({ error: "请先设置管理员密码", code: "SETUP_REQUIRED" }, 409);
    }
    const key = clientKey(request);
    const record = this.failures.get(key);
    if (record && record.lockedUntil > Date.now()) {
      const wait = Math.ceil((record.lockedUntil - Date.now()) / 1000);
      return this.json({ error: `尝试次数过多，请 ${wait} 秒后再试` }, 429);
    }

    const body = await readJson(request);
    if (!body) return this.json({ error: "请求格式不正确" }, 400);

    const ok = await verifyPassword(body.password, this.data.admin);
    if (!ok) {
      const next = { count: (record?.count || 0) + 1, lockedUntil: 0 };
      if (next.count >= MAX_LOGIN_FAILURES) {
        next.count = 0;
        next.lockedUntil = Date.now() + LOGIN_WINDOW_MS;
      }
      this.failures.set(key, next);
      return this.json({ error: "密码不正确，请重新输入" }, 401);
    }

    this.failures.delete(key);
    const token = await this.createSession();
    return this.json(
      { ok: true, authenticated: true, configured: true },
      200,
      { "Set-Cookie": sessionCookie(token, isSecureRequest(request)) }
    );
  }

  async handleLogout(request) {
    const token = extractSessionToken(request);
    if (token && this.data.sessions[token]) {
      delete this.data.sessions[token];
      await this.persist();
    }
    return this.json(
      { ok: true },
      200,
      { "Set-Cookie": clearSessionCookie(isSecureRequest(request)) }
    );
  }

  async handlePatch(request) {
    if (!(await this.isAuthenticated(request))) {
      return this.json({ error: "登录已失效，请重新登录", code: "UNAUTHORIZED" }, 401);
    }
    const body = await readJson(request);
    if (!body) return this.json({ error: "请求格式不正确" }, 400);

    const result = validateStatePatch(body, this.data.state);
    if (!result.ok) return this.json({ error: result.error }, 400);

    this.data.state = result.state;
    await this.persist();

    const next = publicState(this.data.state);
    await this.bus.broadcast("state", next);
    return this.json({ ok: true, state: next });
  }
}
