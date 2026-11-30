import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./types";
import authRoutes from "./routes/auth";
import meRoutes from "./routes/me";
import communityRoutes from "./routes/community";
import friendRoutes from "./routes/friends";
import chatRoutes from "./routes/chat";
import adminRoutes from "./routes/admin";

export { ChatRoom } from "./chat-room";

const API_VERSION = "1.0.0";

const api = new Hono<AppEnv>();

// Native/mobile clients authenticate with `Authorization: Bearer <token>` and need CORS only for
// web-view / third-party front ends. Cookies are never sent cross-origin (credentials: false).
api.use("*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], maxAge: 86400 }));

api.get("/health", (c) => c.json({ ok: true, name: c.env.APP_NAME, apiVersion: API_VERSION, time: Date.now() }));

api.route("/auth", authRoutes);
api.route("/me", meRoutes);
api.route("/friends", friendRoutes);
api.route("/chat", chatRoutes);
api.route("/admin", adminRoutes);
api.route("/", communityRoutes);

api.notFound((c) => c.json({ error: { code: "not_found", message: "Endpoint not found" } }, 404));
api.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(err);
  return c.json({ error: { code: "internal_error", message: "Something went wrong" } }, 500);
});

const app = new Hono<AppEnv>();
app.route("/api/v1", api);
app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "Unknown API version or endpoint" } }, 404));
// Everything else is the static Astro site.
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
