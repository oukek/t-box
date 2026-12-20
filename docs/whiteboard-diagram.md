# 方舟画板图形规范 v1

输入图中有哪些对象、它们如何连接。画板负责分配原稿 ID、布局、样式、容器和连线。预览通过后，按「插入画板」才会创建可编辑对象。可以给模型、脚本或第三方工具使用同一份 [JSON Schema](whiteboard-diagram-v1.schema.json) 和[报销审批泳道图](examples/whiteboard-swimlane.json)。

## 导入一张图

在画板库点「导入」选取 JSON 文件，或在编辑器选择「文字转图」或「生成图形」中的规范导入入口。下面是一份完整示例。

```json
{
  "version": 1,
  "type": "flow",
  "title": "文章发布",
  "nodes": [
    { "id": "draft", "label": "完成初稿", "shape": "start" },
    { "id": "review", "label": "审核通过？", "shape": "decision" },
    { "id": "revise", "label": "修改稿件" },
    { "id": "publish", "label": "发布", "shape": "end" }
  ],
  "edges": [
    { "from": "draft", "to": "review" },
    { "from": "review", "to": "publish", "label": "是" },
    { "from": "review", "to": "revise", "label": "否" },
    { "from": "revise", "to": "review" }
  ]
}
```

## 字段与限制

| 字段 | 要求 |
| --- | --- |
| `version`、`type`、`title` | 版本号为数字 1，图种见下表，标题为 1 至 80 个字符的非空单行文本 |
| `nodes` | 1 至 60 个节点。每个节点都要有 `id` 和 `label` |
| `id` | 整张图内唯一，1 至 48 个 ASCII 字母、数字、下划线或短横线。保留 `__proto__`、`constructor`、`prototype` |
| 节点的 `label` | 非空，最多 120 个字符，可用换行分隔实体名称与字段 |
| `shape` | 可选。支持 `step`、`decision`、`start`、`end`、`data`、`note`。部分图种使用自己的专用布局 |
| `lane` | 泳道图每个节点必填，角色名非空，最多 24 个字符、全图最多 8 个不同角色 |
| `edges` | 必填数组，最多 100 条。每条的 `from` 和 `to` 引用已有节点 ID。可选的 `label` 最多 40 个字符 |

`type` 的取值如下。

| 图种 | 建议和额外校验 |
| --- | --- |
| `flow` 流程图、`state` 状态图 | 判断节点标为 `decision`，分支条件放在边的 `label`，允许回路 |
| `mind` 思维导图、`org` 组织架构图 | 一棵单根树，父指向子，除根外每个节点恰好有一个上级，禁止循环 |
| `swimlane` 泳道图 | 节点按业务顺序排列，用 `lane` 指定负责人，跨角色也通过边连接 |
| `sequence` 时序图 | 节点表示参与者，最多 12 个。边表示按时间顺序发送的消息，至少一条，每条必须有非空文字，允许重复 |
| `architecture` 系统架构图、`er` 实体关系图 | 用边标注依赖或关系，数据存储可选 `data` 形状 |
| `network` 关系图、`timeline` 时间线 | 可传空边数组。时间线的节点按时间顺序提供 |

只接受表中的字段，不能传 HTML 渲染指令、文件路径、图片地址、坐标、脚本或样式字段。普通文字作为文本显示。除时序图外，不可重复提交相同起点、终点和标签的连线。除关系图和时间线外，多节点图至少要有一条连线。

导入时去掉首尾空白和可选的 Markdown JSON 代码围栏，剩余内容最多 32,000 个 UTF-16 代码单元。各文本长度也按 JavaScript 字符串长度计算。JSON Schema 用于预检。运行时还会复核节点唯一性、端点引用、角色数、树结构和所请求的图种，具体见[契约](../apps/whiteboard/contracts/src/diagram.ts)。

## 离线文字转图

无需额度。连接符支持 `→`、`->`、`=>`，末尾问号标记判断节点。相同名字的节点可在多行复用。在泳道图中同名动作还会区分所属角色。

```text
申请人：提交报销 → 主管：凭证齐全？ → |是| 财务：付款
主管：凭证齐全？ → |否| 申请人：补齐凭证 → 主管：凭证齐全？
```

思维导图和组织架构图可用缩进表达父子关系。

```text
新产品发布
  准备
    用户访谈
    功能验证
  上线
    发布公告
    收集反馈
```

时序图逐行填写消息。

```text
用户 → 网页端：提交订单
网页端 → 订单服务：校验库存
订单服务 → 网页端：返回订单号
网页端 → 用户：确认成功
```

## 画板应用的生成接口

以下代码在方舟画板自己的 SDK 会话中运行。其他应用或外部工具可以生成规范文件供用户导入。它们不能借用画板的会话或账号权限。

```ts
import { validateDiagram } from '@t-box/whiteboard-contracts'

const type = 'flow'
const description = '梳理文章发布流程。审核未通过就退回修改，再次审核。'
const { available } = await client.api.invoke<{ available: boolean }>('eligibility', {})
if (available) {
  // 一次用户意图创建一个键。网络失败后重试同一份请求时保留此键。
  const idempotencyKey = crypto.randomUUID()
  const result = await client.api.invoke<{ diagram: unknown }>(
    'generate',
    { type, description },
    { idempotencyKey, timeoutMs: 120000 },
  )
  const diagram = validateDiagram(result.diagram, type)
  // 展示布局预览，用户确认后作为一次可撤销的编辑插入。
}
```

- 首屏先挂载并调用 `ready()`。联网后核实当前账号、应用、安装代次和运行版本。iPhone 和 iPad 原生端隐藏生成入口，服务端也拒绝相应请求。Web 和 macOS 需要有权限、可用的文本模型以及可用额度或免费模式。没有生成能力仍保留本地文字转图和规范导入。
- 描述为 1 至 4,000 个字符。模型接收描述、图种和公开规范，附带画板应用的[生成指令](../apps/whiteboard/server/src/generation.ts)。不会自动附带当前原稿、历史记录、其他节点或图片。
- 服务端先校验身份、安装状态、可用额度和请求内容，再调用现有的模型计量与审计服务。相同请求键只对应一份需求。超时或处理中时用原键查询。不同描述或图种使用新键。模型生成结束后取消插入只丢弃预览，已经发生的模型调用仍按账号规则计量。
- 生成结果和手动导入共用结构与语义校验。模型输出无法通过校验时保留输入并给出可重试提示，不把供应商的原始错误展示给用户。在编辑器中插入的整张图可以一次撤销。

## 图形规范与原稿

规范交换图种、节点和关系。继续编辑时请保存到画板库，或导出 `.arkboard`。原稿还包含笔迹、布局、样式、底图和图片内容，分享原稿时收件人可以移开遮挡物。只需要分享最终画面的场景可导出 PNG。

单张原稿支持最多 2,000 个对象、3,000 条连线，原稿 JSON 最多 850,000 字节。图片独立存储，导出原稿时一起打包，单文件上限 10 MiB。导入原稿会分配新的画板 ID。导入规范时分配新的对象 ID，因此同一张图可多次插入。
