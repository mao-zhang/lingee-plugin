# opencode-lingee-auth

把 **金蝶灵基（Kingdee Lingee）** 的订阅变成 OpenCode / magpie 的供应商，让 Claude Code、Codex、Gemini CLI、OpenCode 等 harness 都能用你的灵基订阅。

插件直接和 `app.lingee.com` 通信，用灵基账号密码或手机验证码登录，**不需要安装或运行灵基桌面端**；`magpie quota` 能显示积分额度。

> 非官方插件，与金蝶无隶属关系。灵基的登录/模型接口不是公开 API，升级后可能变化；插件会明确报错而不是静默失败。

## 安装

```bash
magpie plugin add /path/to/lingee-plugin
# 发布到 npm 后也可以
magpie plugin add opencode-lingee-auth
```

在 magpie 应用里：插件 → 添加插件 → 填这个文件夹的路径。

## 登录

```bash
magpie plugin login lingee
```

会列出两种方式：

| 方式 | 需要 | 说明 |
| --- | --- | --- |
| 灵基账号密码 | 账号 + 密码 | 手机号或邮箱；密码在内存里用灵基登录页的公钥 RSA 加密后发给 `work/auth/login`，不保存、不写日志 |
| 灵基手机验证码 | 手机号 | 先发验证码，再在终端/应用里粘贴收到的验证码 |

- 账号格式：邮箱直接填写；手机号可填 `13800138000`、`86-13800138000` 或 `+86 13800138000`，插件会统一成灵基登录页使用的 `86-13800138000`。其他国家用 `1-4155551234` 这种“国家码-号码”格式。
- **多租户**：如果账号属于多个租户，登录时会要求填“租户代码”（登录页里显示的租户 code/name/id 都可以）；只填一个默认租户时可以留空。
- **二次验证（MFA）**：如果灵基要求二次验证，插件会提示输入收到的验证码（magpie 的 code 步骤）。
- **人机验证**：账号密码登录走的是灵基登录窗口自己的接口，正常不需要图形验证码；如果服务端触发风控要求验证码，会返回明确错误，此时可改用手机验证码方式。

登录后：

```bash
magpie provider test lingee
magpie provider test lingee deepseek-v4.1-flash
magpie models | grep lingee
```

## 额度（积分）

`magpie quota` 会显示：

- `订阅积分`：已用 / 总额（`work/user/points` 的 `usedPoints` / `totalPoints`）
- `共享积分`：共享池的已用 / 总额（`sharedUsed` / `sharedQuota`，不参与路由判断）
- 过期时间（`expireDate`）

额度在 magpie 的供应商账号卡片、`magpie quota` 和网关 `GET /v1/magpie/quotas` 中都能看到。

## 每日签到（成长计划）

灵基客户端的 Growth Program 每天可签到一次领积分（连续签到还有额外点数）。插件实现了 magpie 的 `auth.checkin` 钩子：

- 在 magpie 里打开 lingee 账号的「每日签到」开关后，magpie 每天按设置的时间（`checkinAt`，默认 10:03）自动签一次；只有 magpie 在运行的那天才执行，漏掉的一天不能补。
- 也可以随时手动签：应用账号卡片上的签到按钮，或 `magpie accounts checkin`。
- 已经签过的账号返回 `done`，不会重复领；领取结果（积分、连续天数）由 magpie 记录并显示在账号卡片上。

实现上先读 `GET /api/discovery/growth/user/overview` 判断 `signIn.signedInToday`，未签才 `POST /api/discovery/growth/user/sign-in`；两个接口都带登录得到的 kwork token（与 `/work/user/points` 相同），签到的 `grantedPoints` 就是本次领取的积分。

## 使用

```bash
magpie claude lingee/deepseek-v4.1-flash
magpie codex lingee/kimi-k3
```

或在 magpie 应用里给任意 agent 选 `lingee/<model>`。

## 模型

插件向 magpie 提供灵基客户端当前展示的 12 个聊天模型（从租户目录里筛选，带订阅的积分倍率）：

