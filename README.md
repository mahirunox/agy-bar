# agy-bar (AGY Bar)

> **专为 macOS 设计的零侵入 Antigravity 上下文水位、Token 统计、有效速率与等效 API 费用看板 — Antigravity 原生插件面板 + macOS 原生 SwiftUI 顶部菜单栏二合一。**
>
> Zero-invasive macOS telemetry & Developer API cost meter for Google Antigravity 2.x. Track live context window occupancy, prompt-cache savings, compaction checkpoints, effective output speed, and 5h/7d rolling burn from both Antigravity's native UI sidecar and a lightweight SwiftUI menu bar app — without patching `app.asar`, breaking macOS code signatures, or enabling CDP debugging ports.

---

## 为什么做这个工具？

社区已有功能非常全面的 Antigravity 增强套件（如 `antigravity-context-viewer`），但如果你只需要**纯净只读的上下文监控 + Token/费用统计**，并不需要免 TUN 代理、客户端汉化、自动切号或修改主进程，直接在 macOS 上使用重度补丁方案会面临 `ElectronAsarIntegrity` 签名限制、包装启动器双图标或升级兼容风险。

`agy-bar` 走的是**极简零侵入路线**：
1. **100% 不碰客户端本体**：不改 `app.asar`、不破苹果签名、不启 `--remote-debugging-port`、不向模型注入任何 MCP 工具定义（0 额外上下文占用）。
2. **二合一共享内核**：一套零依赖的 Node.js 增量遥测引擎，同时服务 **Antigravity 原生侧栏/全页插件** 与 **macOS 原生 SwiftUI 顶部菜单栏 (`AgyBar.app`)**。
3. **极低功耗与零干扰**：常驻内存增量缓存 + `ETag / 304 Not Modified` + 极简 `/api/menubar` 接口 + 严格节流官方 `ConversationService` RPC，空闲时 CPU 占用接近 `0.0%`，不打扰 `language_server`。

---

## 核心功能

- **当前会话上下文水位（Horizon Bar + 轮次曲线）**：
  - 多段可视化构成条：`缓存命中 (Cache Read)` / `新增输入 (Fresh Input)` / `最近输出 (Output)` / `剩余空间`，内置 `150k` 缓存甜点线与 `500k` 常见压缩刻度；
  - 内联 SVG 轮次上下文增长曲线，自动标注 `CHECKPOINT` 压缩节点与每次压缩前后 Token 变化；
  - 默认**自动跟随当前活跃会话**，也支持在下拉框中临时锁定查看任意历史对话。
- **等效 Developer API 费用与缓存收益**：
  - 支持 Gemini 4（Neon / Hydrogen / Carbon / Argon）、Gemini 3.8 Flash、Gemini 3.1 / 2.5 Pro（含 `>200k` 阶梯计价与日期生效规则）以及 Claude Opus / Sonnet 5.5；
  - 自动汇总 **今日 / 近 7 天 / 本月 / 累计** 等效 API 费用、Prompt Caching 节省金额与月订阅回本倍率，支持 `USD $` / `CNY ¥` 一键切换。
- **本机 5 小时 & 7 天滚动消耗监测**：
  - 实时统计近 5 小时与近 7 天窗口内的本机累计 Token 与等效费用，对照自定义参考预算条，并显示 5 小时窗口最早记录的滑出倒计时。
- **模型拆解、有效速率与 28 天热力图**：
  - 按累计 / 近 7 天 / 今日拆解各模型调用次数、缓存命中率、费用与基于连续非用户输入步骤时间差估算的有效输出速率（`tok/s`）；
  - 全页看板提供近 28 天日消耗热力图与一键 CSV 导出。

---

## 架构一览

```mermaid
flowchart LR
    Logs["~/.gemini/antigravity/brain/*\ntranscript.jsonl (Read-only)"]
    ConvRPC["Official ConversationService\n(Throttled Title & RunState)"]
    Core["Incremental Telemetry Engine\n~/.agy-bar/core/*.mjs"]
    Sidecar["Antigravity UI Sidecar\n~/.gemini/config/plugins/agy-bar"]
    MenuBar["macOS Native Menu Bar App\n~/Applications/AgyBar.app"]
    CLI["CLI Snapshot Tool\n~/.agy-bar/bin/agy-bar"]

    Logs --> Core
    ConvRPC -.->|"≤ 1 req / 5 min"| Core
    Core --> Sidecar
    Sidecar -->|"Loopback HTTP /api/menubar\n(ETag 304)"| MenuBar
    Core --> CLI
    CLI -.->|"Offline Fallback"| MenuBar
```

