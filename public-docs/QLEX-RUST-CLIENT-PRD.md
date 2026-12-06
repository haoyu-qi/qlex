# QLEX 客户端 Rust (Tauri v2) 重构与界面升级 PRD

> **版本**：v1.0.0-draft  
> **基准版本**：QLEX Electron Client `v0.4.9` (`main` @ `47a408d`)  
> **目标分支**：`feat/rust-client-v1`  
> **适用平台**：Windows 11 (x64) · macOS 14+ / 15+ (Apple Silicon & Intel)

---

## 1. 背景与目标

### 1.1 现状痛点
1. **桌面运行时体积与内存开销大**：当前客户端基于 Electron 40 打包，macOS 单包约 127 MB、Windows 安装包需内置 Chromium + Node 全家桶，常驻内存偏高，托盘驻留体验不够轻量。
2. **Windows 界面本地化不足**：当前 Windows 主窗口沿用 macOS 左上角红绿灯圆点按钮，缺乏 Windows 11 原生右上角窗口控制（最小化/最大化/关闭）、缺少 Mica/Acrylic 亚克力材质与圆角，在 ClearType 高 DPI 屏下小字偏细、层级感弱。
3. **菜单栏状态面板信息过载**：当前菜单栏面板默认高 `746px`，存在 2×3 网格内按钮拥挤（3 个按钮挤在 160px 卡片）、上下 KPI 重复统计（记忆/技能/项目数重复两次）、小屏笔记本易溢出等问题。
4. **工程规范待补齐**：随着桌面端向 Rust + Tauri v2 演进，需要沉淀统一的功能需求文档（PRD）、双轨渐进迁移契约和 Git 分支/提交规范。

### 1.2 核心目标
- **架构升级（分阶段 Rust 化）**：引入 **Tauri v2** 作为新版客户端原生外壳，由 Rust 原生接管应用生命周期、系统托盘、多窗口调度、Win11 Mica/Acrylic 与 macOS Vibrancy 原生材质、配置持久化及核心 IPC 路由；现阶段通过安全的 NDJSON 进程内桥接（Node Worker Daemon）复用已验证的 1.76 万行记忆/采集/同步引擎，后续逐模块纯 Rust 化。
- **Windows 11 Fluent / Mica 体验重构**：窗口控制按钮回归右上角（置顶/最小化/最大化还原/关闭），支持 Mica 云母 / Acrylic 亚克力 / 高清实色切换、8px 圆角、ClearType 与高 DPI 排版优化。
- **菜单栏面板降噪重排**：精简为高密度无冗余的四段式结构（顶部英雄状态条 → 2×2 核心 Bento → 独立 Skills 与 3 环图横卡 → 活跃列表与精简底栏），默认高度压缩至 ~540–600px，同时适配 macOS 顶部弹出与 Windows 右下角托盘弹出。
- **Git 规范与双运行时兼容**：在独立特性分支 `feat/rust-client-v1` 推进，保持 Electron 与 Tauri v2 共用同一份 `desktop/ui/` 前端与现有 CI 回归测试零破坏。

---

## 2. 技术架构与分阶段迁移策略

```mermaid
flowchart TB
    UI["共享前端层 desktop/ui/<br/>(Win11 Fluent + macOS Glass + 优化菜单栏)"]
    Bridge["双运行时适配层<br/>Electron preload.js ↔ Tauri tauri-bridge.js"]
    RustCore["Tauri v2 Rust 核心层 (qlex-client/src-tauri)"]
    Native["Rust 原生接管模块<br/>• LocalStore (state.json)<br/>• Window / Multi-Window / Bounds<br/>• TrayIcon + Popover 自适应定位<br/>• Win11 Mica/Acrylic & macOS Vibrancy<br/>• 采集目录探测 / 系统诊断"]
    Daemon["Phase-2 受控引擎桥接 (bridge-daemon.js, NDJSON stdio)<br/>• memory-core (Hindsight 5级引擎)<br/>• collectors (8 大 Agent 增量采集)<br/>• pairing / skill-sync / project-sync / updater"]
    Sidecar["Go tsnet Sidecar (qlex-tsnet)<br/>Tailscale 内网穿透与自动发现"]

    UI --> Bridge
    Bridge --> RustCore
    RustCore --> Native
    RustCore <-->|"NDJSON Stdio IPC"| Daemon
    Daemon <--> Sidecar
```

