# migration/fork-pending

本目录暂存 fork 在 v0.20 时代自研、尚未移植到 upstream v1.0 架构的代码。

- 来源分支：`feat/conversation-agent`（完整实现与 Git 历史均在该分支）
- 合并基线：`upstream/main` a848b46（v1.0.0）
- 路径规则：
  - Git 能识别 1.0 目标路径的文件，按目标路径存放。例如
    `migration/fork-pending/packages/server/src/install-mcp.ts` 对应
    `packages/server/src/install-mcp.ts`。
  - 无法确定 1.0 落点的旧架构文件（`web/`、`docs/` 下的 fork 新增文件）放在
    `migration/fork-pending/legacy/` 下，保留原始路径。
  - 依赖旧 `web/` 目录的服务端模式部署文件（`server/`、`Dockerfile.server`、
    `docker-compose.local*.yml`、`.env.example`）和旧 CI（`.github/workflows/ci.yml`）
    同样暂存在 `legacy/` 下。
- 移植时：将文件放回目标路径，并按其 import 补回依赖的 fork 模块（这些模块在
  `feat/conversation-agent` 上仍有完整版本）。
- 注意：这些文件当前不参与 workspace 构建，因此不影响 1.0 基础工程。

## 移植进度

- [x] 第一批：纯逻辑层（2026-11-29，ca36313）
  - `packages/workbench/src/lib/conversation-agent/` 12 个模块 + `lib/canvas/canvas-layout-planner.ts`
  - 9 个测试迁移到 node:test，新增 138 个用例全部通过
  - 依赖会话 store 的 `session-isolation.test.ts`、`formatSessionTitle` 与多会话隔离用例留到第四批
- [x] 第二批：画布工具适配（2026-11-29）
  - `lib/conversation-agent/canvas-tools.ts`：8 个 `canvas_*` 工具改为适配 1.0 的 `canvasContext.applyOps`（异步提交），并同步刷新 store 快照
  - `tests/canvas-agent-tools.test.ts`：13 个用例，含布局规划与 8 个工具
  - `tools.ts` 中 `generate_image`/`edit_image`/`apply_prompt` 的分发逻辑留到第三批
- [x] 第三批：生图/改图与 `apply_prompt` 适配（2026-11-29）
  - `lib/conversation-agent/tools.ts`：`generate_image`/`edit_image` 接入 1.0 的 `requestGeneration`/`requestEdit` + `uploadImage`，保留重试与模型降级
  - `apply_prompt` 更新配置后通过可注册的 opener 打开 1.0 创作页（`/create?prompt=...&type=...&run=...`）
  - GIF 动图暂不支持（1.0 模型运行时没有输出参数）：工具返回明确错误，系统提示词同步说明；待第六批服务端模式恢复
  - `tests/generation-tools.test.ts`：10 个用例
- [x] 第四批：会话/任务状态与 localforage 数据迁移（2026-11-29）
  - 会话统一并入 1.0 `use-agent-chat-store`：`lib/conversation-agent/chat-store.ts` 负责 `AgentMessage` ↔ `AgentChatItem` 互转、追加消息、自动命名与线程选择
  - 完整消息存于 item 的 `agentMessage` 扩展字段；1.0 的 chatItem schema 为 passthrough，可随 chat 记录正常持久化/同步
  - 运行态（流式文字、runningTool、步骤、参考图、草稿、大图预览）拆到 `stores/use-conversation-run-store.ts`，按会话隔离，不再写入全局会话 store
  - 旧 localforage `agent_conversations` 中的 canvas 会话按 `canvasProjectId` 迁移为 1.0 线程，用 localStorage 标记保证幂等；旧 chat 会话无项目归属，暂不迁移
  - 图片队列/批量任务恢复依赖 fork 服务端队列，1.0 生图请求为阻塞式且不暴露任务 ID，留到第六批服务端模式重写
  - `tests/conversation-session-adapter.test.ts`：13 个用例（标题提炼、消息互转、持久化、迁移、运行态隔离）
- [x] 第五批：画布对话面板 UI（并入画布 Agent 面板）（2026-11-30）
  - 在 1.0 Agent 面板新增「助手」标签，保留原生聊天/历史/MCP，不改动原有入口
  - 面板使用 1.0 的 shadcn/ai-elements 组件重写，移除 antd 与 i18n 依赖
  - `services/api/conversation.ts` 通过 1.0 调用脚本走文本工具协议；`runAgentTurn` 接入生图、改图、`apply_prompt` 与画布工具
  - 会话复用第四批的 1.0 chat store；运行态按线程隔离，并在运行期间锁定原生聊天与历史删除，避免并发写同一会话
  - 历史中选中带 `agentMessage` 的线程会自动回到「助手」标签；旧 canvas 会话在打开项目时自动迁移
  - `apply_prompt` 通过路由 opener 打开创作页，不再整页刷新
  - `tests/conversation-presentation.test.ts`：5 个工具卡片文案用例；开发预览已验证标签、空态、消息、错误态与历史跳转
- [ ] 第六批：服务端模式重写（Express/FsStorage）

## 验证基线（2026-11-29，upstream a848b46）

- 通过：`pnpm build:web`、`build:cli`、`build:node-plugins`、`lint:plugins`、`apps/docs types:check`
- 通过：`packages/server` 测试 3/3、`packages/plugin-sdk` 测试 13/13
- 上游基线问题（非合并引入）：`packages/workbench` 测试 216/220，4 个失败；
  `lint:boundaries` 报 6 个 `fflate` 依赖违规。以上文件与 upstream/main 逐字节一致。
