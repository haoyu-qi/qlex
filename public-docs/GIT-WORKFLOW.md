# QLEX Git 分支管理与协作规范

本文档定义 QLEX 客户端重构及日常迭代的 Git 工作流、分支模型、提交规范与发布检查清单。

---

## 1. 分支模型

| 分支模式 | 用途 | 生命周期 | 基线来源 |
| --- | --- | --- | --- |
| `main` | 稳定主干分支，对应可发布基线 | 永久 | — |
| `feat/<scope>` | 新功能或架构演进分支（如 `feat/rust-client-v1`） | 特性合并后归档/删除 | `main` |
| `fix/<scope>` | 缺陷修复分支（如 `fix/win11-tray-anchor`） | 修复合入后删除 | `main` |
| `docs/<scope>` | 纯文档/PRD/架构说明更新 | 合入后删除 | `main` |
| `release/v*` | 版本发布准备与回归冻结（可选） | 打 Tag 后合并回 `main` | `main` |

### 1.1 工作区保护原则
- **禁止**在存在无关未提交改动时盲目执行 `git add -A`、`git add .` 或 `git reset --hard`。
- 始终使用 `git add <明确文件路径>` 分模块暂存；严禁将 `target/`、`node_modules/`、`installers/`、`.sqlite`、`.env` 等运行/构建产物提交入库。

---

## 2. Conventional Commits 提交规范

所有提交信息遵循 `<type>(<scope>): <subject>` 格式（推荐配置 `.gitmessage` 模板）：

### 2.1 允许的 `type`
- `feat`：新功能或能力迁移（例：`feat(tauri): scaffold Tauri v2 shell, tray and window material`）
- `fix`：Bug 修复或平台兼容性修复（例：`fix(ui): align Windows 11 caption buttons to top-right`）
- `refactor`：不改变外部行为的代码重构（例：`refactor(bridge): extract shared IPC command router`）
- `docs`：PRD、架构文档、使用说明（例：`docs(prd): add Rust client PRD and Git workflow guide`）
- `test`：单测、集成测试、冒烟测试补充（例：`test(qlex): add cross-runtime UI bridge contract tests`）
- `ci`：GitHub Actions / 构建发布脚本（例：`ci(tauri): add Rust check and cross-platform build workflow`）
- `chore`：`.gitignore`、依赖锁文件、工程杂项（例：`chore(git): ignore src-tauri target and commit template`）

### 2.2 常用 `scope`
`tauri` · `rust` · `ui` · `menubar` · `win32` · `bridge` · `memory` · `collectors` · `pairing` · `skills` · `prd` · `git`

### 2.3 本地启用提交模板
```bash
git config commit.template .gitmessage
```

---

## 3. 版本号与 Tag 发布规范

- 客户端版本定义于 `qlex-client/package.json` 与 `qlex-client/src-tauri/tauri.conf.json` / `Cargo.toml`（保持版本一致）。
- Release Tag 采用语义化版本：`vX.Y.Z`（Stable）或 `vX.Y.Z-beta.N`（Beta）。
- 打 Tag 前必须完成：
  1. `cargo check` & `cargo test`（`qlex-client/src-tauri`）全通过；
  2. Node 核心回归测试（`test-memory-framework.mjs`、`test-v020-features.mjs` 等）全通过；
  3. 同步更新 `public-docs/` 中的版本说明与架构变更记录。

---

## 4. PR / 合并前自检清单

- [ ] 仅包含本任务相关文件的清晰增量提交，无误提交无关删改或构建缓存（`target/`、`dist/`）。
- [ ] Windows (`platform-win32`) 与 macOS (`platform-darwin`) 双平台 UI 均无回归。
- [ ] CSP 安全策略（`script-src 'self'`）保持严格有效，无外链依赖。
- [ ] 公共文档（PRD / 接口变更）随代码同步更新。
