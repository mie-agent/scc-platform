// Tiny browser client for the Swift Coding Club REST API (/api/v1).
// The web app authenticates with an HttpOnly cookie; native clients use Bearer tokens instead.

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: "member" | "admin";
  bio: string;
  createdAt: number;
  badgeImageUrl: string | null;
}
export interface Me extends PublicUser {
  email: string | null;
  status: "active" | "disabled";
  friendCode: string;
  lastSeenAt: number | null;
}
export interface Badge {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  imageUrl: string;
  createdAt: number;
}
export interface Medal {
  id: string;
  name: string;
  description: string;
  imageUrl: string;
  createdAt: number;
}
export interface Message {
  id: number;
  content: string;
  clientId: string | null;
  createdAt: number;
  user: PublicUser;
  deleted?: boolean;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; json?: unknown; form?: FormData } = {}): Promise<T> {
  const init: RequestInit = { method: opts.method || (opts.json || opts.form ? "POST" : "GET"), credentials: "same-origin", headers: {} };
  if (opts.json !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(opts.json);
  } else if (opts.form) {
    init.body = opts.form;
  }
  const res = await fetch(`/api/v1${path}`, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error?.code || "error", data?.error?.message || `HTTP ${res.status}`);
    throw err;
  }
  return data as T;
}

let mePromise: Promise<Me | null> | null = null;
export function getMe(force = false): Promise<Me | null> {
  if (!mePromise || force) {
    mePromise = api<{ user: Me }>("/me")
      .then((r) => r.user)
      .catch(() => null);
  }
  return mePromise;
}

/** Redirects to the login page when not signed in. */
export async function requireLogin(): Promise<Me> {
  const me = await getMe();
  if (!me) {
    location.href = `/login/?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error("redirecting");
  }
  return me;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function avatar(u: Pick<PublicUser, "displayName" | "badgeImageUrl">, size = ""): string {
  const inner = u.badgeImageUrl ? `<img src="${esc(u.badgeImageUrl)}" alt="">` : esc((u.displayName || "?").slice(0, 1).toUpperCase());
  return `<span class="avatar ${size}">${inner}</span>`;
}

export function roleTag(u: Pick<PublicUser, "role">): string {
  return u.role === "admin" ? ` <span class="tag">管理员</span>` : "";
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString("zh-CN");
}

let toastTimer: number | undefined;
export function toast(msg: string, isError = false) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `show${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el!.className = ""), 2600);
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function badgeTile(b: Pick<Badge, "name" | "imageUrl" | "description">, extra = "", artClass = ""): string {
  return `<div class="card badge-tile">
    <div class="art ${artClass}"><img src="${esc(b.imageUrl)}" alt="${esc(b.name)}" loading="lazy"></div>
    <div class="name">${esc(b.name)}</div>
    ${b.description ? `<div class="muted small">${esc(b.description)}</div>` : ""}
    ${extra}
  </div>`;
}

export function $(sel: string): HTMLElement {
  return document.querySelector(sel) as HTMLElement;
}
