import { Hono } from "hono";
import type { AppEnv } from "../types";
import { requireAuth } from "../auth";
import { USER_WITH_BADGE, areFriends, exchangeBadges, getUser, type UserWithBadge } from "../db";
import { fail, now, publicUser, readJson, str } from "../lib";

const friends = new Hono<AppEnv>();
friends.use("*", requireAuth());

/** Accepts a raw friend code or a full QR payload (https://.../add/?c=CODE or swiftclub://add?c=CODE). */
export function parseFriendCode(input: string): string {
  const s = input.trim();
  const m = s.match(/[?&]c=([A-Za-z0-9]+)/);
  return (m ? m[1] : s).toUpperCase();
}

async function findByCode(c: any, raw: unknown) {
  const code = parseFriendCode(str(raw, "code", { max: 300 }));
  const user = await c.env.DB.prepare(`${USER_WITH_BADGE} WHERE u.friend_code = ? AND u.status = 'active'`)
    .bind(code)
    .first() as UserWithBadge | null;
  if (!user) fail(404, "invalid_code", "No member found for this code");
  return user;
}

friends.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `${USER_WITH_BADGE} JOIN friendships f ON f.friend_id = u.id WHERE f.user_id = ? ORDER BY f.created_at DESC`,
  )
    .bind(c.get("user").id)
    .all<UserWithBadge & { created_at: number }>();
  return c.json({ items: results.map(publicUser) });
});

/** Preview who a code belongs to before adding. */
friends.get("/lookup", async (c) => {
  const user = await findByCode(c, c.req.query("code"));
  return c.json({ user: publicUser(user), isMe: user.id === c.get("user").id, isFriend: await areFriends(c.env, c.get("user").id, user.id) });
});

/**
 * Add a friend by scanning their QR code (or typing their code).
 * Friendship is mutual and immediately exchanges both members' current badges.
 */
friends.post("/", async (c) => {
  const body = await readJson(c.req.raw);
  const me = c.get("user");
  const other = await findByCode(c, body.code);
  if (other.id === me.id) fail(422, "self_friend", "You cannot add yourself");
  const already = await areFriends(c.env, me.id, other.id);
  if (!already) {
    const t = now();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(me.id, other.id, t),
      c.env.DB.prepare("INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(other.id, me.id, t),
    ]);
  }
  const exchange = await exchangeBadges(c.env, me.id, other.id);
  return c.json({ friend: publicUser(other), alreadyFriends: already, exchange }, already ? 200 : 201);
});

/** Exchange current badges again with an existing friend (e.g. after one of you uploaded a new badge). */
friends.post("/:id/exchange", async (c) => {
  const me = c.get("user");
  const id = c.req.param("id");
  if (!(await areFriends(c.env, me.id, id))) fail(403, "not_friends", "You can only exchange badges with friends");
  const other = await getUser(c.env, id);
  if (!other) fail(404, "not_found", "User not found");
  return c.json({ friend: publicUser(other), exchange: await exchangeBadges(c.env, me.id, id) });
});

friends.delete("/:id", async (c) => {
  const me = c.get("user").id;
  const id = c.req.param("id");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(me, id),
    c.env.DB.prepare("DELETE FROM friendships WHERE user_id = ? AND friend_id = ?").bind(id, me),
  ]);
  return c.json({ ok: true });
});

export default friends;
