// 服务器入口：网页（dist/client）、HTTP 接口（/api）和 WebSocket（/ws）。局域网里所有人用浏览器打开同一个地址就能联机。

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { DEFAULT_PORT } from "../shared/constants.ts";
import { Db } from "./db.ts";
import { Lobby } from "./lobby.ts";
import { handleApi } from "./api.ts";

const port = Number(process.env.PORT) || DEFAULT_PORT;
const root = resolve(fileURLToPath(new URL("../dist/client", import.meta.url)));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".webp": "image/webp",
};

const db = new Db();
const lobby = new Lobby(db);

function lanUrls(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal) out.push(`http://${a.address}:${port}`);
    }
  }
  return out;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname, { db, userChanged: (id) => lobby.userChanged(id) });
      return;
    }
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    if (path === "/" || path === "\\") path = "/index.html";
    let file = join(root, path);
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    let st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) {
      file = join(root, "index.html");
      st = await stat(file).catch(() => null);
      if (!st) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end("还没有构建网页，请先运行 npm run build（或直接 npm run play）");
        return;
      }
    }
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=3600",
    });
    res.end(body);
  } catch {
    res.writeHead(500).end();
  }
});

const urls = lanUrls();
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 256 * 1024 });
wss.on("connection", (ws) => lobby.connect(ws));

server.listen(port, "0.0.0.0", () => {
  console.log("Prompt Commander 服务器已启动");
  console.log(`  本机：   http://localhost:${port}`);
  for (const u of urls) console.log(`  局域网： ${u}   ← 把这个地址发给朋友`);
  if (db.userCount() === 0) console.log("  还没有账号：第一个注册的人自动成为管理员（可以配置大模型）");
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    db.close();
    process.exit(0);
  });
}
