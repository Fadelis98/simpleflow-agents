import type { IncomingMessage, ServerResponse } from "node:http";
import type { RunEvent } from "@simpleflow/core";

export class RunEventBus {
  private readonly subscribers = new Map<string, Map<ServerResponse, () => void>>();

  publish(event: RunEvent): void {
    const clients = this.subscribers.get(event.runId);
    if (!clients || clients.size === 0) return;
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const [res, cleanup] of [...clients.entries()]) {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        continue;
      }
      try {
        res.write(payload);
      } catch {
        cleanup();
      }
    }
  }

  subscribe(
    runId: string,
    req: IncomingMessage,
    res: ServerResponse,
    initialEvents: RunEvent[]
  ): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    for (const evt of initialEvents) {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    }

    let map = this.subscribers.get(runId);
    if (!map) {
      map = new Map<ServerResponse, () => void>();
      this.subscribers.set(runId, map);
    }

    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        cleanup();
      }
    }, 15_000);
    keepalive.unref();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(keepalive);
      req.off("close", cleanup);
      res.off("close", cleanup);
      res.off("error", cleanup);
      const current = this.subscribers.get(runId);
      if (current) {
        current.delete(res);
        if (current.size === 0) {
          this.subscribers.delete(runId);
        }
      }
    };

    map.set(res, cleanup);
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  closeAll(): void {
    for (const map of [...this.subscribers.values()]) {
      for (const [res, cleanup] of [...map.entries()]) {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
      }
    }
    this.subscribers.clear();
  }
}
