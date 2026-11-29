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
  - GIF 动图在第六批恢复：`generate_image` 支持 `format: "gif"`，通过宿主服务端的异步图片队列生成
  - `tests/generation-tools.test.ts`：10 个用例
- [x] 第四批：会话/任务状态与 localforage 数据迁移（2026-11-29）
  - 会话统一并入 1.0 `use-agent-chat-store`：`lib/conversation-agent/chat-store.ts` 负责 `AgentMessage` ↔ `AgentChatItem` 互转、追加消息、自动命名与线程选择
  - 完整消息存于 item 的 `agentMessage` 扩展字段；1.0 的 chatItem schema 为 passthrough，可随 chat 记录正常持久化/同步
  - 运行态（流式文字、runningTool、步骤、参考图、草稿、大图预览）拆到 `stores/use-conversation-run-store.ts`，按会话隔离，不再写入全局会话 store
  - 旧 localforage `agent_conversations` 中的 canvas 会话按 `canvasProjectId` 迁移为 1.0 线程，用 localStorage 标记保证幂等；旧 chat 会话无项目归属，暂不迁移
  - 图片队列/批量任务在第六批由服务端模式接管；1.0 本地模式仍是阻塞式请求
  - `tests/conversation-session-adapter.test.ts`：13 个用例（标题提炼、消息互转、持久化、迁移、运行态隔离）
- [x] 第五批：画布对话面板 UI（并入画布 Agent 面板）（2026-11-30）
  - 在 1.0 Agent 面板新增「助手」标签，保留原生聊天/历史/MCP，不改动原有入口
  - 面板使用 1.0 的 shadcn/ai-elements 组件重写，移除 antd 与 i18n 依赖
  - `services/api/conversation.ts` 通过 1.0 调用脚本走文本工具协议；`runAgentTurn` 接入生图、改图、`apply_prompt` 与画布工具
  - 会话复用第四批的 1.0 chat store；运行态按线程隔离，并在运行期间锁定原生聊天与历史删除，避免并发写同一会话
  - 历史中选中带 `agentMessage` 的线程会自动回到「助手」标签；旧 canvas 会话在打开项目时自动迁移
  - `apply_prompt` 通过路由 opener 打开创作页，不再整页刷新
  - `tests/conversation-presentation.test.ts`：5 个工具卡片文案用例；开发预览已验证标签、空态、消息、错误态与历史跳转
- [x] 第六批：服务端模式重写（Express/FsStorage）（2026-11-30）
  - `packages/server/src/hosted/`：新增 hosted 入口，沿用 1.0 的 Express + `FsStorage`，不改动本地 `serve` 的 127.0.0.1 边界
  - 渠道、访客指纹、额度账本、管理 API、静态网页与 `/config.js` 均在服务端完成；渠道密钥加密后写入私有配置，接口只返回 `hasApiKey`
  - 中转支持渠道白名单、密钥注入、额度预留/结算/退款、429 提示、文本请求原样透传，以及 ChatGPT2API `/api/image-tasks` 异步协议适配
  - 客户端接入服务端渠道、额度展示与全部外网请求中转；`quota-indicator` 展示当日/本周用量
  - 管理后台：`/admin` 独立入口，含登录、概览、渠道与模型、额度策略四个面板；不启动画布存储与插件运行时
  - GIF 与异步图片队列：`generate_image` 可传 `format: "gif"`、`frame_count`、`frame_duration_ms`，提交后在单次请求内轮询任务直至出图；画布节点仍只生成静态图
  - CLI 新增 `infinite-canvas hosted`，默认监听 `0.0.0.0`，默认数据目录 `~/.infinite-canvas/hosted`
  - 现行限制：hosted 模式的图片上游按 fork 的 ChatGPT2API `/api/image-tasks` 异步协议适配，普通 OpenAI 兼容图片渠道暂不适用；文本请求不受影响
  - 暂留 6B：管理后台的用量明细/访客管理与改密、图片任务持久化与刷新后恢复、批量任务恢复、部署文档与 CI
- [x] 第六批 6B：管理后台明细、图片任务恢复与部署（2026-11-30）
  - 管理后台新增「用量统计」「访客管理」「站点设置」三个面板：按天用量与最近请求、访客搜索/详情/封禁/重置今日·本周·全部额度、站点公告、模型切换开关、各用途默认模型、用量保留天数与管理员改密
  - 新增 `/api/admin/usage`、`/clients`、`/clients/:id`、`/clients/:id/block`、`/clients/:id/reset-quota`、`/quota/reset-all`、`/settings` 与改密路由；封禁、重置、设置保存与改密都会写审计日志
  - 图片任务持久化：`services/hosted/tasks.ts` 把任务与上游任务 ID 写入 localStorage，刷新页面后恢复轮询；轮询按活跃任务数退避（2.5–20 秒），超时 10 分钟后标记失败，完成后把结果写入浏览器素材库
  - 创建页每个槽位使用独立任务，画布节点通过任务绑定恢复，因此刷新或重新打开画布可逐项恢复批量结果；服务端不保存图片，任务结果以 `/api/assets/images/<key>` 复用浏览器 IndexedDB
  - 站点设置关闭「允许访客切换模型」后，模型选择器变为只读文案，请求使用默认模型
  - 部署：新增多阶段 `Dockerfile.hosted`（pnpm deploy、非 root、`/data` 卷）、`docker-compose.hosted.yml`、`.env.hosted.example`、`apps/docs/.../development/hosted-mode.mdx` 与 `.github/workflows/verify.yml`
  - 限制：只有 `openai-image` 脚本 + http(s) 渠道走可恢复的直连任务；其它调用方式刷新后会标记为 `interrupted` 并提示重新生成