### 2.1 分阶段迁移路线图

| 阶段 | 范围 | 核心交付物 | 完成标准 |
| --- | --- | --- | --- |
| **Phase 1（本轮落地）** | 原生壳、窗口、托盘、材质、UI 重构、IPC 契约、文档与 Git 规范 | `src-tauri/` 完整工程、Windows Fluent UI、优化版菜单栏、`tauri-bridge.js`、PRD & Git 规范 | `cargo check` / `cargo test` 通过；现有 Node 测试全绿；双平台 UI 样式与交互完整 |
| **Phase 2** | 配置文件、日志采集与版本更新纯 Rust 化 | `rusqlite` 只读采集器、8 大 Agent 增量游标、`reqwest` + `sha2` 更新器 | 脱离 Node 完成用量采集、诊断与 SHA-256 更新下载 |
| **Phase 3** | 设备配对、TLS 同步与 Project Sync 纯 Rust 化 | `rustls` + `axum` 中心 HTTPS 服务（46271）、文件增量镜像同步 | 跨端项目与技能同步零 Node 依赖 |
| **Phase 4** | Hindsight 认知记忆引擎纯 Rust 化 | Rust SQLite FTS5 + 向量检索 + 2-hop 图谱 + 归档压缩 | 100% 纯 Rust 二进制交付，彻底移除 Node 运行时 |

---

## 3. 功能需求说明 (PRD)

### 3.1 多窗口与交互入口矩阵

| 窗口 | 标识 (`label`) | 默认尺寸 | 核心能力 | 平台差异 |
| --- | --- | --- | --- | --- |
| **主工作台** | `main` | `1080 × 720`（最小 `880 × 620`） | 首次引导 + Q-L-E-X 7 大视图（总览/互联/记忆/工程/状态/洞察/设置） | macOS 左侧交通灯 + HUD/Liquid Glass；Win11 右上角 Fluent 按钮 + Mica/Acrylic/圆角 |
| **菜单栏 / 托盘面板** | `menubar` | `368 × ~560`（动态自适应 `460–720`） | 健康分、一键同步、2×2 核心卡、Skills 对齐操作、项目速览、快捷操作 | macOS 顶栏图标下方弹出；Windows 任务栏托盘上方（或右下角工作区）弹出 |
| **用量大屏看板** | `dashboard` | `940 × 640`（最小 `620 × 440`） | 总览指标、7/30/90 天趋势柱状图、工具分布、高频工作区 | 与主窗口一致的平台标题栏与材质策略 |
| **侧边吸附快览** | `dock` | 动态贴边 | 左/右屏幕边缘悬浮或常驻快览（同步/记忆/项目/用量） | 随主显示器工作区边缘自动重定位 |

### 3.2 主工作台功能需求

1. **首次引导（Onboarding）**
   - 支持三种角色初始化：「设为中心点」「作为接入点加入中心」「暂仅本机使用」。
   - 接入点支持粘贴 `QLEX1.` / `QLEX2.` 一次性邀请码。
2. **总览（Overview / Q）**
   - 健康度总分（40–100）与状态评估（节点在线、技能冲突、记忆归档、穿透状态）。
   - 中心轨道核心动画（Orbital Hub），悬停高亮对应通道并支持一键触发全量 4 步双向同步（采集刷新 → 记忆归档 → 中心同步 → 对齐技能）。
   - 7 日记忆归档与 Token 趋势微图、共享记忆覆盖度卡片。
3. **互联与穿透（Link / L）**
   - 设备角色切换（单机 ↔ 中心点 ↔ 接入点）、HTTPS 46271 自签证书配对、待确认设备审批与移除。
   - Tailscale 双模式感知（系统 Daemon 自动接管 / 内置 `qlex-tsnet` Go Sidecar 用户态启动与 AuthURL 登录）、局域网 mDNS + Tailnet 节点自动发现。
4. **记忆与图谱（Memory / E）**
   - Hindsight 认知记忆引擎：4 路混合检索（BM25 + 向量余弦 + 2-hop 图谱 + 时间衰减）、Token 预算与最低分阈值过滤、`conclusion` / `rollup` 分层控制。
   - 原子记忆写入（Retain）、反思洞察（Reflect）、主动/自动遗忘（Forget）、3D 记忆星图（`memory-galaxy-3d.js`，支持整屏模式与快捷键 `H` 隐藏 HUD）。
   - 日/周/月 Markdown 归档、每日定时结算（默认 21:00）与中心大模型/向量模型配置测试。
