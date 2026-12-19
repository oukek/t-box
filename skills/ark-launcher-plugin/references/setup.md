# 独立开发包

解压 `ark-launcher-plugin.zip` 后保留整个 `ark-launcher-plugin` 目录。它同时是 AI Skill 和开发工具包。可以直接打开 `SKILL.md`，也可将整个目录放入 AI 工具的技能目录。Codex 可用 `~/.codex/skills/ark-launcher-plugin`，已有同名技能时先检查来源，不覆盖已有工程或链接。

## 在 Mac 上试用

准备 Node.js 24.15 或更高版本。开发包内包含 TypeScript 编译器，JS 和 TS 无需另装 npm 依赖。终端进入解压后的 `ark-launcher-plugin` 目录，再执行下面的命令。

```sh
export PATH="$PWD/scripts:$PATH"
ark create "$HOME/ArkPlugins/text-demo" --lang ts --name "文本示例" --keyword "示例"
cd "$HOME/ArkPlugins/text-demo"
ark build
ark pack
```

`ark preview`、`ark test`、`ark dev --query` 还需要支持插件调试的方舟 macOS 客户端。指定可信客户端包内的真实可执行文件，例如已安装的新版正式客户端可使用下列路径。旧版本不含插件执行器时请换新版，开发包不包含客户端、账号或签名凭证。

```sh
export ARK_LAUNCHER_WORKER="/Applications/T方舟.app/Contents/MacOS/tbox-desktop"
ark doctor
ark test
ark preview --query "hello" --action upper --fields '{"text":"方舟 Ark"}' --json
ark dev --query "hello"
```

在客户端「管理插件 → 开发模式…」选中 `target/plugin`，确认临时权限后试运行。按 **⌃⌘空格** 输入 `示例 hello`。编辑 `main.ts` 并保存，观察真实面板和调试控制台。终端按 Ctrl+C 停止监听，再在客户端点「停止开发」。

- JS / TS、Python 与 Rust 模板自带说明和测试。Python 需要 Python 3.9+ 及 `ark setup python` 安装指定版本的 PScript。Rust 需要 Rust 工具链及 `rustup target add wasm32-unknown-unknown`。首次获取编译依赖可能需要网络。
- 开发包提供 `examples/macos-launcher/web-card` 和 `text-kit` 两个示例。`ark preview --built <示例目录> --query "小方"` 可直接运行成品。
- 通过 `ark pack` 分发生成的插件 ZIP。安装时解压，选择直接包含 `plugin.json` 的目录。无需分发开发工具、项目源文件和本地调试数据。
- 如果同时有完整方舟源码，清除外部 `ARK_HOME` 配置即可使用包内工具，或将其明确指向可信仓库。源码仓库使用 `pnpm ark:skill` 重新生成独立开发包。
