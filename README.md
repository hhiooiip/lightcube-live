# 第七届光立方大赛 · 决赛答辩现场进度站

一个面向参赛选手的实时答辩进度网站：**选手打开即看，无需登录**；当前组显示为“答辩中”，其后紧跟的两支预备队伍都显示“即将开始”。右上角登录管理员后，由管理员**手动**切换当前组别、中场休息或结束，所有已打开的页面会立即同步。

> 进度**不会自动跳组**。是否进入下一组、何时进入下一组，完全由管理员在控制台手动点击“下一组”或直接选择组别决定。

## 在线访问（GitHub Pages）

- 公网网页：<https://hhiooiip.github.io/lightcube-live/>
- 源码仓库：<https://github.com/hhiooiip/lightcube-live>

GitHub Pages 是纯静态托管，没有后端。页面打开时会自动探测同源 `/api/state`：探测不到时进入**静态实时模式**——通过公共 MQTT 通道（`wss://broker.emqx.io:8084/mqtt`）同步进度，管理员更新使用 ECDSA P-256 签名，页面端用内置公钥验签，伪造的进度消息会被忽略。

- 静态版管理员密码与本地版相同，密码只用于在浏览器本地解密签名私钥，不会发送到任何服务器。
- 静态版不再显示在线人数（纯静态 + 公共 Broker 无法精确统计）；本地 Node / Cloudflare 接口仍会返回在线人数供其他用途。
- 公共 MQTT Broker 属于尽力而为的公共服务；如果现场网络对它有拦截，或需要最稳妥的 100 人同时查看，请使用下面的本地局域网方案。

## 功能

- **选手查看模式（默认，极简）**
  - 只显示两块核心信息：**这一组**（组号、队名、队长、队伍编号、抽签序号）与**后面两支预备队伍**
  - 当前组处于“答辩中”时，后面的两支预备队伍都标为“即将开始”；每前进一组，预备席位整体向后顺延
  - “共 16 支队伍”是一个可点击入口：点开才显示完整答辩顺序，默认收起
  - 实时同步状态；不显示进度条与统计卡片
  - 手机上一屏即可看完“当前组 + 两支预备队伍”，自适应桌面与手机
- **管理员模式（右上角登录）**
  - 现场状态：即将开始 / 答辩中 / 中场休息 / 已结束
  - 当前组别：上一组 / 下一组按钮、下拉直接选择任意组
  - **切换组别自动进入“答辩中”**：点“下一组 / 上一组”或下拉选组后，状态自动变为答辩中，不需要再单独点“答辩中”
  - 当前组之后的两支队伍自动标为“即将开始”（预备队伍）；例如第 08 组答辩中时，第 09、10 组都是即将开始；切到第 09 组后，第 10、11 组变成即将开始
  - 最后一组时“下一组”按钮自动变为“结束”，点击后进入“已结束”状态
  - 键盘 `←` `→` 快捷切换（不在输入框内时），同样自动进入“答辩中”
  - 所有改动实时同步给所有打开的页面；本地 / Cloudflare 版持久化到存储，静态版保存在管理员浏览器缓存并通过新打开页面时的同步请求补发
- **工程**
  - 本地 Node：零第三方依赖，原生 HTTP + SSE
  - GitHub Pages：纯静态 + 自托管 `mqtt.min.js` + 签名状态同步
  - Cloudflare Worker：Worker + Durable Object + 静态资源（备用公网方案）
  - 单文件数据源，不接数据库

## 本地运行（现场约 100 人推荐）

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

当前数据来自《第七届光立方大赛决赛答辩顺序表.xlsx》，共 16 支队伍。修改后需要同步更新部署：本地重启即可；GitHub Pages 需要更新 `gh-pages` 分支的对应文件（见下节）。

## 部署与更新

### GitHub Pages（免服务器）

`main` 分支保存完整源码，`gh-pages` 分支只保存 `public/` 里的静态文件（根目录含 `.nojekyll`）。页面地址：

<https://hhiooiip.github.io/lightcube-live/>

更新方式：

1. 修改 `main` 分支的 `public/` 文件并提交；
2. 把 `public/` 的内容同步到 `gh-pages` 分支根目录并推送（可以直接在 GitHub 网页的 `gh-pages` 分支里改文件，或使用 Git 同步）；
3. 等待 GitHub Pages 自动构建（约 1 分钟）。