5. **工程与技能（Workspace / X）**
   - 跨端共享项目绑定、本地自动发现工作区接入、自动落盘目录 `QLEX-Projects`、实时文件统计。
   - 多工具（9 个命名空间：`agents`、`codex`、`claude`、`hermes`、`antigravity`、`dsh`、`workbuddy`、`zcode`、`t3code`）Skills 双向对齐、冲突仲裁与异常修复、`qlex-memory` 技能一键部署。
6. **状态与洞察（Status & Insights）**
   - 全链路运行态实时诊断（8 大 Agent 采集器命中数、同步耗时、穿透节点、技能健康）。
   - 用量统计（今日/7天/30天）、订阅额度监控（如 Codex rate limits）、历史会话检索。
7. **工作台设置（Settings）**
   - 主题预设（石墨毛玻璃 `default` / 曜石深空 `obsidian` / 瓷白浅雾 `porcelain`）。
   - **macOS 原生材质**：系统毛玻璃开关、经典毛玻璃 (HUD) / 液态玻璃 (Liquid Glass) / 清透玻璃、染色深度/不透明度调节。
   - **Windows 11 原生材质（新增）**：支持 **Win11 云母 (Mica)**、**亚克力 (Acrylic)**、**高清实色 (Solid)** 三种模式切换，支持不透明度微调与 ClearType 锐利渲染保护。
   - 窗口置顶、关闭后后台常驻托盘、侧边吸附位置与触发模式、Stable/Beta 更新通道与自动更新。

---

## 4. Windows 11 界面与菜单栏专项设计规范

### 4.1 Windows 11 主窗口与看板优化要点
1. **标题栏布局重构（`html.platform-win32`）**：
   - 左上角：QLEX 品牌 Logo + 「QLEX」字标 + 节点在线指示灯 + 角色徽章（`中心点`/`接入点`/`单机`）。
   - 中部：当前模块状态胶囊（可拖动区域 `-webkit-app-region: drag` / `data-tauri-drag-region`）。
   - 右侧：同步状态胶囊 + 版本胶囊 + **Win11 标准右对齐窗口按钮组**（置顶 Pin、`─` 最小化、`□/❐` 最大化/还原、`✕` 关闭）。
   - 关闭按钮 hover 背景 `#c42b1c`、文字 `#ffffff`，其余按钮 hover 柔和半透明高亮，符合 Win11 Fluent Design。
2. **材质与圆角**：
   - 非最大化窗口启用 `8px` Win11 标准圆角 + 1px 顶部高光边框；最大化/全屏时自动切换 `0px` 直角。
   - 支持 DWM `Mica` / `Acrylic` / `Solid`：在 Rust 侧通过 `window-vibrancy`（`apply_mica` / `apply_acrylic`）与 CSS 半透明遮罩协同；当处于 `Solid` 或系统开启 `prefers-reduced-transparency` 时自动降级为高对比度实底，保障文字零模糊。
3. **ClearType 与高 DPI 排版**：
   - 字体栈优先 `"Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI"`。
   - 正文与辅助文本在 Windows 上避免使用过细字重（小标签最低 `font-weight: 500`），提高 `--muted` 对比度，滚动条使用 6px Fluent 细条。

### 4.2 菜单栏面板（Menubar Popover）优化要点
1. **信息降噪与防重复**：
   - 移除底栏与中部重复统计的 3 个冗余大数字 KPI，释放垂直空间。
   - 宽度 `368px`，默认内容高度收敛至 `~540–580px`，在 1366×768 / 1920×1080 (125%/150% DPI) 屏幕上无需滚动即可完整呈现核心面板。
2. **四段式结构**：
   - **Hero 头部**：健康评分（大号等宽数字）+ 健康状态徽标 + 角色/主机名/IP/版本精简胶囊 + 主操作按钮（`更新` 提示、`⟳ 同步`、`工作台 ↗`）。
   - **2×2 核心状态网格**：`节点与穿透`、`双向同步`、`认知记忆`、`共享工程`（每张卡片职责单一，不挤入 3 个微小按钮）。
   - **独立 Skills & 3 环图横卡**：上方展示 `qlex-memory` 覆盖率与 3 个状态环（技能 / 对齐 / 穿透），下方提供舒展的三等分快捷操作条（`对齐 Skills` · `解冲突` · `部署记忆`）。
   - **活跃列表 + 精简底栏**：展示最多 4 条待绑定/已同步项目或在线节点；底栏左侧显示最近归档汇总，右侧提供 `压缩记忆`、`目录` 快捷按钮。
