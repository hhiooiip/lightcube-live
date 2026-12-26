import { LiveService } from "./core.js";

const encoder = new TextEncoder();

/**
 * A single Durable Object owns the live state and fans it out to every viewer over SSE.
 */
export class LiveRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.streams = new Set();
    this.heartbeat = null;

    const store = {
      load: async () => (await ctx.storage.get("lightcube-data")) ?? null,
      save: async (data) => {
        await ctx.storage.put("lightcube-data", data);
      }
    };

    const bus = {
      broadcast: (event, data) => this.broadcast(event, data),
      getViewerCount: () => this.streams.size
    };

    this.service = new LiveService(store, bus);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/stream" && request.method === "GET") {
      return this.openStream(request);
    }
    return this.service.handle(request);
  }

  async openStream(request) {
    await this.service.ready;

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const client = { writer, closed: false };
    this.streams.add(client);
    this.ensureHeartbeat();

    this.write(client, "state", this.service.stateInfo().state).catch(() => this.dropClient(client));
    this.write(client, "presence", { viewers: this.streams.size }).catch(() => this.dropClient(client));
    this.broadcastPresence();

    request.signal.addEventListener("abort", () => this.dropClient(client));

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      }
    });
  }

  ensureHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const client of [...this.streams]) {
        client.writer.write(encoder.encode(": ping\n\n")).catch(() => this.dropClient(client));
      }
    }, 20_000);
  }

  write(client, event, data) {
    if (client.closed) return Promise.resolve();
    return client.writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  }

  broadcast(event, data) {
    if (!this.streams.size) return;
    const frame = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    for (const client of [...this.streams]) {
      if (client.closed) continue;
      client.writer.write(frame).catch(() => this.dropClient(client));
    }
  }

  broadcastPresence() {
    this.broadcast("presence", { viewers: this.streams.size });
  }

  dropClient(client) {
    if (client.closed) return;
    client.closed = true;
    this.streams.delete(client);
    try {
      client.writer.close().catch(() => {});
    } catch {
      // already closed
    }
    this.broadcastPresence();
    if (!this.streams.size && this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }
}