| 模型 | 请求模型（上游能力键） | 上下文 | 输出 |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | `work_manage/fast/default/lg_harness_turn` | 1M | 384k |
| DeepSeek V4 Pro | `work_manage/DeepSeek-V4-Pro/default/lg_harness_turn` | 1M | 384k |
| GLM-5.2 High / Max | `build/deep/default/default` / `work_manage/GLM-5.2/...` | 1M | 128k |
| GLM-5.3 High | `work_manage/expert/default/lg_harness_turn` | 1M | 131k |
| Kimi K3 | `work_manage/Kimi-K3/default/lg_harness_turn` | 1M | 131k |
| Kimi K3.1 Pro | `build/Kimi-K3.1-Pro/default/default` | 1M | 131k |
| Qwen3.6 Plus | `qwen3.6-plus-prd` | 1M | 65k |
| Qwen3.8 Flash | `work_manage/Qwen3.8-Flash/default/lg_harness_turn` | 1M | 131k |
| Qwen3.8 Max | `work_manage/Qwen3.8-Max/default/lg_harness_turn` | 1M | 131k |
| Step-5 Preview | `build/Step-5-Preview/default/default` | 1M | 65k |
| Tencent Hunyuan 4 | `build/Hy4/default/default` | 1M | 64k |

- 实际请求模型由租户目录（`/maas/proxy/v1/lingee/model-config`）动态决定；上表是当前租户的结果。
- 上下文不是租户目录返回的：`model-config` 只有模型键、类型、积分倍率等字段，没有上下文长度；灵基客户端对 `kingdee-maas` 的所有模型都上报 200k，这是客户端的保守值。插件现在统一按 1M 标记：DeepSeek V4.1 Flash / V4 Pro 已实测确认 1,000,000 输入 token（约 97 万成功；超过 100 万返回 `Range of input length should be [1, 1000000]`）；其余模型按各自的原生元数据（大多也在 1M 左右）标记，未逐个实测。输出上限也来自客户端元数据，未逐个实测。
- magpie 默认只显示你勾选的模型；其余模型在 `magpie models` 里会列在 “not exposed (not picked)” 下，用 `magpie provider models lingee +<model>` 加上，或在 magpie 应用里勾选。
- 推理档位（low / high / max 等）是从灵基模型元数据来的真实 `reasoning_effort` 档位，会原样发到上游。实测同一道中等难度题（12 个约数的最小整数），low → max 的 reasoning tokens：
  - DeepSeek V4.1 Flash：318 → 900（max 用满输出预算）
  - GLM-5.3 High：125 → 898
  - Kimi K3：443 → 797

  说明档位有效，但简单问题上 low/high 可能差别很小，`max` 更容易把输出预算全花在思考上（max_tokens 小时可能只返回思考、正文为空）。灵基客户端本身没有这个选择器，它按模型/会话用默认档位（例如 DeepSeek low、GLM/Kimi high）；插件把同一组档位暴露给 magpie，可以自行选择。
- 如果套餐新增模型，插件会在模型目录变化后反映出来；也可以更新 `FALLBACK` 表里的内置元数据。

## 它是怎么工作的

### 登录

- `GET https://app.lingee.com/work/auth/rsa/publicKey` 取公钥；
- `POST /work/auth/login`（密码用公钥 RSA/PKCS#1 v1.5 加密）或 `/send-login-code` + `/login-by-code`；
- 如需要，`POST /work/auth/switch-tenant` 选租户；
- `GET /work/auth/tenant-token` 用 kwork token 换租户令牌（`tenantUserToken` / `tenantRefreshToken` / `expiresAt`）。

### 对话

- `POST https://app.lingee.com/maas/proxy/v1/chat/completions`，带
  `Authorization: Bearer <tenantUserToken>`、`X-Lingee-Tenant-User-Token`、`X-Lingee-Token`、
  `X-Lingee-Tenant-Id` / `X-Lingee-Account-Id` / `X-Lingee-User-Id` 和 `Cookie: kwork_token=…`；
- 模型名用租户目录里的能力键（`lg:…/lg_harness_turn`），并按灵基客户端的习惯补
  `enable_thinking` / `reasoning_effort` / `tool_stream`；
- 租户令牌快到期时用 `auth.refresh` 重新换；kwork token 失效则标记账号需要重新登录。

### 每日签到

- `GET /api/discovery/growth/user/overview` 读 `signIn.signedInToday` / `todayRewardPoints`；
- 未签时 `POST /api/discovery/growth/user/sign-in`，返回的 `grantedPoints` 是本次领取的积分；
- 两个请求都带 `Authorization: Bearer <kwork token>` 和 `Cookie: kwork_token=…`，与客户端的成长计划页一致。

### 请求特征

- 请求头是白名单：只发灵基自己的头，外加 `Content-Type`、`Accept`、`Accept-Language` 和
  Lingee 客户端风格的 `User-Agent`（`…app/lingee/1.10.1 Chrome/128…`）。
- agent/magpie 的 `authorization`（例如 `Bearer magpie`，那是 agent 到本机 magpie 网关的本地令牌）、
  `x-api-key`、`x-stainless-*`、`anthropic-*`、`x-title`、`x-app`、cookies、
  `Origin`/`Referer` 以及 agent 的 `User-Agent` 都不会转发给上游。
