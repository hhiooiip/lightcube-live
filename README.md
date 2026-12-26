# 第七届光立方大赛 · 决赛答辩现场进度站

一个面向现场观众的实时进度网站：**观众打开即看，无需登录**；右上角登录管理员后，由管理员**手动**切换“当前第几组 / 下一组 / 中场休息 / 已结束”，所有正在观看的页面会立即同步。

> 进度**不会自动跳组**。是否进入下一组、何时进入下一组，完全由管理员在控制台手动点击“下一组”或直接选择组别决定。

## 功能

- **观众观看模式（默认）**
  - 大号显示“当前第几组”、队伍名称、队伍编号、抽签序号、队长
  - 16 段实时进度条、已完成 / 待答辩数量、百分比
  - “接下来”预告卡片与完整 16 组答辩顺序
  - 在线观看人数、实时同步状态
  - 自适应手机 / 平板 / 电脑 / 现场大屏
- **管理员模式（右上角登录）**
  - 现场状态：即将开始 / 答辩中 / 中场休息 / 已结束
  - 当前组别：上一组 / 下一组按钮、下拉直接选择任意组
  - 最后一组点“下一组”自动进入“已结束”状态
  - 键盘 `←` `→` 快捷切换（不在输入框内时）
  - 所有改动通过 SSE 实时广播给全部观众，并持久化保存
- **工程**
  - 零第三方运行时依赖
  - 本地：Node.js 原生 HTTP 服务 + SSE
  - 公网：Cloudflare Worker + Durable Object + 静态资源，一套前端两种后端
  - 单文件数据源，不接数据库

## 本地运行

需要 Node.js 20+（推荐 22/24）。

```bash
# 首次启动时通过环境变量指定管理员密码（至少 8 位）
ADMIN_PASSWORD='你的管理员密码' npm start
# Windows PowerShell:
# $env:ADMIN_PASSWORD='你的管理员密码'; npm start
```

启动后终端会打印：

- 本机访问：`http://localhost:3000`
- 局域网访问：`http://<本机局域网IP>:3000`（现场同一 Wi-Fi 下约 100 人可直接用这个地址访问）

如果未设置 `ADMIN_PASSWORD`，首次点击右上角“管理员登录”会进入“设置管理员密码”界面，由第一个设置的人确定密码。**请先自己完成设置，再把网址发出去。**

数据保存在 `.data/store.json`（已加入 `.gitignore`），重启不丢进度。

> 现场局域网访问需要系统防火墙放行 Node.js / 3000 端口；建议现场同时准备一个热点或确保 AP 隔离已关闭。

## 公网部署（Cloudflare，可选）

仓库自带 `wrangler.jsonc` 与 `src/worker.js`。无需服务器，静态页面 + 实时接口 + 持久化都在 Cloudflare 上：

```bash
# 方式 A：临时预览账号（无需登录，会生成可认领链接，需在提示时限内到 Cloudflare 认领）
npx wrangler deploy --temporary

# 方式 B：部署到自己的 Cloudflare 账号（推荐长期使用）
npx wrangler login
npm run deploy
```

部署完成后：

1. 打开站点，点击右上角“管理员登录”，首次会要求设置管理员密码（至少 8 位）。
2. 也可以在分享前用接口初始化密码：

```bash
curl -X POST https://<你的域名>/api/admin/setup \
  -H 'Content-Type: application/json' \
  -d '{"password":"你的管理员密码"}'
```

### 重要：公网域名可达性

- 实测 `*.workers.dev` 在部分国内网络无法直连（DNS 解析异常 / 连接超时）。临时预览域名或默认 `workers.dev` 域名**不一定适合直接发给现场观众**。
- 如需稳定的公网访问，建议用自己的 Cloudflare 账号部署，并在 Cloudflare 后台给 Worker 绑定一个可正常访问的自定义域名；或者让远程观众使用可访问该域名的网络。
- 现场约 100 人观看时，最稳的方案仍是**本地 Node 服务 + 同一 Wi-Fi 局域网访问**（见上一节），完全不依赖公网。
- 纯静态的 GitHub Pages 没有共享状态后端，无法让 100 个观众实时看到管理员手动切换的同一进度，因此本项目只把 GitHub 作为源码仓库，不把纯静态 Pages 作为实时版方案。

## 修改队伍名单

编辑 `public/js/teams.js`：

```js
{ order: 8, draw: 10, code: "4", name: "无创·立方光年（NCLY）", leader: "宋承轩" }
```

- `order`：答辩顺序（第几组）
- `draw`：抽签序号
- `code`：队伍编号
- `name`：队伍名称
- `leader`：队长

当前数据来自《第七届光立方大赛决赛答辩顺序表.xlsx》，共 16 支队伍。若临时有队伍调整，修改后重新部署即可；接口会校验组别在 1..16 范围内。

## 实时与接口

| 方法与路径 | 说明 | 鉴权 |
| --- | --- | --- |
| `GET /api/state` | 当前进度、是否已设管理员、在线人数 | 否 |
| `GET /api/stream` | SSE 实时流：`state` / `presence` 事件 | 否 |
| `GET /api/admin/session` | 当前登录态 | Cookie |
| `POST /api/admin/setup` | 首次设置管理员密码 | 仅未设置时可用 |
| `POST /api/admin/login` | 管理员登录，写入 HttpOnly Cookie | 否 |
| `POST /api/admin/logout` | 退出登录 | Cookie |
| `PATCH /api/state` | 更新 `{ current?, status? }` 并广播 | 管理员 Cookie |

状态值：`upcoming`（即将开始）/ `ongoing`（答辩中）/ `break`（中场休息）/ `finished`（已结束）。

实现说明：

- 本地 Node 服务用 SSE 长连接广播；Cloudflare 版本由单个 Durable Object 持有状态并通过 SSE 向所有连接广播，状态持久化在 Durable Object Storage。
- 在线人数按当前 SSE 连接数统计；心跳每 20 秒一次，断线浏览器会由 `EventSource` 自动重连。
- 登录态为 30 天有效的随机 Token，保存在 HttpOnly / SameSite=Lax Cookie 中；密码以随机盐 + SHA-256 摘要存储，不保存明文。
- 连续 5 次密码错误会限速 15 秒。

## 目录结构

```text
public/
  index.html        观众页 / 管理员弹窗 / 底部控制台
  styles.css        全部视觉样式与响应式
  js/teams.js       16 支队伍数据
  js/app.js         页面渲染、SSE、管理员交互
  fonts/            Sora 展示字体（自托管）
  favicon.svg
src/
  shared.js         前后端共用的校验、密码摘要、Cookie 工具
  core.js           与存储无关的接口核心（Node 与 Worker 共用）
  worker.js         Cloudflare Worker 入口
  live-room.js      Durable Object：SSE 广播与状态存储
server.js           本地 Node 服务（静态文件 + API + SSE）
wrangler.jsonc      Cloudflare 配置
```

## 设计说明

视觉以“光立方”为母题：深空底色、青紫极光、CSS 3D 发光立方体与光轨；信息层级优先保证现场远距离可读性（超大组号 + 高对比队名），并适配 390px 宽手机。设计不依赖任何外部 CDN、统计脚本或远程图片，断外网时只要服务器可达仍可完整显示。

## License

MIT
