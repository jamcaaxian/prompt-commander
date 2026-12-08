# Prompt Commander

一款「动动嘴指挥小圆球打架」的多人对战网页游戏：平面马卡龙画风、2D 俯视角、战争迷雾、局域网联机。

你不直接操作角色。每个人带一个**固定的智能体**上场，你用**战术按钮**、**说人话**、**点地图**、**点道具**指挥它；它按自己的性格（莽夫 / 老六 / 军师 / 苟王）和局势自己打。智能体背后的大模型由平台统一提供，管理员配一次，所有房间的玩家共用。

设计文档见 [docs/design.md](docs/design.md)。

## 快速开始（一台电脑当服务器，朋友在局域网里联机）

需要 [Node.js](https://nodejs.org/) 24 或更新版本。

```bash
git clone https://github.com/jamcaaxian/prompt-commander.git
cd prompt-commander
npm install
npm run play
```

终端会打印几个地址，例如 `http://192.168.1.23:8787`，把局域网地址发给同一个 Wi-Fi / 内网里的朋友。

1. **注册账号**：每个人用用户名 + 密码注册。**第一个注册的人自动成为管理员。**
2. **配模型（管理员）**：大厅右上角「模型设置」，选「DeepSeek 官方」或「火山方舟」预设，填 API Key，点「保存并测试」。
   - DeepSeek 官方：`https://api.deepseek.com`，模型 `deepseek-v4-flash`
   - 火山方舟：`https://ark.cn-beijing.volces.com/api/v3`，模型填方舟控制台里的名字，例如 `deepseek-v4-1-flash-261017`
   - 默认关掉深度思考（反应快很多），可以设每人每局的调用上限。Key 只存在服务器上，不会发到别人的浏览器。
   - 不配模型也能玩：智能体只听战术按钮和关键词（「冲」「撤」「找补给」「去左上」「开盾」……），Bot 不受影响。
3. **建房间**：大厅里建一个房间（混战 / 2v2 / 3v3 / 4v4），朋友点「加入」，准备好后房主「开始对局」。组队人不够时开局用 Bot 补上。

换端口：`PORT=9000 npm run play`。数据（账号、战绩、设置）存在项目的 `data/` 目录，换位置用 `DATA_DIR=/某个目录`。朋友打不开的话，检查服务器电脑的防火墙是否放行了这个端口。

### 放在一台 Windows 电脑上常驻运行

用管理员 PowerShell 执行（需要已装 Git 和 Node.js 24+）：

```powershell
git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander
powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\install.ps1
```

它会安装依赖并构建、注册开机自启的计划任务「PromptCommander」（进程退出会自动重启，日志在 `C:\prompt-commander\logs\server.log`）、在防火墙里对本地子网放行 8787 端口，然后启动服务器。

以后更新到最新版：`powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\update.ps1`；只重启：同目录下的 `restart.ps1`。

## 怎么玩

**开打前（大厅 / 房间）**

- 选性格：莽夫（见人就冲）、老六（蹲草绕后）、军师（稳扎稳打、集火最弱）、苟王（能不打就不打，最后收割）。
- 从 15 个战术里挑 4 个带进场，会存在账号上。

**对局里**

| 操作 | 作用 |
| --- | --- |
| 点底部的战术按钮 | 让它马上换打法（冲锋、稳打、找补给、撤退保命……），20 秒内它不会自己改掉 |
| 点「自由发挥」 | 交还给它自己判断 |
| 在输入框里说话 | 比如「绕到右边草丛偷袭他」；配了模型时它会理解后执行，并回你一句 |
| 点地图 | 让它跑到那里 |
| 点道具 | 让它马上用（往哪放它自己判断） |
| Enter / Esc | 打开 / 退出输入框 |

- 开局 25 秒三选一武器（8 种），之后每 60 秒三选一道具（24 种）。不选的话到时间按智能体的推荐自动选。
- 打碎地图上的礼物盒会掉道具；草丛能藏人；冰面会滑；弹射板、传送门、传送带各有花样。三张主题地图（糖果乐园、海岛、工厂）每局随机。
- 迷雾是柔和的：地形都看得见，视野外的敌人看不到。组队时队友共享视野、不会误伤。
- 缩圈前的常规时间由房主设（3 / 5 / 10 / 15 分钟），之后安全区缩小，圈外持续掉血。
- 头顶的想法只有自己和队友看得见；喊出来的话所有人都看得见。倒下后可以看全场。
- 对局结束有名次、积分、成就和每个智能体的心路历程。积分：第 1 名 10 分、第 2 名 7 分、第 3 名 5 分、第 4 名 3 分，之后 1 分；每次击败再加 2 分。成就可以解锁新的脸和称号。

## 开发

```bash
npm run dev        # 服务器（改代码自动重启）
npm run dev:client # 另开一个终端：Vite 前端热更新，打开 http://localhost:5173
npm run check      # 类型检查 + 测试 + 构建
npm test           # 只跑测试（含 8 Bot 整局模拟、组队、每种武器和道具、账号和大厅）
```

代码结构：

| 目录 | 内容 |
| --- | --- |
| `shared/` | 前后端共用：常量、地形、8 种武器、24 种道具、战术和性格、头像和成就、通信协议 |
| `server/game/` | 权威服务器模拟（20 tick/s）：三种主题地图、移动、子弹、道具、迷雾、缩圈、选卡 |
| `server/agent/` | 固定智能体：规则战术层、关键词理解、大模型调用、连招脚本 |
| `server/` | 账号和数据库（`db.ts`、`auth.ts`、`api.ts`）、大厅（`lobby.ts`）、房间和对局循环（`room.ts`） |
| `client/` | 网页：登录、大厅、房间、资料、排行榜、模型设置；`client/src/scene/` 是 Phaser 4 战场 |

大部分手感数值集中在 `shared/constants.ts`（血量、速度、视野、时间）和 `shared/weapons.ts` / `shared/items.ts`，改完重启服务器即可。

## 许可证

[MIT](LICENSE)
