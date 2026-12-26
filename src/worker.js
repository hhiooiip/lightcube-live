import { LiveRoom } from "./live-room.js";

export { LiveRoom };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const id = env.LIVE.idFromName("global");
      return env.LIVE.get(id).fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};