- 请求体是标准的 chat/completions 字段，插件只按灵基客户端的习惯追加
  `enable_thinking` / `reasoning_effort` / `tool_stream`，不添加 magpie 专有字段。

## 限制

- **云端接口不是公开 API**：账号密码/验证码/SMS 登录、积分和模型目录都来自灵基客户端自己的接口；服务端升级或调整风控后可能需要更新插件。
- 需要能访问 `https://app.lingee.com`；测试环境可用 `LINGEE_CLOUD_BASE=https://test.lingee.com`，模型目录环境用 `LINGEE_ENV=production` 覆盖。
- 多租户账号需要在登录时填租户代码；留空时使用默认租户。
- 模型列表是 12 个客户端可见模型；套餐变化后由租户目录实时决定。
- 灵基客户端没有“思考强度”选择器，插件是把模型元数据里的档位变成 magpie 的推理档位；档位对上游有效，但 low/high 在简单问题上差别可能很小。

## 安全

- **密码**：只在内存中使用，用灵基下发的 RSA 公钥加密后发给 `https://app.lingee.com/work/auth/login`；不写日志、不持久化。magpie 的登录输入框会掩码显示。
- **令牌**：kwork token、租户令牌由 magpie 保存在 `plugin-auth.json`（权限 600）。这是 OAuth 供应商的常规做法。
- 插件不把你的账号/密码/令牌发给除 `app.lingee.com` 之外的任何地方。
- 发往灵基的请求只带灵基自己的头和白名单里的通用头；`Authorization: Bearer magpie` 是 agent 到本机 magpie 网关的本地令牌，插件会把它替换成灵基租户令牌，不会出现在上游请求里。HTTP 头的白名单已有单元测试，并用带 Claude Code 头的真实网关请求验证过（上游仍返回 200）。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `用户不存在或密码错误` | 检查账号格式（邮箱或 `86-138…`）和密码 |
| 提示二次验证 | 按提示输入收到的验证码；若没有收到，重新登录或改用手机验证码 |
| 提示需要图形验证码/风控 | 改用“灵基手机验证码”方式 |
| `该账号属于多个租户` | 重新登录，在“租户代码”里填登录页显示的企业/租户 |
| 用一段时间后 401 | kwork token 过期；重新 `magpie plugin login lingee` |
| 云端模型列表为空 | 检查 `LINGEE_ENV` 和网络/代理；或 `magpie provider test lingee` 看具体错误 |
| 签到显示 inactive | 这个账号没有参与灵基成长计划，或签到未开启；在灵基客户端里确认 Growth Program |
| 改了插件代码 | 终端里每条 magpie 命令都会按文件夹当前内容加载；应用里把插件关掉再打开 |

环境变量：

- `LINGEE_CLOUD_BASE`：云端基地址，默认 `https://app.lingee.com`
- `LINGEE_ENV`：模型目录的 `env` 参数，默认 `production`
- `LINGEE_USER_AGENT`：覆盖发往灵基的 User-Agent，默认模拟 `app/lingee/1.10.1`

## 开发与测试

```bash
bun test                      # 单元测试（不需要账号）
```

当前验证记录：

- 云端账号（真实账号）：账号密码登录、租户令牌交换、`provider test`（约 0.5–0.7 s）、`magpie quota`（订阅积分 / 共享积分 / 有效期）、云端直连对话和经 magpie 网关的对话（含 `reasoning_effort`）全部通过；带 `Authorization: Bearer magpie` 和 Claude Code 头的网关请求返回 200，上游只收到灵基租户令牌和灵基 UA。
- 长上下文实测：DeepSeek V4.1 Flash 在 212,864 / 508,952 / 970,963 输入 token 时均返回 200，超过 100 万 token 返回 `Range of input length should be [1, 1000000]`；DeepSeek V4 Pro 在 508,670 token 时返回 200。结论是这两个模型的真实输入上限为 1M，客户端统一上报的 200k 只是保守值。
- 本地模拟的 `app.lingee.com` 覆盖了登录后的 loader（请求头白名单、模型键、思考参数）、模型目录、积分、签到、令牌刷新和账户构建的端到端测试，27 个测试全部通过。
- 签到接口用真实账号验证过：`overview` 的字段与客户端一致；首次 `magpie accounts checkin` 返回 `claimed +5`，再跑一次返回 `done`（already），不会重复领取。
- 测试和仓库里不使用真实密码；SMS/MFA 的完整分支依赖服务端实际触发，遇到时按终端提示输入验证码即可。

## 许可

MIT。非官方插件，与金蝶无隶属关系；请使用你自己的合法订阅。
