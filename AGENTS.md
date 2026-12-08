# 给 AI 编程助手的说明

## 先读

- [docs/architecture.md](docs/architecture.md)：四个服务和共享包各管什么、数据怎么走、哪些规矩不能破。
- [CONTEXT.md](CONTEXT.md)：术语。代码、界面文案和文档用同一套词。
- [docs/adr/](docs/adr/)：改工具链、部署、服务边界、账号和安全相关的东西之前，先读对应的决策记录；推翻一条决策要写新的 ADR。
- [docs/ROADMAP.md](docs/ROADMAP.md)：现在在第几步，下一步做什么。

## 工作方式

- 在 `develop` 分支上工作，`main` 只在发版时合入。提交信息用 Conventional Commits，摘要写中文。
- 用仓库根目录的 pnpm。提交前跑 `pnpm check`（格式、oxlint 类型感知检查、类型、测试、构建），每一步都要过。
- 依赖版本只写在 `pnpm-workspace.yaml` 的 catalog 里；新依赖要发布满 14 天才能装（`minimumReleaseAge`）。
- 界面用 shadcn/ui（base-luma 风格），组件放在 `packages/ui`，用 `pnpm --filter @pc/ui exec shadcn add <组件>` 加（CLI 版本跟着 catalog），不手抄；CLI 顺手加进来的依赖要看一眼，用不到的删掉。
- 服务端返回的数据在 `packages/protocol` 里用 zod 定义，前端按同一个 schema 校验；不要用 `as` 断言绕过类型。
- 只返回错误码，给人看的文案在前端（`packages/ui/src/lib/error-text.ts`）。
- 数据库结构改在 `packages/db/src/schema.ts`，然后 `pnpm db:generate` 生成迁移，迁移文件一起提交，已发布的迁移不再改。
- 密钥（模型、支付、语音）只能由管理员在后台录入，存库时用 `SECRETS_KEY` 加密；永远不写进代码、日志、提交和镜像。
- Windows 脚本（`deploy/windows/*.ps1`）只用 ASCII：Windows PowerShell 5.1 把不带 BOM 的文件当 ANSI 读。
- 没有明确授权时，不提交、不推送、不发布、不动服务器和仓库设置。
