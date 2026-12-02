import { existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function tryServeStatic(webDistDir: string | undefined, pathname: string, res: ServerResponse): boolean {
  if (!webDistDir || !existsSync(webDistDir)) return false;

  const root = resolve(webDistDir);
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let target = resolve(root, rel);

  if (target !== root && !target.startsWith(root + sep)) {
    return false;
  }

  if (!existsSync(target) || statSync(target).isDirectory()) {
    const indexFallback = join(root, "index.html");
    if (!existsSync(indexFallback)) return false;
    target = indexFallback;
  }

  const ext = extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const content = readFileSync(target);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": content.length,
  });
  res.end(content);
  return true;
}
