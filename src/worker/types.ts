import type { ChatRoom } from "./chat-room";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CHAT_ROOM: DurableObjectNamespace<ChatRoom>;
  APP_NAME: string;
  /** Comma separated usernames that are always promoted to admin on login/register. */
  ADMIN_USERNAMES: string;
}

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  role: "member" | "admin";
  status: "active" | "disabled";
  bio: string;
  friend_code: string;
  created_at: number;
  last_seen_at: number | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: UserRow; sessionId: string };
};
