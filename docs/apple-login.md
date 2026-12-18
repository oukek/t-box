# 通过 Apple 登录

## 方舟正式环境操作清单

用 Account Holder 或 Admin 登录 [Apple Developer](https://developer.apple.com/account/)，在 Membership details 核对团队 `8BQ285B3J2`。已有同用途 Services ID 时先查看它的关联关系。以下 `cn.tboxos.ark.web` 是本项目建议新注册的标识，以 Apple 成功注册的值为准。

### 1. 打开主应用的 Apple 登录

1. 进入 [Identifiers](https://developer.apple.com/account/resources/identifiers/list)，右上角选择 App IDs。点现有的 `cn.tboxos.ark`。名称末尾带 `.share` 的是分享扩展，保持不变。
2. 在 Capabilities 勾选 Sign in with Apple，点 Configure 或 Edit，选 Enable as a primary App ID。如果已经是主 ID，保留原设置。若已归组到其他主 ID，先核对已有用户关联，不直接解除分组。
3. 新配置的 Server-to-Server Notification Endpoint 留空。已有推送、App Groups 和 Associated Domains 保留。点 Save，按提示 Confirm。

### 2. 创建 Web 和 Mac 共用的 Services ID

1. 在 Identifiers 左上点 + → Services IDs → Continue。Description 填 `T Ark Web Login`，Identifier 填 `cn.tboxos.ark.web`。点 Continue → Register。
2. 回到 Identifiers，右上切换 Services IDs，点刚才的记录。勾选 Sign in with Apple → Configure。
3. Primary App ID 选 `cn.tboxos.ark`。在 Website URLs 下点击 + 或直接填写下表。

| 栏目 | 复制内容 |
| --- | --- |
| Domains and Subdomains | `tboxos.cn,api.tboxos.cn` |
| Return URLs | `https://api.tboxos.cn/api/v1/auth/apple/callback` |

4. 按页面提示点 Next → Done → Continue → Save。重新打开核对两个域名和一个回调。域名不带协议，回调必须带 HTTPS，末尾无斜杠。Apple 只回到 API，随后 API 将 Web 送到方舟同源回调页，Mac 送回系统授权会话。

### 3. 创建登录专用密钥

1. 在 [Keys](https://developer.apple.com/account/resources/authkeys/list) 点 +，Key Name 填 `T Ark Apple Login`，勾选 Sign in with Apple → Configure，Primary App ID 选 `cn.tboxos.ark`。
2. 点 Save → Continue → Register。记录 Key ID，点 Download，安全备份下载的 .p8。只能下载一次。保留原推送和 App Store Connect 上传密钥。
3. 将登录密钥以 `apple-signin.p8` 为文件名放在 PM2 服务器 `/www/wwwroot/tbox/shared/secrets/` 中，只允许 API 运行用户读取，不提交 Git。多实例使用相同的方舟凭证加密密钥。
4. 编辑现有 `/www/wwwroot/tbox/shared/api.env`，只新增或更新下列六项。若实际 Services ID 有变化，同步替换。

```dotenv
APPLE_TEAM_ID=8BQ285B3J2
APPLE_KEY_ID=替换为刚记录的KeyID
APPLE_KEY_PATH=/www/wwwroot/tbox/shared/secrets/apple-signin.p8
APPLE_SERVICE_ID=cn.tboxos.ark.web
APPLE_CALLBACK_URL=https://api.tboxos.cn/api/v1/auth/apple/callback
APPLE_WEB_ORIGIN=https://tboxos.cn
```

### 4. 刷新 iOS 和 iPadOS 主应用分发描述文件

1. 在 [Profiles](https://developer.apple.com/account/resources/profiles/list) 点 + → Distribution → App Store Connect → Continue，选 `cn.tboxos.ark`。选择与现有 GitHub `IOS_P12_BASE64` 匹配的 Apple Distribution 证书，命名 `TArkAppleLogin` → Generate → Download。
2. 在 Mac 终端执行下面命令。若实际下载文件名不同，按下载文件名修改。第一条应看到 Default，第二条将描述文件复制到剪贴板。

```bash
security cms -D -i ~/Downloads/TArkAppleLogin.mobileprovision | python3 -c 'import plistlib,sys; print(plistlib.loads(sys.stdin.buffer.read())["Entitlements"]["com.apple.developer.applesignin"])'
base64 -i ~/Downloads/TArkAppleLogin.mobileprovision | pbcopy
```

3. 打开 [GitHub Environments](https://github.com/oukek/t-box/settings/environments) → ios-release → Environment secrets → IOS_PROFILE_BASE64 右侧铅笔 → 粘贴 → Update secret。保留 IOS_SHARE_PROFILE_BASE64。

### 5. 部署后核对

1. 确认待部署分支包含登录代码。运行 [后端部署（PM2）](https://github.com/oukek/t-box/actions/workflows/api-pm2.yml)，手动运行时 expected_sha 和 release_title 留空，勾选 start_services。
2. 打开 [线上登录配置](https://api.tboxos.cn/api/v1/auth/apple/configuration)，核对 ios、web、mac 都是 true。404 先查 API 版本和代理，false 先查对应环境变量及密钥读取权限。配置可用仍需实际授权验证。
3. 发布包含登录页的 Web 主界面，确认站点提供 [回调页](https://tboxos.cn/apple-login.html) 和 [回调脚本](https://tboxos.cn/apple-login.js)，不要将它们重写为首页。API 回调须允许表单 POST。不要记录回调请求体、响应 Location、授权码或令牌。
4. Mac 需要包含系统授权桥接的新版整包。iPhone 和 iPad 共用新版 iOS 包，按 [iOS 发布流程](ios-app-store-release.md) 上传 TestFlight 实测。

## 数据和验收

- Apple 登录不申请姓名、邮箱。首次登录且没有关联账号时创建新账号。已有账号请先用原方式登录，在「设置 → 账号设置 → 安全 → Apple 账号」授权，核对关联账号后确认绑定或更换。Apple 登录的用户也可以在这里绑定手机号和微信。
- 同一个 Apple 账号关联多个方舟账号时，登录后选择要进入的账号。各账号数据独立，不会因 Apple 关联自动共享手机号或微信。解绑后须至少保留一种当前端可用的登录方式。
- 升级时自动迁移旧 Apple 关联并保留方舟用户 ID。旧版 API 无法读取迁移后的 Apple 关联，请在升级前备份，回退时配套恢复数据并核对升级后的新增绑定。
- API 使用 Apple 返回的授权码换取令牌，校验签名、签发方、有效期、受众和 nonce。五分钟一次性凭证仅留在原客户端。使用同一 Team 下 Apple 用户标识的摘要关联账号。加密保存各客户端的刷新令牌，最后一个关联解除后才排队撤销该 Apple 账号的令牌。
- 正式签名前在四端用同一 Apple 账号完成首次登录、退出、再次登录，核对方舟用户 ID 相同。检查取消、回调过期、断网重试、原登录方式。停用测试账号后确认旧会话失效、授权撤销成功、再次注册使用新 ID。审核前检查登录入口、隐私政策链接和截图是否与送审包相符。
- 本地隔离数据库执行 `cd api && pnpm exec tsx test/apple-login.integration.ts`。测试使用临时签名密钥和模拟 Apple 接口，包含隐藏邮箱和无资料凭证，不会访问真实 Apple 账号。

参考 [Apple 网站授权配置](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web)、[身份校验](https://developer.apple.com/documentation/signinwithapple/verifying-a-user)、[撤销授权](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple)。
