import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LiveService } from "./src/core.js";
import { makeAdminRecord, validatePassword } from "./src/shared.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, ".data");
const DATA_FILE = path.join(DATA_DIR, "store.json");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const MAX_BODY_BYTES = 32 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8"
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; worker-src 'self' blob:; font-src 'self'; connect-src 'self' wss://broker.emqx.io:8084; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"
};

// ---------- Persistent store ----------
let writeQueue = Promise.resolve();

const store = {
  async load() {
    try {
      const raw = await fsp.readFile(DATA_FILE, "utf8");
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  },
  save(data) {
    const task = writeQueue.then(async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
      await fsp.rename(tmp, DATA_FILE);
    });
    writeQueue = task.catch(() => {});
    return task;
  }
};

// ---------- SSE hub ----------
const clients = new Map();
let clientSeq = 0;

function sseFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function writeClient(client, frame) {
  try {
    client.res.write(frame);
    return true;
  } catch {
    removeClient(client.id);
    return false;
  }
}

function removeClient(id) {
  const client = clients.get(id);
  if (!client) return;
  clients.delete(id);
  try {
    client.res.end();
  } catch {
    // already closed
  }
  broadcastPresence();
}

function broadcastPresence() {
  const frame = sseFrame("presence", { viewers: clients.size });
  for (const client of [...clients.values()]) writeClient(client, frame);
}

const bus = {
  getViewerCount() {
    return clients.size;
  },
  broadcast(event, data) {
    const frame = sseFrame(event, data);
    for (const client of [...clients.values()]) writeClient(client, frame);
  }
};

const service = new LiveService(store, bus);
await service.ready;

// Optional first-run password bootstrap: ADMIN_PASSWORD=... npm start
if (!service.data.admin && process.env.ADMIN_PASSWORD) {
  const problem = validatePassword(process.env.ADMIN_PASSWORD);
  if (problem) {
    console.error(`[warn] ADMIN_PASSWORD 无效：${problem}`);
  } else {
    service.data.admin = await makeAdminRecord(process.env.ADMIN_PASSWORD);
    await service.persist();
    console.log("[init] 已根据 ADMIN_PASSWORD 初始化管理员密码");
  }
}

// ---------- HTTP helpers ----------
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("PAYLOAD_TOO_LARGE"), { code: "PAYLOAD_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleApi(req, res, url) {
  if (url.pathname === "/api/stream" && req.method === "GET") {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.flushHeaders?.();

    const id = ++clientSeq;
    const client = { id, res };
    clients.set(id, client);

    writeClient(client, sseFrame("state", service.stateInfo().state));
    broadcastPresence();

    req.on("close", () => removeClient(id));
    req.on("error", () => removeClient(id));
    return;
  }

  let body;
  if (!["GET", "HEAD"].includes(req.method)) {
    try {
      body = await readBody(req);
    } catch (error) {
      if (error.code === "PAYLOAD_TOO_LARGE") {
        return sendJson(res, 413, { error: "请求内容过大" });
      }
      return sendJson(res, 400, { error: "请求读取失败" });
    }
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
  }
  const proto = req.socket.encrypted ? "https" : (req.headers["x-forwarded-proto"] || "http");
  headers.set("x-forwarded-proto", String(proto).split(",")[0].trim());
  const host = req.headers.host || `localhost:${PORT}`;

  let response;
  try {
    const request = new Request(`http://${host}${req.url}`, {
      method: req.method,
      headers,
      body: body && body.length ? body : undefined
    });
    response = await service.handle(request);
  } catch (error) {
    console.error("API error:", error);
    return sendJson(res, 500, { error: "服务器开小差了，请稍后重试" });
  }

  const outHeaders = {};
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    outHeaders[key] = value;
  }
  Object.assign(outHeaders, SECURITY_HEADERS);
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  if (cookies.length) outHeaders["Set-Cookie"] = cookies;

  const payload = Buffer.from(await response.arrayBuffer());
  if (res.headersSent) return;
  res.writeHead(response.status, outHeaders);
  res.end(req.method === "HEAD" ? undefined : payload);
}

function handleStatic(req, res, url) {
  if (!["GET", "HEAD"].includes(req.method)) {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  if (pathname === "/") pathname = "/index.html";
  const relative = path.normalize(pathname).replace(/^([/\\])+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      res.writeHead(404, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end("<!doctype html><meta charset='utf-8'><title>404</title><p style='font-family:sans-serif;padding:40px'>404 · 页面不存在</p>");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const cacheControl = [".woff2", ".woff", ".png", ".jpg", ".jpeg", ".webp", ".ico"].includes(ext)
      ? "public, max-age=604800, immutable"
      : "no-cache";

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stats.size,
      "Cache-Control": cacheControl,
      "Last-Modified": stats.mtime.toUTCString()
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      res.destroy();
    });
    stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || `localhost:${PORT}`;
  let url;
  try {
    url = new URL(req.url, `http://${host}`);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  try {
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      handleStatic(req, res, url);
    }
  } catch (error) {
    console.error("Request error:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end("Internal Server Error");
  }
});

// Keep SSE connections alive through proxies and detect dead peers.
const heartbeat = setInterval(() => {
  for (const client of [...clients.values()]) {
    try {
      client.res.write(": ping\n\n");
    } catch {
      removeClient(client.id);
    }
  }
}, 20_000);
heartbeat.unref();

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`端口 ${PORT} 已被占用，请设置其他端口：PORT=3001 npm start`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) addresses.push(`http://${item.address}:${PORT}`);
    }
  }
  console.log("");
  console.log("  第七届光立方大赛 · 现场进度站已启动");
  console.log(`  本机访问：  http://localhost:${PORT}`);
  for (const address of addresses) console.log(`  局域网访问：${address}`);
  console.log(`  管理员密码：${service.data.admin ? "已设置" : "尚未设置（首次点击右上角「管理员登录」设置）"}`);
  console.log("");
});

function shutdown() {
  clearInterval(heartbeat);
  for (const client of clients.values()) {
    try {
      client.res.end();
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
