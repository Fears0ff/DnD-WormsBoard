import type { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import path from "node:path";

type App = Hono<{ Bindings: HttpBindings }>;
let cachedIndexHtml: string | null = null;

/**
 * Production static serving anchored to the bundle, not process.cwd().
 * The platform helper remains untouched; this adapter also works when a
 * launcher starts dist/boot.js from an arbitrary working directory.
 */
export function serveStaticFiles(app: App): void {
  const distPath = path.resolve(import.meta.dirname, "../dist/public");
  app.use("*", serveStatic({ root: distPath }));

  app.notFound((c) => {
    const accept = c.req.header("accept") ?? "";
    if (!accept.includes("text/html")) {
      return c.json({ error: "Not Found" }, 404);
    }
    if (cachedIndexHtml === null) {
      cachedIndexHtml = fs.readFileSync(path.resolve(distPath, "index.html"), "utf8");
    }
    // Ссылка-приглашение: мессенджеры не исполняют SPA, поэтому OG-теги
    // превью подставляем в index.html на сервере.
    if (/^\/invite\/[^/]+\/?$/.test(new URL(c.req.url).pathname)) {
      const image = new URL("/invite-og.png", c.req.url).href;
      const ogTags =
        `<meta property="og:type" content="website" />` +
        `<meta property="og:title" content="Воу-Воу Нихуя себе" />` +
        `<meta property="og:description" content="Приглашение за игровой стол DnD WormsBoard" />` +
        `<meta property="og:image" content="${image}" />` +
        `<meta name="twitter:card" content="summary_large_image" />`;
      return c.html(cachedIndexHtml.replace("<title>", `${ogTags}<title>`));
    }
    return c.html(cachedIndexHtml);
  });
}
