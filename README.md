# Swift Coding Club 社团管理平台

运行在 **Cloudflare Workers** 上的社团管理工具。后端用 **Hono**，前端用 **Astro**（静态站点），数据在 **D1**，实时聊天用 **Durable Objects**（WebSocket Hibernation）。

线上地址：<https://scc-beta.tyrepo.com>  ·  API 文档：<https://scc-beta.tyrepo.com/docs/>

## 功能

| 功能 | Web 页面 | API |
| --- | --- | --- |
| 注册 / 登录（首个注册的账号自动成为管理员） | `/register/` `/login/` | `POST /auth/register` `POST /auth/login` |
| 全员群聊（实时） | `/chat/` | `GET/POST /chat/messages`，`GET /chat/ws` |
| 每人上传一枚自己的徽章 | `/badge/` | `PUT /me/badge` |
| 勋章墙（成员徽章 / 官方勋章 / 我的收藏） | `/wall/` | `GET /badges` `GET /medals` `GET /me/collection` |
| 个人二维码，扫码加好友并互换徽章 | `/me/` `/scan/` `/add/?c=CODE` | `GET /me/qr` `POST /friends` |
| 好友列表、再次交换徽章 | `/friends/` | `GET /friends` `POST /friends/{id}/exchange` |
| 成员列表 / 个人主页 | `/members/` `/u/?id=` | `GET /users` `GET /users/{id}` |
| 管理后台 | `/admin/` | `/admin/*` |

管理后台包括：数据概览、发布群公告、成员管理（角色、禁用、重置密码、删除）、徽章审核（隐藏 / 删除）、聊天消息管理、官方勋章的创建 / 颁发 / 收回。

### 徽章与勋章

- **徽章（Badge）**：每个成员自己上传的一枚图片，代表自己。重新上传会生成新版本，好友已经收集的旧版本会保留。
- **交换**：A 扫 B 的二维码 → 两人互为好友，并且各自得到对方**当前**的徽章（存入「收藏」）。之后谁换了新徽章，可以在好友页点「交换徽章」再交换一次。
- **官方勋章（Medal）**：管理员创建并颁发给成员。
- **勋章墙** 同时展示所有成员的徽章和官方勋章。

## 目录结构

```
src/worker/            Hono API + Durable Object
  index.ts             入口：/api/v1/* 走 Hono，其余交给静态资源
  chat-room.ts         ChatRoom Durable Object（WebSocket 广播）
  auth.ts              会话 / Bearer token / CSRF
  routes/              auth, me, community, friends, chat, admin
migrations/            D1 SQL 迁移
web/                   Astro 前端（构建到 ./dist）
  public/openapi.json  OpenAPI 3.1 规范（/openapi.json）
docs/                  移动端接入文档
```

## 本地开发

```bash
npm install
```

```bash
npm run db:migrate:local
```

```bash
npm run dev          # 构建前端并启动 wrangler dev（http://localhost:8787）
```

只改前端时，可以同时运行 `npx wrangler dev` 和 `npm run dev:web`（Astro 开发服务器会把 `/api` 代理到 8787）。

## 部署

```bash
npm run db:migrate:remote
```

```bash
npm run deploy
```

`wrangler.jsonc` 里已经配置了 D1 数据库 id 和自定义域名 `scc-beta.tyrepo.com`。

GitHub Actions（`.github/workflows/deploy.yml`）会在 push 到 `main` 时自动部署，需要先在仓库里设置：

- Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`
- Variables：`DEPLOY_ENABLED=true`

### 当前线上部署说明

当前线上版本是通过 Cloudflare API 直接上传的：静态文件被打包成一个 Worker 模块，由一个小的包装层来提供访问，没有使用 Workers Assets。功能和 `wrangler deploy` 部署的完全一样。以后只要配置了 API Token（本地或 GitHub Actions），用 `npm run deploy` 部署，就会自动切换回标准的 Assets 方式，不需要改任何代码。

### 配置

| 变量 | 说明 |
| --- | --- |
| `ADMIN_USERNAMES` | 逗号分隔的用户名，这些人注册或登录时会自动成为管理员 |
| `APP_NAME` | 显示名称 |

## 移动客户端

见 [docs/MOBILE.md](docs/MOBILE.md)，以及线上的 [`/docs/`](https://scc-beta.tyrepo.com/docs/)（OpenAPI）。
