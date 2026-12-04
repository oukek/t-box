# 宿主与应用边界

更新：2026-12-03。本批将应用业务实现移回应用目录，不变更现有业务表结构、数据格式、ID、已发布 URL 和存储路径。没有执行生产数据库或文件迁移。

## 已落地的边界

| 事项 | 应用负责 | 宿主负责 |
| --- | --- | --- |
| 账号停用 | `apps/*/server/src/account-lifecycle.ts` 处理自己的状态；不删除业务记录与作者关联 | 身份、会话、安装授权、平台后台任务；统一事件调度 |
| 默认账本 | 账本 `accountLifecycle.registered`，存在成员数据时不重复创建 | 在注册事务内派发 registered；初始化脚本也走同一入口 |
| 通知 | calendar/time 的 notification-source 输出原有提醒标识、内容与跳转 | 聚合、投递、去重和已读状态 |
| 商品创作 | shop-tools 的 creative-model、optimization-prompts：商品/SKU 内容与结果解析 | 调用范围内的 CreativeServices：模型、计费、文件授权和图片能力 |
| 应用路由 | moments/shop-tools 的 public-routes、ledger 的 standalone-routes | 统一 HTTP 挂载，账号认证、限流与 subject 注入 |
| 存储迁移 | ledger/storage-migration 处理账本图标 | 通用文件迁移、校验及协调；操作命令保持原有入口 |
| 应用信息 | manifest / 应用 presentation 提供名称、图标、介绍 | 顶部菜单与通用关于弹窗，显示实际运行版本 |
| 分享入口 | moments/public-entry 定义现有链接解析、读者页面和分享能力 | 可信静态注册和统一分发；不新增 URL 兼容层 |
| 登录与平台政策 | 本地应用声明、可信 shell 适配声明方法能力与登录意图 | 通用推荐展示、当前应用校验、iOS AI 能力拦截 |

## 事务与数据保证的实现方式

`packages/server-foundation/src/account-lifecycle.ts` 是内部服务端契约。`api/src/applications/account-lifecycle.ts` 只做可信应用注册、subject 计算和顺序调度。身份服务不再导入应用服务，也不再出现应用表名。

所有处理器使用同一个 EntityManager；不调用网络服务、不独立提交。任何应用处理失败，账号停用记录、凭据解除、会话撤销、应用状态一起回滚。应用处理器对已停用状态不重复递增 generation；无副作用的应用显式声明 none。

调度遍历所有注册的应用处理器，而非当前安装列表，避免遗漏卸载后保留的数据。动态业务表不由宿主枚举。images 是平台 AI 任务适配，相关执行取消仍由平台任务系统处理。

账单金额、记录、成员、原作者和附件均保留。永久停用后的显示标记、其他关联账号不受影响、重新注册使用新 ID 等规则维持之前实现。公开文件读取权限不因本次整理改变。

### 刻意保持不变的行为

- 默认账本仍在注册时创建。本批优先做职责拆分，不同时改变初始化时机；直接改为首次访问会改变新账号和部分测试/API 的可观察行为。
- 日历通知仍使用现有 Asia/Shanghai 约定；没有在结构调整中改变提醒触发日期。
- 日历/时间已发布的本地包仍使用导航参数请求登录。其精确识别已移到应用 shell 的 loginIntent，不再由通用 SDK 按应用 ID 分支。这里没有增加另一套实现；删除前需确认所有仍受支持的本地包完成升级。
- 原来的公开分享、采集、账本 API URL 直接由应用挂载，未增加旧接口转发层。iOS AI 拦截改为可信方法能力声明，仍拒绝原有 creative 调用，不只依赖界面隐藏。

## 检查与验证

`pnpm check:apps` 新增 `scripts/check-host-boundaries.mjs`：校验应用账号生命周期显式导出及注册；阻止身份服务导入应用后端、宿主直接 SQL/QueryBuilder 访问已知应用表、非实体装配模块导入应用实体，以及通用运行时按已知应用 ID 分支。静态检查无法替代代码审查，动态 SQL/间接调用仍需审查。

保留合理的可信静态装配：注册应用模块、汇集实体/数据库扩展、注入通用平台能力、校验权限。应用可调用平台公开能力，宿主可调用应用公开契约，但双方不访问对方内部实现来完成业务。

验证命令：

```sh
pnpm check:apps
pnpm check:business
pnpm --filter @t-box/api typecheck
pnpm --filter @t-box/app build
MYSQL_DATABASE=t_box_test_phone pnpm --filter @t-box/api exec tsx test/account-deactivation.integration.ts
MYSQL_DATABASE=t_box_test_phone pnpm --filter @t-box/api exec tsx test/host-boundaries.integration.ts
pnpm test:shop-tools
```

两项集成入口先检查测试库命名，再创建随机独立测试库，最后只删除自己创建的测试库。停用测试比较业务快照、金额与附件字节，并注入处理器故障验证事务回滚、重复处理、其他账号、原登录方式重新注册新 ID。边界集成入口复用通知、账本、OSS 和跨境工具已有回归。

测试通过说明覆盖场景下行为与数据保持一致，不是对所有未知生产状态的绝对保证。实际发布前仍应按发布清单备份数据库和存储配置，不删除旧发布回执；本轮没有提交、推送或部署。
