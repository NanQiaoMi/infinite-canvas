<p align="center">
  <img src="web/public/logo.svg" width="88" alt="无限画布 Logo">
</p>

<h1 align="center">无限画布 · Infinite Canvas</h1>

<p align="center">
  浏览器端的 AI 创作工作台：生成、连接、重组，让创作从一次生成变成连续推演。
</p>

<p align="center">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-087ea4?logo=react&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-7-646cff?logo=vite&logoColor=white">
  <img alt="Bun" src="https://img.shields.io/badge/Bun-1.3-fbf0df?logo=bun&logoColor=black">
  <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-2ea44f">
</p>

> **二次开发声明**：本仓库是 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas) 的二次开发项目，不是官方仓库，也不代表上游或其维护者。原始代码与设计版权归原作者所有，遵循 [MIT License](LICENSE)。二开说明见 [NOTICE.md](NOTICE.md)，本地变更见 [LOCAL-UPDATES.md](LOCAL-UPDATES.md)。当前基线为上游 `v0.20.0`，仍处于开发阶段。

## 项目介绍

无限画布把「提示词 → 生成 → 排布 → 复用」放在同一块可无限平移、缩放的画布上。文本、图片、视频、音频与生成配置都是可继续编辑的节点，可以连线组成可追溯、可复用的创作流程。

AI 请求由浏览器直接发往你配置的 OpenAI 兼容接口，画布、资产与生成记录默认保存在本机浏览器；也可以部署可选的服务端模式，统一托管渠道、额度与管理后台。

<p align="center">
  <img src="docs/public/screenshots/canvas.webp" alt="无限画布">
  <br>
  <sub>无限画布 · 系列海报网格排布，左侧元素面板可检索、定位与显隐</sub>
</p>

## 核心功能与界面预览

- **画布工作流**：文本、图片、视频、音频、生成配置与分组节点，连线传递提示词与参考图，结果保留参数，可重试与二次编辑。
- **AI 生成**：多渠道 OpenAI 兼容接口，图片张数、比例、参考图、透明背景与自定义调用脚本；任务排队、自动重试、刷新后恢复。
- **AI 对话与画布助手**：一句话拆成多步，自主调用工具完成生成、改图与画布排布，过程可见。
- **本地 Agent（Codex / Claude）**：画布右上角的 Agent 面板可在 Codex 与 Claude 之间切换，支持流式对话、会话历史与搜索、Skill、权限审批、文件改动 diff 与断线自动重连。
- **画布 MCP**：Claude Code、Codex、Antigravity 等本地 AI 工具可通过 `infinite-canvas` MCP 直接读取和操作当前画布。
- **提示词与素材**：聚合多个提示词源，支持搜索与插入画布；「我的资产」统一收藏图片、视频与文本。
- **服务端模式（可选）**：集中配置渠道与默认模型，按能力设置每日 / 每周 / 每 IP 额度，提供管理后台与审计。
- **同步与插件**：WebDAV 同步画布与资产；画布插件可扩展节点类型、渲染与工具栏动作。

完整功能说明见 [features.mdx](docs/content/docs/overview/features.mdx)。

### 功能模块展示

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/home.webp" alt="首页概览" />
      <br />
      <sub><b>首页工作台</b> · 统一入口、今日额度与提示词精选</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/chat.webp" alt="AI 对话与画布助手" />
      <br />
      <sub><b>AI 对话助手</b> · 拆解多步任务并自动调用工具排布画布</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/image-workbench.webp" alt="生图工作台" />
      <br />
      <sub><b>生图工作台</b> · 提示词润色、参考图、批量出图与参数记录</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/prompts.webp" alt="提示词中心" />
      <br />
      <sub><b>提示词库</b> · 多源聚合、标签检索、一键复制与加入资产</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/assets.webp" alt="我的资产" />
      <br />
      <sub><b>我的资产</b> · 统一收藏图片/文本/视频，支持标签筛选与导入导出</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/admin.webp" alt="管理后台" />
      <br />
      <sub><b>服务端管理后台</b> · 渠道托管、按能力与 IP 的额度策略配置</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/canvas-agent.png" alt="画布与 AI 助手面板" />
      <br />
      <sub><b>画布与 Agent 助手</b> · 在无限画布中直接对话生图、批量排布与调用本地 Agent</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/public/screenshots/video-workbench.png" alt="视频创作台" />
      <br />
      <sub><b>视频创作台</b> · 镜头运动提示词、参考图驱动与多清晰度视频生成</sub>
    </td>
  </tr>
</table>

