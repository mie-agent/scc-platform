import { Hono } from "hono";
import type { AppEnv } from "../types";
import { requireAuth, clearSessionCookie } from "../auth";
import { getCollection, getCurrentBadge, getMedalsOf, getUser } from "../db";
import { badgeJson, fail, hashPassword, newFriendCode, newId, now, privateUser, readImage, readJson, str, verifyPassword } from "../lib";

const me = new Hono<AppEnv>();
me.use("*", requireAuth());

me.get("/", async (c) => {
  const user = (await getUser(c.env, c.get("user").id))!;
  return c.json({ user: privateUser(user) });
});

me.patch("/", async (c) => {
  const body = await readJson(c.req.raw);
  const u = c.get("user");
  const displayName = body.displayName !== undefined ? str(body.displayName, "displayName", { min: 1, max: 40 }) : u.display_name;
  const bio = body.bio !== undefined ? str(body.bio, "bio", { max: 280, optional: true }) : u.bio;
  await c.env.DB.prepare("UPDATE users SET display_name = ?, bio = ? WHERE id = ?").bind(displayName, bio, u.id).run();
  const user = (await getUser(c.env, u.id))!;
  return c.json({ user: privateUser(user) });
});

me.post("/password", async (c) => {
  const body = await readJson(c.req.raw);
  const oldPassword = str(body.oldPassword, "oldPassword", { max: 128 });
  const newPassword = str(body.newPassword, "newPassword", { min: 8, max: 128 });
  const u = c.get("user");
  if (!(await verifyPassword(oldPassword, u.password_hash))) fail(401, "invalid_credentials", "Current password is wrong");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(newPassword), u.id),
    // Sign out every other session.
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(u.id, c.get("sessionId")),
  ]);
  return c.json({ ok: true });
});

me.delete("/sessions", async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(c.get("user").id).run();
  clearSessionCookie(c);
  return c.json({ ok: true });
});

/** QR payload: the web URL works with any camera app; `deepLink` is for the native client. */
me.get("/qr", (c) => {
  const code = c.get("user").friend_code;
  const origin = new URL(c.req.url).origin;
  return c.json({ code, url: `${origin}/add/?c=${code}`, deepLink: `swiftclub://add?c=${code}` });
});

me.post("/friend-code/rotate", async (c) => {
  const code = newFriendCode();
  await c.env.DB.prepare("UPDATE users SET friend_code = ? WHERE id = ?").bind(code, c.get("user").id).run();
  const origin = new URL(c.req.url).origin;
  return c.json({ code, url: `${origin}/add/?c=${code}`, deepLink: `swiftclub://add?c=${code}` });
});

me.get("/badge", async (c) => {
  const b = await getCurrentBadge(c.env, c.get("user").id);
  return c.json({ badge: b ? badgeJson(b) : null });
});

/** Upload / replace my badge. multipart/form-data: image (file), name, description */
me.put("/badge", async (c) => {
  const form = await c.req.formData().catch(() => fail(400, "invalid_form", "Expected multipart/form-data"));
  const name = str(form.get("name"), "name", { min: 1, max: 40 });
  const description = str(form.get("description"), "description", { max: 200, optional: true });
  const img = await readImage(form.get("image"));
  const uid = c.get("user").id;
  const id = newId();
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE badges SET is_current = 0 WHERE owner_id = ? AND is_current = 1").bind(uid),
    c.env.DB.prepare(
      "INSERT INTO badges (id, owner_id, name, description, mime, image, is_current, hidden, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)",
    ).bind(id, uid, name, description, img.mime, img.bytes, t),
  ]);
  return c.json({ badge: badgeJson({ id, owner_id: uid, name, description, created_at: t, is_current: 1, hidden: 0 }) }, 201);
});

/** Edit name/description of my current badge without changing the image. */
me.patch("/badge", async (c) => {
  const body = await readJson(c.req.raw);
  const b = await getCurrentBadge(c.env, c.get("user").id);
  if (!b) fail(404, "not_found", "You have not uploaded a badge yet");
  const name = body.name !== undefined ? str(body.name, "name", { min: 1, max: 40 }) : b.name;
  const description = body.description !== undefined ? str(body.description, "description", { max: 200, optional: true }) : b.description;
  await c.env.DB.prepare("UPDATE badges SET name = ?, description = ? WHERE id = ?").bind(name, description, b.id).run();
  return c.json({ badge: badgeJson({ ...b, name, description }) });
});

me.get("/collection", async (c) => c.json({ items: await getCollection(c.env, c.get("user").id) }));
me.get("/medals", async (c) => c.json({ items: await getMedalsOf(c.env, c.get("user").id) }));

export default me;
