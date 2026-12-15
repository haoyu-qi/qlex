# QLEX 客户端架构与问题清单

当前版本保留 Electron 和 Tauri 两个桌面入口。两者复用同一套界面和 Node.js 业务模块。每个运行实例由一个 `LocalStore` 写入 `state.json`，Rust 负责读取启动设置、管理原生窗口和转发命令。后续若把配置管理迁到 Rust，需要同时切换写入方。

```mermaid
flowchart TD
    UI["desktop/ui · window.qlex"] --> E["Electron · preload.js → main.js"]
    UI --> T["Tauri · tauri-bridge.js → commands.rs"]
    T --> B["bridge.rs → bridge-daemon.js"]
    E --> R["desktop-runtime.js · 服务与状态快照"]
    B --> R
    R --> C["client-commands.js · 操作入口"]
    R --> A["background-services.js · 定时任务"]
    C --> S["sync-service.js · 手动同步"]
    A --> D["配对、项目、技能、用量与记忆服务"]
    S --> D
    C --> D
    D --> L["LocalStore · state.json"]
    C --> L
```

## 代码边界

- 增加业务操作时，在 [client-commands.js](../desktop/src/client-commands.js) 选择共享命令、主窗口及菜单栏命令或原生内部命令。系统选目录、确认移除、剪贴板和窗口控制由原生入口处理。两个渲染适配器要同步更新并测试参数。
- [desktop-runtime.js](../desktop/src/desktop-runtime.js) 组装服务、过滤私密设置、生成窗口状态。异步操作完成后重新取快照。安装状态在两秒内复用，主动查询绕过缓存。
- [sync-service.js](../desktop/src/sync-service.js) 合并重复点击，分别跟踪各步骤的异常、部分失败和超时。超时表示调用方结束等待，后台操作可能还在进行。项目编辑期间发生的后续变更合并为下一轮传输。
- [background-services.js](../desktop/src/background-services.js) 管理心跳、采集、归档、记忆整理、CLI 触发和更新检查。每个任务防止自身重入。每日归档成功后才记录结算日期。
- [bridge.rs](../src-tauri/src/bridge.rs) 为每个 Node 子进程单独维护请求。取消、超时和断开时释放对应请求。中断后由下一次调用启动新进程，涉及写入的旧请求不会自动重放。

## 已定位的问题与回归检查

| 问题 | 修复与检查 |
| --- | --- |
| macOS 下 Tauri 编译通过，启动时却在解码 16 位图标时退出 | 使用仓库现有图标内的 RGBA8 资源。Rust 测试实际创建启动上下文，另用隐藏窗口完成真实启动。 |
| Rust 和 Node 同时修改设置，窗口移动可能覆盖其他设置 | 窗口尺寸变化合并后由 Node 保存。并发测试同时写入尺寸、置顶、主题、后台运行和模型设置，再核对文件与广播。 |
| 采集、传输或备份失败后仍可能出现成功提示 | 失败步骤保留原因，同步界面根据结果提示。采集失败跳过本轮归档，备份失败保留本地文件。 |
| 同名项目在合并时丢失登记，中文同步 ID 可能共享缓存 | 新增同名目录时分配不同 ID。自动保存用独占建目录避开已有路径。含中文等字符的 ID 用摘要隔离缓存。 |
| 大项目一次打包超过解包限制，批次内文件消失导致游标错误 | 本地镜像分批恢复，网络传输按检查过的路径数推进。大文件响应上限与接收端一致。 |
| 切换记忆目录后仍显示旧索引，定时结算与普通压缩重叠 | 切换时清空旧索引和结算日期，合并压缩请求时保留结算意图，失败可重试。 |

## 兼容性与后续验证

- 旧配置若已存在多个目录共用同一同步 ID，客户端保留登记并提示核对。移出重复登记时不会向其他设备发送仍在使用的 ID 的删除记录。
- 旧版将中文等字符替换为下划线，历史 `project-mirror` 目录的归属可能不唯一。本次保留旧缓存，不自动合并到新目录。可从仍保留文件的原设备重新同步。仅存于旧缓存的文件需先核对来源，再手动恢复到对应项目。
- Tauri 仍需本机 Node.js，可用 `QLEX_NODE_BIN` 指定路径。当前侧边吸附窗口仅在 Electron 提供。Windows 原生交互、跨物理设备弱网和已签名安装包需要单独验收。

## 本地验证

在 `qlex-client` 下执行。两个启动测试使用临时配置和本机模式，检查首次设置、七个页面、外观变更事件及日、周、月归档。

```sh
npm ci
npm test
npm run smoke
npm run tauri:test -- --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
npm run tauri:smoke
npm run tauri:build -- --locked
```

`npm run tauri:build` 构建 Rust Release 可执行文件。签名、安装包制作和对外发布属于独立流程。
