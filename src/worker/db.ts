import type { Env, UserRow } from "./types";
import { badgeJson, medalJson, now, publicUser } from "./lib";

export const USER_WITH_BADGE = `SELECT u.*, (SELECT b.id FROM badges b WHERE b.owner_id = u.id AND b.is_current = 1 AND b.hidden = 0) AS badge_id FROM users u`;

export type UserWithBadge = UserRow & { badge_id: string | null };

export async function getUser(env: Env, id: string) {
  return env.DB.prepare(`${USER_WITH_BADGE} WHERE u.id = ?`).bind(id).first<UserWithBadge>();
}

export async function getCurrentBadge(env: Env, userId: string) {
  return env.DB.prepare(
    "SELECT id, owner_id, name, description, created_at, is_current, hidden FROM badges WHERE owner_id = ? AND is_current = 1",
  )
    .bind(userId)
    .first<{ id: string; owner_id: string; name: string; description: string; created_at: number; is_current: number; hidden: number }>();
}

/** Badges a user collected, with the original owner's public profile. */
export async function getCollection(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    `SELECT b.id, b.owner_id, b.name, b.description, b.created_at, b.is_current, c.obtained_at, c.from_user_id,
            u.username, u.display_name, u.role, u.bio, u.created_at AS user_created_at
       FROM collections c
       JOIN badges b ON b.id = c.badge_id
       JOIN users u ON u.id = b.owner_id
      WHERE c.owner_id = ? AND b.hidden = 0
      ORDER BY c.obtained_at DESC`,
  )
    .bind(userId)
    .all<any>();
  return results.map((r) => ({
    badge: badgeJson(r),
    obtainedAt: r.obtained_at,
    fromUserId: r.from_user_id,
    owner: publicUser({ id: r.owner_id, username: r.username, display_name: r.display_name, role: r.role, bio: r.bio, created_at: r.user_created_at }),
  }));
}

export async function getMedalsOf(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.name, m.description, m.created_at, um.note, um.awarded_at
       FROM user_medals um JOIN medals m ON m.id = um.medal_id
      WHERE um.user_id = ? ORDER BY um.awarded_at DESC`,
  )
    .bind(userId)
    .all<any>();
  return results.map((r) => ({ medal: medalJson(r), note: r.note, awardedAt: r.awarded_at }));
}

/**
 * Exchange current badges between two users (each receives the other's current badge).
 * Returns which badges each side newly received.
 */
export async function exchangeBadges(env: Env, a: string, b: string) {
  const [badgeA, badgeB] = await Promise.all([getCurrentBadge(env, a), getCurrentBadge(env, b)]);
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  if (badgeB && !badgeB.hidden)
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO collections (owner_id, badge_id, from_user_id, obtained_at) VALUES (?, ?, ?, ?)").bind(a, badgeB.id, b, t),
    );
  if (badgeA && !badgeA.hidden)
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO collections (owner_id, badge_id, from_user_id, obtained_at) VALUES (?, ?, ?, ?)").bind(b, badgeA.id, a, t),
    );
  const res = stmts.length ? await env.DB.batch(stmts) : [];
  let i = 0;
  const receivedByA = badgeB && !badgeB.hidden ? (res[i++]?.meta.changes ? badgeJson(badgeB) : null) : null;
  const receivedByB = badgeA && !badgeA.hidden ? (res[i++]?.meta.changes ? badgeJson(badgeA) : null) : null;
  return { received: receivedByA, given: receivedByB, myBadge: badgeA ? badgeJson(badgeA) : null, theirBadge: badgeB ? badgeJson(badgeB) : null };
}

export async function areFriends(env: Env, a: string, b: string) {
  return !!(await env.DB.prepare("SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?").bind(a, b).first());
}
