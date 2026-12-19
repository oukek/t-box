# 交互场景和调试

`ark-tests.json` 是场景数组。每个场景从一次独立搜索开始，可省略首次 `expect` 并直接测试 `steps`。每步使用当前面板声明的动作，`expect` 以点路径做深相等比较。期望失败时只写 `expectError`。例如 TypeScript 默认模板可用以下断言。

```json
[
  {
    "name": "编辑后转大写再复制",
    "query": "abc",
    "permissions": ["clipboard.write"],
    "expect": { "actions.0.value": "abc" },
    "steps": [
      { "action": "upper", "fields": { "text": "Ark" }, "expect": { "actions.0.value": "ARK" } },
      { "action": "copy", "expect": { "effect.type": "copy", "effect.value": "ARK" } }
    ]
  },
  {
    "name": "未授权",
    "query": "abc",
    "steps": [{ "action": "copy", "expectError": "permission" }]
  }
]
```

- `permissions` 仅模拟清单权限的子集，默认空。可在场景中传 `storage` 作为模拟偏好，未授权时不交给插件。`file` 与 `get` 步骤需提供 `data` 模拟返回文本。模拟器不访问网络、文件选择器、应用或剪贴板。`copy/open/close/fill` 返回 `effect` 并结束当前面板。
- 常见错误码包括 `permission`、`domain`、`action`、`data`、`storage`、`empty` 和 `panel`。`timeout` 指插件运行超过限制，`worker_timeout` 指执行器进程超过 2.5 秒仍未完成。检查代码、输入规模与系统负载，保留原断言复验。
- 单次预览示例 `ark preview <工程> --query abc --action upper --fields '{"text":"Ark"}' --grant clipboard.write --json`。检查 `result` 和 `traces`。有连续状态时写进 `steps`。仅需要看产物时用 `ark preview --built <解压目标>/<id>-<version> --query abc --json`。ZIP 自带一层目录，路径必须直接包含 `plugin.json`。
- JS / TS 用 `ark.log` 或 `console.warn`，Python 用 `ark.log`，Rust 用 `.log(Level::Info, "完成")`。命令行从源码预览会把 TS 的 JS 异常位置映射回源码。Python 运行异常可能指向生成的 JS，Wasm 陷阱无 Rust 源码栈，可用原生单测定位。
- 原生开发卡片的「调试控制台」显示最近一次执行的耗时、输入、输出、日志和异常。源码保存后自动构建，修复后重跑当前查询，按钮不会自动重放。改变身份、权限、域名、触发条件或入口时重新选择开发目录并确认。结束时点「停止开发」，仅停 CLI 不会结束客户端会话。
