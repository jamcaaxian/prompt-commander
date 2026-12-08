# Prompt Commander

一款「用提示词指挥 AI Agent 打仗」的多人对战网页游戏（像素风、2D 俯视角、战争迷雾）。

玩家不直接操作角色，而是：

1. 像拼拼图一样用节点搭建自己的 AI Agent；
2. 在对局中用简单的命令和提示词给 Agent 下指令；
3. 由 Agent 控制坦克，在 2–8 人混战里和其他玩家的 Agent 一较高下。

游戏的灵魂：**搭出最强的智能体。**

设计文档见 [docs/design.md](docs/design.md)。

## 快速开始（一台电脑当房主，朋友在局域网里联机）

需要 [Node.js](https://nodejs.org/) 24 或更新版本。

```bash
git clone https://github.com/jamcaaxian/prompt-commander.git
cd prompt-commander
npm install
npm run play
```

终端会打印几个地址，例如 `http://192.168.1.23:8787`。

- 房主自己打开 `http://localhost:8787`；
- 把局域网地址发给同一个 Wi-Fi / 内网里的朋友，他们用浏览器打开就会进同一个房间；
- 第一个进房间的人是房主，可以加内置 AI Bot、改房间设置、开始对局。

换端口：`PORT=9000 npm run play`。如果朋友打不开，检查房主电脑的防火墙是否放行了这个端口。

### 放在一台 Windows 电脑上常驻运行

用管理员 PowerShell 执行（需要已装 Git 和 Node.js 24+）：

```powershell
git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander
powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\install.ps1
```

它会安装依赖并构建、注册开机自启的计划任务「PromptCommander」（进程退出会自动重启，日志在 `C:\prompt-commander\logs\server.log`）、在防火墙里对本地子网放行 8787 端口，然后启动服务器。

以后更新到最新版：`powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\update.ps1`；只重启：同目录下的 `restart.ps1`。

## 怎么玩

1. **搭 Agent**：大厅里点「编辑 / 搭建」。左边是节点库，点一下就加到画布上；从一个接口拖到另一个接口连线。接口形状一样才能连（圆 = 观察，菱形 = 记忆，方 = 指令，三角 = 触发，六边形 = 工具）。每个节点花芯片，总预算 100。
2. **没有模型 Key**：用「新手·内置 AI」模板，开箱就能打。
3. **有模型 Key（BYOK）**：点「模型 Key」添加 Anthropic、OpenAI、DeepSeek、本地 Ollama 或任何 OpenAI 兼容接口，再用「LLM 指挥官」模板，在大脑节点里选你的模型。Key 只存在你浏览器里，开局时发给房主电脑上的服务器去调用模型，不落盘。只和信任的朋友一起玩。
4. **开局**：三选一武器（25 秒）；之后每 60 秒三选一道具（20 秒）。你没选的话，到时间用 Agent 的建议。选卡不会让 Agent 停下。
5. **常规时间 10 分钟**，之后进入加时，每秒扣 1% 最大血量，直到只剩一人。

### 对局中的操作

| 操作 | 作用 |
| --- | --- |
| Enter | 聚焦命令输入框；Esc 退出输入 |
| 输入 `/命令` | 结构化命令，反射层立刻执行，同时告诉大脑 |
| 输入普通文字 | 提示词，交给 LLM 大脑理解（内置 AI 听不懂） |
| 右键地图 | 强制移动（3 秒冷却） |
| 1 / 2 / 3 | 朝鼠标方向直接用对应道具槽 |
| 左键地图 | 标记一个点（ping） |
| Q / W / E / R | 选第 1–4 张卡（重抽在选卡面板上点按钮） |
| Tab | 收起 / 展开选卡面板 |
| Z | 近景跟随 / 全图切换；滚轮缩放 |

常用命令（对局里输入 `/help` 看全部）：

```text
/go 中央            去某处：坐标 12,30 / 补给 / 中央 / 北 南 东 西 / 敌人名
/attack 最弱        优先攻击：敌人名、颜色、最近、最弱
/use 护盾 受到攻击时  用道具，可以带目标或时机（例如 血量<30%）
/stance 潜行        激进 / 保守 / 潜行 / 游击 / 均衡
/rule 血量<30% -> 使用 修理包; 撤退
/plan 先去补给点拿道具，再绕到北边偷袭     （需要 LLM 大脑）
/cancel             取消当前移动目标和战术
```

玩家亲自下的 `/go`、`/attack` 会被保护 25 秒，内置 AI 不会马上改掉；LLM 大脑会读到你的指令，自己决定怎么执行。

阵亡后自动切到全图观战，可以看到所有 Agent 的想法。对局结束有排名和每个 Agent 的思考复盘。

## 开发

```bash
npm run dev        # 服务器（改代码自动重启）
npm run dev:client # 另开一个终端：Vite 前端热更新，打开 http://localhost:5173
npm run check      # 类型检查 + 测试 + 构建
npm test           # 只跑测试（含无头 8 Bot 整局模拟、每种武器和道具）
```

代码结构：

| 目录 | 内容 |
| --- | --- |
| `shared/` | 前后端共用：常量、地形、14 种武器、60 种道具、节点定义与模板、条件表达式、通信协议 |
| `server/game/` | 权威服务器模拟（20 tick/s）：地图生成、移动、子弹、道具效果、迷雾、加时、选卡 |
| `server/agent/` | Agent 运行时：节点图编译、反射层、战术脚本、内置 AI、LLM 调用、玩家命令解析 |
| `server/room.ts` | 单房间大厅与对局循环（WebSocket） |
| `client/` | 网页：大厅、节点搭建器、像素风渲染、对局界面 |

大部分手感数值集中在 `shared/constants.ts`（血量、速度、视野、时间）和 `shared/weapons.ts` / `shared/items.ts`，改完重启服务器即可。

## 许可证

[MIT](LICENSE)
