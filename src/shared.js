// Shared rules and helpers used by both the local Node server and the Cloudflare Worker.

export const TEAM_COUNT = 16;
export const STATUSES = ["upcoming", "ongoing", "break", "finished"];
export const COOKIE_NAME = "lc_admin";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 8;

export function defaultState() {
  return {
    current: 1,
    status: "upcoming",
    updatedAt: new Date().toISOString()
  };
}

export function publicState(state) {
  return {
    current: state.current,
    status: state.status,
    updatedAt: state.updatedAt
  };
}

export function validateStatePatch(patch, base) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { ok: false, error: "请求内容格式不正确" };
  }

  const next = { ...base };

  if (patch.current !== undefined) {
    const current = Number(patch.current);
    if (!Number.isInteger(current) || current < 1 || current > TEAM_COUNT) {
      return { ok: false, error: `当前组别必须在 1 到 ${TEAM_COUNT} 之间` };
    }
    next.current = current;
  }

  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) {
      return { ok: false, error: "现场状态不正确" };
    }
    next.status = patch.status;
  }

  if (patch.current === undefined && patch.status === undefined) {
    return { ok: false, error: "没有需要更新的内容" };
  }

  next.updatedAt = new Date().toISOString();
  return { ok: true, state: next };
}

export function randomHex(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeAdminRecord(password) {
  const salt = randomHex(16);
  const hash = await sha256Hex(`lightcube-admin-v1:${salt}:${password}`);
  return { salt, hash, createdAt: new Date().toISOString() };
}

export async function verifyPassword(password, admin) {
  if (!admin || typeof password !== "string") return false;
  const hash = await sha256Hex(`lightcube-admin-v1:${admin.salt}:${password}`);
  return constantTimeEqual(hash, admin.hash);
}

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `密码至少需要 ${MIN_PASSWORD_LENGTH} 位`;
  }
  if (password.length > 128) return "密码不能超过 128 位";
  return "";
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function extractSessionToken(request) {
  const auth = request.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, "").trim();
  }
  const cookies = parseCookies(request.headers.get("cookie"));
  return cookies[COOKIE_NAME] || "";
}

export function isSecureRequest(request) {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function sessionCookie(token, secure) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}
