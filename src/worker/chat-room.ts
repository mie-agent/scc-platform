import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";

/**
 * One global chat room. Uses the WebSocket Hibernation API so idle connections cost nothing.
 * Messages are persisted in D1 by the HTTP API; this object only fans events out to sockets.
 *
 * Server → client events (JSON):
 *   { type: "hello", online }
 *   { type: "message", message }
 *   { type: "message_deleted", id }
 *   { type: "presence", online }
 *   { type: "pong" }
 * Client → server: { type: "ping" }  (sending messages goes through POST /api/v1/chat/messages)
 */
export class ChatRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const userId = request.headers.get("x-user-id") || "";
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment({ userId });
    const online = this.onlineCount();
    server.send(JSON.stringify({ type: "hello", online }));
    this.broadcast({ type: "presence", online });
    return new Response(null, { status: 101, webSocket: client });
  }

  private onlineCount() {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) ids.add((ws.deserializeAttachment() as { userId: string })?.userId);
    return ids.size;
  }

  /** RPC: push an event to every connected client. */
  broadcast(event: unknown) {
    const data = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data);
      } catch {}
    }
  }

  /** RPC: drop every socket belonging to a user (used when an account is disabled/deleted). */
  kick(userId: string) {
    for (const ws of this.ctx.getWebSockets(userId)) ws.close(4001, "Account disabled");
  }

  async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer) {
    // Pings are answered by the auto-response; other client messages are ignored.
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {}
    this.broadcast({ type: "presence", online: this.onlineCount() });
  }

  async webSocketError() {
    this.broadcast({ type: "presence", online: this.onlineCount() });
  }
}