静态模式的签名配置在 `public/js/static-config.js`：包含 MQTT 地址、频道、公钥、初始状态的签名，以及用管理员密码（PBKDF2 + AES-GCM）加密的私钥。更换管理员密码或频道时重新生成该文件，并同时同步到 `gh-pages`。

> 说明：`gh-pages` 上的旧版本页面可能被浏览器缓存，建议更新后在链接后加 `?v=2` 之类的参数，或等待几分钟再让选手打开。

### Cloudflare Worker（备用公网）

仓库自带 `wrangler.jsonc` 与 `src/worker.js`：

```bash
npx wrangler deploy --temporary   # 临时预览账号，需在提示时限内认领
# 或
npx wrangler login && npm run deploy
```

部署完成后首次点击“管理员登录”设置密码，或调用 `POST /api/admin/setup` 初始化。

实测 `*.workers.dev` 在部分国内网络不可直连（DNS 解析异常 / 连接超时）；如用于公网请绑定自己的可访问域名，或让远程选手使用可访问的网络。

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

- 本地 Node 用 SSE 长连接广播；Cloudflare 版本由单个 Durable Object 持有状态并通过 SSE 向所有连接广播，状态持久化在 Durable Object Storage。
- 静态 GitHub Pages 模式不使用 SSE：管理员发布签名后的状态到 MQTT `lightcube/<channel>/state`；新打开的页面连接后向 `lightcube/<channel>/hello` 发送同步请求，管理员（或持有最新签名状态的其他页面）回复最新状态。
- 静态模式密码：PBKDF2-SHA256（210000 次）派生 AES-GCM 密钥解密 ECDSA P-256 私钥；页面端仅持有公钥，无法伪造签名。
- 本地 / Cloudflare 登录态为 30 天有效的随机 Token，保存在 HttpOnly / SameSite=Lax Cookie 中；密码以随机盐 + SHA-256 摘要存储。连续 5 次密码错误限速 15 秒。
- 在线人数按当前 SSE 连接数统计；心跳每 20 秒一次，断线浏览器由 `EventSource` 自动重连。

## 目录结构

```text
public/
  index.html              选手查看页 / 管理员弹窗 / 底部控制台
  styles.css              全部视觉样式与响应式
  js/teams.js             16 支队伍数据
  js/app.js               页面渲染、SSE / 静态 MQTT、管理员交互
  js/static-config.js     静态模式签名配置（加密私钥 + 公钥 + 初始签名）
  js/vendor/mqtt.min.js   自托管 MQTT 浏览器客户端
  fonts/                  Sora 展示字体（自托管）
  favicon.svg
src/
  shared.js               前后端共用的校验、密码摘要、Cookie 工具
  core.js                 与存储无关的接口核心（Node 与 Worker 共用）
  worker.js               Cloudflare Worker 入口
  live-room.js            Durable Object：SSE 广播与状态存储
server.js                 本地 Node 服务（静态文件 + API + SSE）
wrangler.jsonc            Cloudflare 配置
```

> GitHub Pages 的 `gh-pages` 分支由 `public/` 生成，不包含服务端代码与本地数据文件。

## 动效与响应

- 切换组别时只对“当前组卡片”和“预备队伍卡片”做约 240ms 的淡入、位移与尺寸过渡（View Transitions API），页面其余部分即时更新，避免整页闪动
- 不支持 View Transitions 的浏览器自动降级为 CSS 淡入动画；开启“减少动态效果”（`prefers-reduced-motion`）时直接切换，不做位移动画
- GitHub Pages 静态模式使用乐观更新：管理员点击后本地界面立即切换（实测约 6ms），之后异步等待签名状态发布确认；发布失败会自动回滚并提示
- 按钮补充按压缩放反馈，队伍列表的状态颜色、描边和标签平滑过渡

## 设计说明

视觉采用极简的浅色信息卡风格：浅灰背景、白色卡片、深色文字，只保留一个蓝色作为强调色（中场休息为琥珀色、结束为中性灰）；不使用霓虹光效、动态立方体或彩虹渐变。页面默认只保留“这一组”和“两支即将开始的预备队伍”两张信息卡，完整队伍顺序通过“共 16 支队伍”点击展开，手机一屏可读完当前进度，并适配 390px 宽手机。设计不依赖任何外部 CDN、统计脚本或远程图片；静态模式只连接 MQTT Broker，不加载第三方字体或脚本。

## License

MIT
