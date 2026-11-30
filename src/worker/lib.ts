import { HTTPException } from "hono/http-exception";
import type { UserRow } from "./types";

export const now = () => Date.now();

const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** Short, URL safe random id. */
export function newId(len = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b & 31];
  return out;
}

/** Friend codes avoid ambiguous chars and are easy to type by hand. */
export function newFriendCode(): string {
  const alpha = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let out = "";
  for (const b of bytes) out += alpha[b & 31];
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(input));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const PBKDF2_ITER = 100_000; // Workers caps PBKDF2 at 100k iterations

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITER);
  return `pbkdf2$${PBKDF2_ITER}$${b64url(salt)}$${b64url(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, iter, salt, hash] = stored.split("$");
  if (algo !== "pbkdf2" || !iter || !salt || !hash) return false;
  const got = await pbkdf2(password, fromB64url(salt), Number(iter));
  const want = fromB64url(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

type ErrStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429;

/** Throw a JSON API error: { error: { code, message } } */
export function fail(status: ErrStatus, code: string, message: string): never {
  throw new HTTPException(status, {
    res: new Response(JSON.stringify({ error: { code, message } }), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  });
}

export function str(
  v: unknown,
  field: string,
  opts: { min?: number; max: number; optional?: boolean; pattern?: RegExp },
): string {
  if (v === undefined || v === null || v === "") {
    if (opts.optional) return "";
    fail(422, "validation_error", `${field} is required`);
  }
  if (typeof v !== "string") fail(422, "validation_error", `${field} must be a string`);
  const s = v.trim();
  if (opts.min !== undefined && s.length < opts.min) fail(422, "validation_error", `${field} must be at least ${opts.min} characters`);
  if (s.length > opts.max) fail(422, "validation_error", `${field} must be at most ${opts.max} characters`);
  if (opts.pattern && s && !opts.pattern.test(s)) fail(422, "validation_error", `${field} has an invalid format`);
  return s;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  fail(400, "invalid_json", "Request body must be a JSON object");
}

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const MAX_IMAGE_BYTES = 512 * 1024;

export async function readImage(file: unknown, field = "image"): Promise<{ mime: string; bytes: ArrayBuffer }> {
  if (!(file instanceof File)) fail(422, "validation_error", `${field} file is required`);
  if (!IMAGE_TYPES.has(file.type)) fail(415, "unsupported_media_type", "Image must be PNG, JPEG, WebP or GIF");
  if (file.size > MAX_IMAGE_BYTES) fail(413, "payload_too_large", "Image must be 512 KB or smaller");
  return { mime: file.type, bytes: await file.arrayBuffer() };
}

type PublicUserSrc = Pick<UserRow, "id" | "username" | "display_name" | "role" | "bio" | "created_at"> & {
  badge_id?: string | null;
};

/** Public representation of a user. */
export function publicUser(u: PublicUserSrc) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    role: u.role,
    bio: u.bio,
    createdAt: u.created_at,
    badgeImageUrl: u.badge_id ? `/api/v1/badges/${u.badge_id}/image` : null,
  };
}

export function privateUser(u: UserRow & { badge_id?: string | null }) {
  return {
    ...publicUser(u),
    email: u.email,
    status: u.status,
    friendCode: u.friend_code,
    lastSeenAt: u.last_seen_at,
  };
}

export function badgeJson(b: {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  created_at: number;
  is_current?: number;
  hidden?: number;
}) {
  return {
    id: b.id,
    ownerId: b.owner_id,
    name: b.name,
    description: b.description,
    imageUrl: `/api/v1/badges/${b.id}/image`,
    isCurrent: b.is_current === undefined ? undefined : !!b.is_current,
    hidden: b.hidden === undefined ? undefined : !!b.hidden,
    createdAt: b.created_at,
  };
}

export function medalJson(m: { id: string; name: string; description: string; created_at: number }) {
  return { id: m.id, name: m.name, description: m.description, imageUrl: `/api/v1/medals/${m.id}/image`, createdAt: m.created_at };
}

export function clampLimit(v: string | undefined, def = 50, max = 100): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.floor(n), max);
}

/** Owner-only image response with long-lived caching (ids change on re-upload). */
export function imageResponse(row: { mime: string; image: ArrayBuffer | number[] }) {
  const body = Array.isArray(row.image) ? new Uint8Array(row.image) : row.image;
  return new Response(body, {
    headers: {
      "content-type": row.mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
