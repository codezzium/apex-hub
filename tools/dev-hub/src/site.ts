import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { SshError } from "@apex-hub/machine-ssh";

export const SITE_PORT = 8090;

const LOOK =
  "body{margin:0;padding:2rem;font:16px system-ui;background:#101418;color:#e8edf2}a{color:#7cc4ff}iframe{width:100%;height:22rem;border:0;border-radius:12px;background:#1b232b}button{font:inherit;padding:.5rem 1rem}";
const COVER = (hue: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64" rx="8" fill="hsl(${hue} 60% 45%)"/></svg>`;

const page = (title: string, body: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/static/css/site.css">${body}</html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "frame-ancestors 'self'",
      },
    },
  );

const GAME = `<h1>Crates</h1>
<p><button id="play" type="button">Play</button> <a href="/play/crates/">without a frame</a></p>
<div id="place"></div>
<p>More games: <img src="/covers/a/1.svg" alt=""> <img src="/covers/b/1.svg" alt=""> <img src="/covers/c/1.svg" alt=""></p>
<p>Best score: <output id="best"></output></p>
<script src="/static/js/site.js"></script>`;
const SITE_JS = `document.querySelector("#play").addEventListener("click", () => {
  const frame = document.createElement("iframe");
  frame.src = "/play/crates/";
  document.querySelector("#place").replaceChildren(frame);
});
fetch("/api/best").then((answer) => answer.text()).then((text) => { document.querySelector("#best").textContent = text; });`;
const PLAY = `<h2 id="state">Loading</h2><script type="module" src="./assets/game.js"></script>`;
const PLAY_JS = `const level = await (await fetch("./levels/1.json")).json();
document.querySelector("#state").textContent = "Level " + level.level;
const live = new WebSocket(location.origin.replace("http", "ws") + "/ws");
live.onmessage = ({ data }) => { document.querySelector("#state").textContent += " " + data; };`;

const typed = (type: string, text: string): Response =>
  new Response(text, { headers: { "content-type": type, "cache-control": "public, max-age=3600" } });

export interface SampleSite {
  forward(port: number, host?: string): Promise<Duplex>;
  stop(): Promise<void>;
}

export function sampleSite(): SampleSite {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const { pathname } = new URL(request.url);
      if (pathname === "/ws") {
        return bun.upgrade(request) ? undefined : new Response("no", { status: 400 });
      }
      if (pathname.startsWith("/covers/")) {
        return typed("image/svg+xml", COVER((pathname.charCodeAt(8) * 47) % 360));
      }
      switch (pathname) {
        case "/":
          return page("Games", '<h1>Games</h1><p><a href="/en/games/crates/">Crates</a></p>');
        case "/en/games/crates/":
          return page("Crates", GAME);
        case "/play/crates/":
          return page("Crates", PLAY);
        case "/play/crates/assets/game.js":
          return typed("text/javascript", PLAY_JS);
        case "/play/crates/levels/1.json":
          return typed("application/json", '{"level":1}');
        case "/static/css/site.css":
          return typed("text/css", LOOK);
        case "/static/js/site.js":
          return typed("text/javascript", SITE_JS);
        case "/api/best":
          return typed("text/plain", "1200");
        case "/admin/":
          return page("Admin", "<h1>Admin</h1>");
        default:
          return new Response("not found", { status: 404 });
      }
    },
    websocket: {
      open: (socket) => void socket.send("live"),
      message: (socket, message) => void socket.send(message),
    },
  });
  return {
    forward: (port, host = "127.0.0.1") =>
      new Promise((resolve, reject) => {
        const closed = (): void =>
          reject(new SshError("channel_failed", `cannot open ${host}:${port} on the machine: refused`));
        if (port !== SITE_PORT || server.port === undefined) {
          closed();
          return;
        }
        const socket = connect(server.port, "127.0.0.1", () => resolve(socket));
        socket.once("error", closed);
      }),
    stop: () => server.stop(true),
  };
}