- [x] 第七批：创作页高频补齐（2026-11-30）
  - 生成前提示词优化：图片模式且没有参考图时，点「生成」先用当前文本模型改写提示词，弹窗展示原文与可编辑结果；确认后按优化结果生成，也可选择原文或取消；优化失败自动按原文生成，优化期间可点按钮中断
  - 生成记录「复用」同时恢复模型与生成参数，「重新生成」使用记录里的参数覆盖当前设置；图片记录恢复清晰度/尺寸/张数，视频记录恢复分辨率/尺寸/秒数/音频与水印开关，音频记录恢复音色/格式/语速，旧记录缺少 `config` 时退回展示字段
  - 参考图缩略图增加顺序编号与左右移动按钮，顺序决定 `@图片N` 编号与传给模型的参考图次序
  - 新增 `lib/prompt-optimize.ts`、`lib/reference-order.ts`、`services/api/prompt-optimize.ts`、`components/prompt-optimize-dialog.tsx`

## 第六批验证（2026-11-30）

- 通过：`packages/server` 测试 12/12（含新增 hosted 集成测试 9 个：渠道密钥、访客额度、中转注入、GIF 任务轮询、429 与失败退款）
- 通过：`call-scripts` + `generation-tools` 195/195；`pnpm build:web`、`pnpm build:cli`
- 通过：`shared`、`model-runtime` 类型检查；新增 hosted/admin/GIF 文件在 `server`、`workbench`、`apps/web`、`apps/cli` 中无新增类型错误
- 冒烟：mock 上游验证密钥注入、额度响应头、GIF 异步任务轮询；浏览器验证 `/admin` 登录、概览、渠道与模型、额度策略及保存
- 基线问题（与 upstream 一致，非本批引入）：`workbench` 397/401，4 个插件构建产物相关失败；`lint:boundaries` 6 个 `shared` 依赖违规；`server/src/server/models.ts` 等既有类型错误

## 第六批 6B 验证（2026-11-30）

- 通过：`packages/server` 测试 15/15（新增用量/访客/设置/改密集成测试 3 个）；`hosted-image-tasks` + `generation-tools` + `call-scripts` 199/199
- 通过：`shared`、`model-runtime` 类型检查；`pnpm build:web`、`pnpm build:cli`
- 冒烟：浏览器登录 `/admin`，验证用量统计、访客列表/详情/封禁、站点设置保存与 bootstrap 回读；关闭模型切换后创作页显示「使用站点默认模型」；mock 上游提交图片任务，任务运行中刷新页面后继续轮询并展示恢复结果
- 未执行：Docker 镜像实际构建（仅本地验证 `pnpm --filter @basketikun/infinite-canvas deploy --prod` 产物完整）；GitHub Actions 需推送后由远端执行
- 基线问题不变：`workbench` 397/401、`lint:boundaries` 6 个 `shared` 依赖违规、`server/src/server/models.ts` 等既有类型错误

## 第七批验证（2026-11-30）

- 通过：`workbench` 新增单测 13/13（提示词清理、参考图排序、记录参数恢复）；完整 `workbench` 414/418，4 个失败仍为既有插件构建产物问题
- 通过：`pnpm build:web`；`lint:boundaries` 仍为既有 6 个 `shared` 依赖违规
- 类型检查：`workbench` 仍有既有错误；本批新增/修改文件在 `tsc -p packages/workbench/tsconfig.json --noEmit` 中无错误
- 冒烟（浏览器 + 本地 mock 文本/图片上游）：优化请求携带系统提示词与原文；编辑优化结果后生成使用编辑内容；使用原文生成原文；取消不发请求；带参考图跳过优化；优化上游 500 时回落原文；优化中可中断且不生成
- 冒烟：参考图后移后缩略图顺序与 `@图片` 编号同步变化；「复用」把当前 4 张/2:3/高恢复为记录里的 1 张/1:1/自动；「重新生成」在同样设置下按记录参数只发 1 张 1024×1024 请求
- 未执行：`pnpm build:cli`（本批未触及 CLI）；`apps/docs types:check`（未改文档）

## 验证基线（2026-11-29，upstream a848b46）

- 通过：`pnpm build:web`、`build:cli`、`build:node-plugins`、`lint:plugins`、`apps/docs types:check`
- 通过：`packages/server` 测试 3/3、`packages/plugin-sdk` 测试 13/13
- 上游基线问题（非合并引入）：`packages/workbench` 测试 216/220，4 个失败；
  `lint:boundaries` 报 6 个 `fflate` 依赖违规。以上文件与 upstream/main 逐字节一致。
