# 移动客户端接入指南

Web 端和移动端使用同一套 REST API：`https://scc-beta.tyrepo.com/api/v1`。
完整的接口定义见 OpenAPI 规范 [`/openapi.json`](../web/public/openapi.json)，线上可以在 `/docs/` 浏览。可以用 `swift-openapi-generator` 直接生成 Swift 客户端。

## 约定

- **版本**：所有接口都在 `/api/v1` 下。有不兼容的改动时会新开 `/api/v2`，`v1` 会继续保留。
- **格式**：请求和响应都是 JSON（上传图片用 `multipart/form-data`）。字段名是 camelCase。
- **时间**：Unix 毫秒时间戳（`Int64`）。
- **错误**：非 2xx 的响应统一是 `{ "error": { "code": "invalid_credentials", "message": "..." } }`。请根据 `code` 处理逻辑，`message` 只用来展示。
- **分页**：列表接口返回 `nextCursor`（字符串或 `null`）。取下一页时原样传回 `?cursor=`。聊天记录用的是消息 id（`before` / `after`）。
- **图片**：`imageUrl` / `badgeImageUrl` 是相对路径，需要拼上服务器的 origin。图片内容永不变化（换图会换 id），可以永久缓存。图片接口不需要鉴权。

## 鉴权

```http
POST /api/v1/auth/login
Content-Type: application/json

{ "login": "alice", "password": "••••••••", "client": "app" }
```

返回 `{ token, expiresAt, user }`。把 `token` 存进 Keychain，之后的每个请求都带上：

```http
Authorization: Bearer <token>
```

- Token 有效期 30 天（见 `expiresAt`）。收到 `401` 就回到登录页。
- `403 account_disabled` 表示账号被管理员禁用。
- 退出登录：`POST /auth/logout`。
- 用 Bearer token 的请求不受 CSRF 检查影响，CSRF 检查只针对 Web 的 Cookie。

## 二维码加好友

- `GET /me/qr` 返回 `{ code, url, deepLink }`。在客户端把 **`url`** 渲染成二维码（例如用 CoreImage 的 `CIQRCodeGenerator`）。这样即使对方没装 App，用系统相机扫码也能打开网页版完成添加。
- 建议 App 注册：
  - Universal Link：`https://scc-beta.tyrepo.com/add/?c=CODE`（需要在服务器上提供 `/.well-known/apple-app-site-association`，把文件放到 `web/public/.well-known/` 下即可）
  - 自定义 scheme：`swiftclub://add?c=CODE`
- 扫码后，直接把**扫到的完整文本**传给服务器，服务器会自己解析 URL、deep link 或纯 code：
  1. `GET /friends/lookup?code=<扫到的文本>` → 预览对方的资料（可选）
  2. `POST /friends { "code": "<扫到的文本>" }` → 成为好友并交换徽章
- 响应里的 `exchange.received` 是你这次新得到的徽章，可以用来做获得徽章的动画。`exchange.given` 是对方得到的你的徽章。
- 重新生成二维码：`POST /me/friend-code/rotate`（旧码立即失效）。

## 徽章上传

```http
PUT /api/v1/me/badge
Content-Type: multipart/form-data

image=<PNG/JPEG/WebP/GIF，≤ 512 KB>
name=Optional 守护者
description=...
```

建议在客户端先裁剪成正方形，压缩到 512×512 的 JPEG/WebP 再上传。只改名称或描述用 `PATCH /me/badge`（JSON）。

## 群聊

1. 进入聊天页：`GET /chat/messages?limit=50`（按时间升序排列；`hasMore` 为真时可以用 `before=<最早一条的 id>` 继续往前翻）。
2. 建立 WebSocket：`wss://scc-beta.tyrepo.com/api/v1/chat/ws`
   - 能设置请求头时用 `Authorization: Bearer <token>`（`URLSessionWebSocketTask` 支持），否则用 `?token=<token>`。
3. 服务器推送的事件：

| type | 字段 | 说明 |
| --- | --- | --- |
| `hello` | `online` | 连接成功 |
| `message` | `message` | 新消息（结构同 `Message`） |
| `message_deleted` | `id` | 消息被删除 |
| `presence` | `online` | 在线人数变化 |
| `pong` | — | 心跳回复 |

4. 每 25 秒发送一次 `{"type":"ping"}`。
5. 发消息走 REST：`POST /chat/messages { content, clientId }`。`clientId` 可以填本地生成的 UUID，用于本地乐观显示后去重（你自己发的消息也会通过 WebSocket 推回来）。
6. 断线重连后，调用 `GET /chat/messages?after=<本地最新的 id>` 补齐断线期间的消息。

## 推荐的 Swift 模型

```swift
struct User: Codable, Identifiable {
    let id: String
    let username: String
    let displayName: String
    let role: String          // "member" | "admin"
    let bio: String
    let createdAt: Int64
    let badgeImageUrl: String?
}

struct Badge: Codable, Identifiable {
    let id: String
    let ownerId: String
    let name: String
    let description: String
    let imageUrl: String
    let createdAt: Int64
}

struct Message: Codable, Identifiable {
    let id: Int
    let content: String
    let clientId: String?
    let createdAt: Int64
    let user: User
}

struct APIError: Codable, Error {
    struct Body: Codable { let code: String; let message: String }
    let error: Body
}
```

## 后续可以扩展的方向

- 推送通知：新增 `POST /me/devices { apnsToken }`，然后在 `POST /chat/messages` 里调用 APNs。
- 头像：目前使用当前徽章作为头像（`badgeImageUrl`）。
- 新功能统一加在 `/api/v1` 下面，**只新增字段，不删除或修改已有字段**，保证老版本客户端能继续使用。