---

## 环境要求

- **macOS 13+**（原生菜单栏编译需要 Xcode Command Line Tools 自带的 `/usr/bin/swiftc`）
- **Node.js 20+**（用于共享核心引擎与 Antigravity UI Sidecar，**零第三方 npm 依赖**）
- **Google Antigravity 2.x**（不开启 Antigravity 时，macOS 菜单栏与 CLI 仍可离线只读历史日志）

---

## 一键安装

```bash
git clone https://github.com/mahirunox/agy-bar.git
cd agy-bar
bash install.sh
```

可选参数：

```bash
bash install.sh --no-autostart   # 不添加登录自启 LaunchAgent
bash install.sh --no-plugin      # 仅安装 macOS 菜单栏与 CLI（不装 AGY 插件）
bash install.sh --no-menubar     # 仅安装 AGY 插件与 CLI（不编译菜单栏 App）
bash install.sh --no-start       # 仅安装文件，暂不启动菜单栏 App
```

安装完成后会自动部署：
- 共享引擎、Sidecar 与配置缓存：`~/.agy-bar/`
- Antigravity 原生插件：`~/.gemini/config/plugins/agy-bar/`
- macOS 原生菜单栏 App：`~/Applications/AgyBar.app`
- 可选登录自启 LaunchAgent：`~/Library/LaunchAgents/com.agybar.menubar.plist`

---

## 使用方式

1. **macOS 顶部菜单栏**：安装后状态栏自动出现实时读数（默认如 `21% · $8.72`，可在设置中切换为上下文 % + 5h 费用、仅费用或仅上下文 %），点击展开精简看板或一键打开完整网页看板。
2. **Antigravity 插件面板**：在 Antigravity 左侧 `Customizations -> Plugins` 中启用 **AGY Bar**，即可在右侧辅助栏（`AUX_PANE`）或左侧全页侧边栏（`SIDEBAR`）查看完整看板（自动跟随宿主深色/浅色主题）。
3. **CLI 命令行**：

```bash
~/.agy-bar/bin/agy-bar snapshot         # 终端查看上下文水位与费用摘要
~/.agy-bar/bin/agy-bar snapshot --json  # 输出结构化 JSON 快照
~/.agy-bar/bin/agy-bar config           # 查看当前预算与币种配置
~/.agy-bar/bin/agy-bar open-dashboard   # 在浏览器打开完整网页看板
```

---

## 数据来源与透明边界

- **本地只读日志**：增量扫描 `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`，仅提取 `model`、`input_tokens`、`cache_read_tokens`、`output_tokens`、`CHECKPOINT` 与步骤时间戳，**不持久化任何对话正文、思考过程或工具输出**。
- **能力边界说明**：
  - 5h / 7d 进度条统计的是**本机滚动消耗与自定义参考预算之比**，并非官方云端服务端剩余额度百分比；
  - 速率为基于相邻非用户输入步骤时间差估算的**有效输出速率（含思考耗时）**，不含毫秒级首字延迟（TTFT）；
  - 等效 API 费用按公开 Developer API 标准价折算，仅供用量与缓存效率参考，不代表订阅实际扣费；
  - 单纯鼠标点击查看历史旧对话而不发消息时，仅当 Antigravity 右侧栏已打开 AGY Bar 面板才会同步焦点；发出消息后菜单栏会自动跟随切换。

---

## 测试与卸载

```bash
# 运行语法检查与单元测试
node --check core/*.mjs sidecar/*.mjs sidecar/app.js bin/agy-bar
bash -n install.sh uninstall.sh
node --test tests/core.test.mjs

# 卸载（保留 ~/.agy-bar 配置）
bash uninstall.sh

# 彻底卸载并清除配置与缓存
bash uninstall.sh --purge
```

---

## License & 致谢

本项目基于 [MIT License](LICENSE) 开源。内置模型参考费率与模型归一化思路参考了 MIT 开源项目 [elviscjn-cjn/antigravity-context-viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer)。
