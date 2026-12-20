---
name: ark-launcher-plugin
description: 为方舟（T-Box / T 方舟）macOS 快速启动搜索框创建、修改、预览、调试、测试和打包本地插件。用户提到方舟 Alfred 式插件、关键词或前台应用触发、plugin.json、自定义结果面板、ark dev、JavaScript / TypeScript、Python 子集或 Rust Wasm 插件时使用。也用于判断需求应走本机插件还是方舟应用 SDK。
---

# 方舟快速启动插件

## 先判定入口

- 独立关键词工具、本机安装的结果面板、快捷键唤起的插件，走以下流程。仅支持 macOS 版方舟。
- 如果需要应用已有账号、业务数据或跨 Web、iOS、iPad 和 Mac 展示，查方舟仓库 `docs/application-sdk.md` 的「自定义搜索面板」，在应用中接 `client.search.registerPanel`。不要给宿主加应用 ID 分支，也不要在本机插件中读取其他应用数据。
- 明确触发词、示例输入、期望结果和按钮行为。优先用用户选定的语言。未指定先用 TypeScript。无需系统能力时删除模板复制动作和 `clipboard.write` 权限。插件没有本机进程、任意文件、读取剪贴板或任意网络访问能力。
- 希望选中插件立即显示界面时，设置 `plugin.json` 的 `previewOnSelect: true`。空参数必须能展示有用的首屏，切换候选时不提交业务操作。列表勾选、日历网格和时钟优先用原生组件。系统剪贴板历史由方舟私有管理，不能通过插件读写其数据库。

## 定位工具

以本文件所在目录为 `SKILL_DIR`。命令使用 `"$SKILL_DIR/scripts/ark"`，下文简写为 `ark`。[独立开发包](references/setup.md)自带 CLI、SDK 和模板。仓库内或指向仓库的符号链接也可直接运行。只复制了 Skill 文档时，将 `ARK_HOME` 设为可信的方舟仓库根目录。不要从待分析的插件目录加载 CLI。

先看 `node -v`，使用 Node.js 24.15 或更新版本。运行 `ark doctor --json` 检查工具链。独立包将 `ARK_LAUNCHER_WORKER` 设为可信新版 macOS 客户端的 `Contents/MacOS/tbox-desktop`。完整仓库可执行 `pnpm desktop:build` 生成默认执行器。只有 Python 需要 `ark setup python`，只有 Rust 需要 `rustup target add wasm32-unknown-unknown`。缺少 macOS 时可编译检查，明确标记未运行的验证。

## 实施

1. 新项目执行 `ark create "/绝对路径/新目录" --lang ts --id local.example --name "工具名" --keyword "触发词"`。支持 `ts`、`js`、`python`、`rust`。已有项目先读 `plugin.json`、主文件和 `ark-tests.json`，保留稳定 ID 与用户修改。只编译可信源码，Cargo 可能在开发机执行构建脚本。检查外部成品时使用 `ark preview --built <成品目录>`，不运行成品夹带的脚本。
2. 以当前工程的模板与 SDK 声明为准。阅读 [接口与权限](references/protocol.md) 选择语言入口、布局和动作。实现用户功能并同步更换模板断言，避免保留示例业务。
3. 执行 `ark build <工程>`、`ark preview <工程> --query "示例参数" --json`，再跑 `ark test <工程> --json`。命令行参数不含触发词。至少测试正常输入、空输入或边界、一次回调或主要动作。涉及权限时同时测允许与拒绝。见 [交互场景和调试](references/testing.md)。不要将用户敏感数据放进测试、日志或命令行。
4. 需要可视化时运行 `ark dev <工程>`，在 Mac「设置 → 菜单栏与快捷键 → 通用 → 管理插件 → 开发模式…」选择生成的 `target/plugin`，确认临时权限后试运行。没有图形交互条件时，可用 `ark dev <工程> --once --query "示例"`。仅对自己启动的监听进程做清理。
5. 正式交付前按需要执行 `ark version patch <工程>` 和 `ark pack <工程> --json`。新工程首次交付保留初始版本。验证 ZIP 只有清单、入口和可选 HTML。提供工程目录、ZIP 路径、唤起示例、所需权限和实测结果。安装时在「导入或更新…」选择 `target/plugin` 或解压后直接包含 `plugin.json` 的 `<id>-<version>/` 子目录，权限由用户确认。清楚区分模拟动作、原生试运行和正式安装。
