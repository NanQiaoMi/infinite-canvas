# migration/fork-pending

本目录暂存 fork 在 v0.20 时代自研、尚未移植到 upstream v1.0 架构的**新增文件**。

- 来源分支：`feat/conversation-agent`（完整实现与 Git 历史均在该分支）
- 合并基线：`upstream/main` a848b46（v1.0.0）
- 路径规则：保留文件在 1.0 架构中**本应落入的目标路径**，例如
  `migration/fork-pending/packages/server/src/install-mcp.ts` 对应 `packages/server/src/install-mcp.ts`。
- 移植时：将文件放回目标路径，并按其 import 补回依赖的 fork 模块（这些模块在
  `feat/conversation-agent` 上仍有完整版本）。
- 注意：这些文件当前不参与 workspace 构建，因此不影响 1.0 基础工程。