3. **跨平台弹出锚点**：
   - **macOS**：位于菜单栏托盘图标正下方 `6px` 处，14px 圆角 + HUD/Liquid Glass 材质。
   - **Windows**：位于任务栏托盘图标上方 `8px`（若任务栏在顶部则下方 `8px`；若图标折叠在溢出托盘则稳妥锚定屏幕右下角工作区内距 `12px` 处），8px 圆角 + Fluent 边框。

---

## 5. 双运行时 IPC 契约与接口清单

前端通过 `window.qlex` 统一调用底层能力（Electron 经 `preload.js`，Tauri v2 经 `tauri-bridge.js`）：

| 类别 | Command / Channel | 说明 | 负责层（Phase 1） |
| --- | --- | --- | --- |
| **窗口控制** | `qlex:window-minimize`, `qlex:window-maximize`, `qlex:window-is-maximized`, `qlex:window-close`, `qlex:window-toggle-pin`, `qlex:window-set-fullscreen`, `qlex:window-get-fullscreen` | 主窗口/看板最小化、最大化/还原、关闭隐藏托盘、置顶、全屏 | Rust 原生 |
| **多窗口调度** | `qlex:open-main-page`, `qlex:close-menubar-popover`, `qlex:resize-menubar-popover`, `qlex:open-dashboard` | 唤起主窗口并导航、菜单栏尺寸自适应与收起、打开看板 | Rust 原生 |
| **外观材质** | `qlex:update-appearance`, `qlex:native-material` | 切换主题/Mica/Acrylic/Vibrancy/透明度并同步全部窗口 | Rust 原生 + 配置同步 |
| **状态与同步** | `qlex:state`, `qlex:sync-now`, `qlex:state-changed` (事件) | 获取全量桌面状态、触发 4 步全量同步、状态广播 | Rust + Bridge Daemon |
| **采集与用量** | `qlex:refresh-usage`, `qlex:usage-period`, `qlex:set-collector-path` | 刷新 8 大 Agent 用量与历史周期 | Bridge Daemon (Phase 2 迁 Rust) |
| **记忆与图谱** | `qlex:compress-memory`, `qlex:memory-recall`, `qlex:memory-retain`, `qlex:memory-reflect`, `qlex:memory-graph-3d`, `qlex:consolidate-memory-now` 等 | Hindsight 检索/写入/反思/图谱/归档/LLM整理 | Bridge Daemon |
| **互联与穿透** | `qlex:enable-center`, `qlex:join-center`, `qlex:create-invite`, `qlex:tailscale-scan`, `qlex:tailscale-start-embedded` | 设备配对、中心托管、tsnet 穿透管理 | Bridge Daemon |
| **工程与技能** | `qlex:sync-local-skills`, `qlex:resolve-all-skill-conflicts`, `qlex:sync-projects-now`, `qlex:bind-remote-project` 等 | 9 工具 Skills 同步与冲突解决、跨端项目同步 | Bridge Daemon |
| **更新通道** | `qlex:update-check`, `qlex:update-download`, `qlex:update-install` | Stable/Beta 更新检查、下载与 SHA-256 校验安装 | Bridge Daemon |

---

## 6. 非功能指标与验收标准

1. **编译与测试验收**：
   - `cargo check` 与 `cargo test` 在 `qlex-client/src-tauri` 零错误通过。
   - 现有 Node 单元测试（`test-memory-framework.mjs`、`test-v020-features.mjs`、`test-center-llm-memory.mjs`、`test-hermes-context-sync.mjs`）100% 通过。
   - 前端静态语法检查（`node --check`）与跨运行时桥接契约测试通过。
2. **性能与体积目标（Tauri v2 全面落地后）**：
   - 相比 Electron 40（~127 MB），Tauri v2 安装包体积目标 `< 25 MB`（不含 Node 桥接期）或显著精简；冷启动到首屏渲染 `< 600ms`。
3. **Git 与文档卫生**：
   - 所有改动在独立开发分支 `feat/rust-client-v1` 完成，遵守 Conventional Commits，构建产物 `src-tauri/target/` 严禁入库。