### 连续推演与系列海报产出示例

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/workflow-image-ref.jpg" alt="角色参考图输入" />
      <br />
      <sub><b>参考图基准输入</b> · 作为画布连线节点上游，锁定角色造型与暖色纸纹质感</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/workflow-chat-autumn.jpg" alt="对话生图 · 秋日咖啡厅" />
      <br />
      <sub><b>对话生图 · 秋日咖啡厅</b> · 16:9 宽屏构图延展，保持角色一致性</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/workflow-chat-night.jpg" alt="对话生图 · 蓝调台灯夜景" />
      <br />
      <sub><b>对话生图 · 蓝调台灯夜景</b> · 跨昼夜光影迁移，暖色台灯与冷色夜窗对比</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/workflow-poster-storefront.jpg" alt="系列海报 · 秋日门店" />
      <br />
      <sub><b>系列海报 · 秋日门店手举牌</b> · 批量生成同一 IP 的户外店招与留白排版</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/workflow-poster-rainy-window.jpg" alt="系列海报 · 秋雨窗台" />
      <br />
      <sub><b>系列海报 · 秋雨窗台景深</b> · 玻璃雨滴纹理与前景虚化氛围推演</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/workflow-artifact-poster.jpg" alt="成品海报 · 拥抱咖啡杯" />
      <br />
      <sub><b>成品海报输出</b> · 角色与产品特写交互，直接导出用于宣传物料</sub>
    </td>
  </tr>
</table>

### 整体架构

```mermaid
flowchart LR
  User["浏览器工作台 (React + Vite)"] -->|直连模式| API["OpenAI 兼容接口"]
  User -->|可选服务端模式| Server["Server (渠道托管 / 额度 / 审计)"]
  Server --> API
  User <-->|WebSocket + Token| Agent["Canvas Agent (Codex / Claude)"]
  Agent <-->|MCP| CLI["Claude Code / Codex / Antigravity"]
```

## 快速开始

环境要求：Bun 1.x；可选 Docker 24+；Node.js 18+（使用本地 Agent 时）。

### 本地开发

```bash
git clone https://github.com/NanQiaoMi/infinite-canvas.git
cd infinite-canvas/web
bun install
bun run dev
```

打开 `http://localhost:3000`，在右上角「配置」中填写 `Base URL`、`API Key` 与模型名。

### 服务端模式（渠道 + 额度 + 管理后台）

```bash
cp .env.example .env   # 至少修改 ADMIN_USERNAME / ADMIN_PASSWORD
docker compose -f docker-compose.local.yml up -d --build
```

访问 `http://localhost:3002`，管理后台为 `/admin`。数据保存在 `./data`，请勿提交或公开暴露。

### 本地 Agent 与画布 MCP

1. 启动本仓库的 Canvas Agent（新版网页需要本仓库版本的 Agent）：

   ```bash
   cd canvas-agent
   npm install
   npm run dev
   ```

2. 在画布右上角打开 `Agent`，把终端里 Agent 打印的 `Local URL` 与 `Connect token` 两行粘贴到连接框即可连接；顶部可切换 Codex / Claude。使用 Claude 前需先在终端运行 `claude` 并执行 `/login`。
3. 让 Claude Code、Codex、Antigravity 直接操作画布：参考 [canvas-agent/README.md](canvas-agent/README.md) 注册 `infinite-canvas` MCP；Agent 运行且网页已连接时工具即可生效。

## 安全说明

- 浏览器直连模式下 API Key 保存在浏览器本地，并由前端直接请求所配置的接口，请只在可信设备和 HTTPS 环境下使用。
- 画布与资产保存在浏览器本地，暂未提供云同步账号体系，换设备可使用 WebDAV 同步。
- 管理后台请仅在内网或受保护的反向代理后开放；插件运行在页面上下文中，只安装可信来源的插件。

## 文档

- [AI 文档索引](docs/index.md) · [功能说明](docs/content/docs/overview/features.mdx)
- [待办](docs/content/docs/progress/todo.mdx) · [待验收](docs/content/docs/progress/pending-test.mdx)
- [更新日志](CHANGELOG.md) · [Canvas Agent 说明](canvas-agent/README.md)
- [二开说明](NOTICE.md) · [安全说明](SECURITY.md)

## 协议

本项目使用 [MIT License](LICENSE)。上游项目 `basketikun/infinite-canvas` 版权归 basketikun 及贡献者所有；本仓库二开部分由 NanQiaoMi 维护，上游名称、Logo 与品牌归原作者所有，本仓库不代表上游官方。
