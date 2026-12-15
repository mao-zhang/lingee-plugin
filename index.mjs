// opencode-lingee-auth — the 金蝶灵基 (Kingdee Lingee) subscription as a
// provider for OpenCode and magpie.
//
// Lingee ships no CLI. This plugin signs in to the same cloud endpoints the
// Lingee sign-in window uses (Kingdee Cloud web authorization, account
// password or SMS), keeps the kwork token in magpie, and calls the MaaS chat
// endpoint with the tenant token. Requests carry only Lingee's own headers
// and a Lingee client User-Agent; nothing from the agent or magpie is
// forwarded upstream.

import {
  maasBase,
  LINGEE_UA,
  LINGEE_ACCEPT_LANGUAGE,
  msOf,
  newJar,
  normalizeUsername,
  isEmail,
  loginPassword,
  sendLoginCode,
  loginByCode,
  verifyMfa,
  finishLogin,
  oauth2Config,
  authorizeUrl,
  oauthTenants,
  pickOAuthTenant,
  oauthLogin,
  finishOAuthLogin,
  tenantToken,
  maasHeaders,
  fetchPoints,
  pointsUsage,
  fetchTenantCatalog,
  parseTenantCatalog,
  tuneChatBody,
  fetchGrowthOverview,
  claimDailySignIn,
} from "./src/cloud.mjs"
import { startCallbackServer } from "./src/loopback.mjs"

const PROVIDER = "lingee"
const PROVIDER_NAME = "金蝶灵基 Lingee"

// The models Lingee's own client lists for a typical tenant, with the fields
// its client reports. Used before the first live catalog read and as metadata
// for models the tenant catalog does not describe.
// Lingee's client reports 200k context for every kingdee-maas model, but that
// is a conservative client-side value. DeepSeek V4.1 Flash / V4 Pro accept
// 1,000,000 input tokens upstream (verified: ~971k accepted; >1M rejected
// with "Range of input length should be [1, 1000000]"). The other models are
// marked 1M from their native metadata (~1M each), without individual probes.
const FALLBACK = [
  { id: "deepseek-v4.1-flash-prd", name: "DeepSeek V4.1 Flash", ctx: 1000000, out: 384000, image: true, cost: [0.29754, 1.19015, 0.01488] },
  { id: "deepseek-v4-pro-prd", name: "DeepSeek V4 Pro", ctx: 1000000, out: 384000, image: false, cost: [0.435, 0.87, 0.003625] },
  { id: "glm-5.2-high-prd", name: "GLM-5.2 High", ctx: 1000000, out: 128000, image: false, cost: [1.1, 3.851, 0.275] },
  { id: "glm-5.2-max-prd", name: "GLM-5.2 Max", ctx: 1000000, out: 128000, image: false, cost: [1.1, 3.851, 0.275] },
  { id: "glm-5.3-high-prd", name: "GLM-5.3 High", ctx: 1000000, out: 131072, image: false, cost: [1.4, 4.4, 0.26] },
  { id: "kimi-k3-prd", name: "Kimi K3", ctx: 1000000, out: 131072, image: true, cost: [3, 15, 0.3] },
  { id: "kimi-k3.1-pro-prd", name: "Kimi K3.1 Pro", ctx: 1000000, out: 131072, image: true, cost: [3, 15, 0.3] },
  { id: "qwen3.6-plus-prd", name: "Qwen3.6 Plus", ctx: 1000000, out: 65536, image: true, cost: [0.5, 3, 0.05] },
  { id: "qwen3.8-flash-prd", name: "Qwen3.8 Flash", ctx: 1000000, out: 131072, image: true, cost: [0.11875, 0.40073, 0.01187] },
  { id: "qwen3.8-max-prd", name: "Qwen3.8 Max", ctx: 1000000, out: 131072, image: true, cost: [1.77744, 5.33231, 0.22218] },
  { id: "step-5-preview-prd", name: "Step-5 Preview", ctx: 1000000, out: 65536, in: 1000000, image: true, cost: [0.959, 2.741, 0.048] },
  { id: "tencent-hy4-prd", name: "Tencent Hunyuan 4", ctx: 1000000, out: 64000, image: true, cost: [0.834, 2.501, 0.042] },
]

function keyOf(apiId) {
  return String(apiId).replace(/-prd$/, "")
}

// The reasoning levels Lingee's own model picker offers; magpie sends the
// chosen one as reasoning_effort.
const VARIANT_LEVELS = {
  "deepseek-v4.1-flash": ["low", "high", "max"],
  "deepseek-v4-pro": ["high", "max"],
  "glm-5.2-high": ["high", "max"],
  "glm-5.2-max": ["high", "max"],
  "glm-5.3-high": ["low", "high", "max"],
  "kimi-k3": ["low", "high", "max"],
  "kimi-k3.1-pro": ["low", "high", "max"],
  "qwen3.6-plus": ["low", "medium", "high"],
  "qwen3.8-flash": ["low", "medium", "xhigh"],
  "qwen3.8-max": ["low", "medium", "xhigh"],
  "step-5-preview": ["low", "medium", "high"],
  "tencent-hy4": ["high"],
}

function variantsOf(apiId) {
  const levels = VARIANT_LEVELS[keyOf(apiId)] || []
  return Object.fromEntries(levels.map((level) => [level, { reasoningEffort: level }]))
}

function configModel(id, name, limit, image, cost) {
  const m = {
    name,
    id,
    limit: { context: limit.context, output: limit.output },
    reasoning: true,
    tool_call: true,
    modalities: { input: image ? ["text", "image"] : ["text"] },
    variants: variantsOf(id),
  }
  if (limit.input) m.limit.input = limit.input
  if (Array.isArray(cost)) m.cost = { input: cost[0], output: cost[1], cache_read: cost[2], cache_write: 0 }
  return m
}

// The config hook's model list: OpenCode 1.x config models, keyed by the
// friendly id an agent types (`lingee/deepseek-v4.1-flash`); `id` is what
// goes into the request body.
function fallbackModels() {
  const out = {}
  for (const m of FALLBACK) {
    out[keyOf(m.id)] = configModel(m.id, m.name, { context: m.ctx, output: m.out, input: m.in }, m.image, m.cost)
  }
  return out
}

function prettyName(apiId) {
  const hit = FALLBACK.find((m) => m.id === apiId)
  if (hit) return hit.name
  return String(apiId)
    .replace(/-prd$/, "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

// A model as OpenCode's runtime Model, which is what provider.models must
// return: the map key is the id agents use, `api.id` is what the plugin sends
// upstream.
function runtimeModel(raw, keyOverride, apiUrl = maasBase(), nameOverride = "") {
  const apiId = raw?.api?.id || raw?.id
  if (!apiId) return null
  const key = keyOverride || keyOf(apiId)
  const caps = raw.capabilities || {}
  const limit = raw.limit || {}
  const cost = raw.cost || {}
  const input = caps.input || {}
  const output = caps.output || {}
  const modalities = (obj) => ({
    text: obj.text !== false,
    image: obj.image === true,
    audio: obj.audio === true,
    video: obj.video === true,
    pdf: obj.pdf === true,
  })
  return [
    key,
    {
      id: key,
      providerID: PROVIDER,
      name: nameOverride || prettyName(apiId),
      api: { id: apiId, url: apiUrl, npm: "@ai-sdk/openai-compatible" },
      status: "active",
      headers: {},
      options: {},
      cost: {
        input: Number(cost.input) || 0,
        output: Number(cost.output) || 0,
        cache: { read: Number(cost.cache?.read) || 0, write: Number(cost.cache?.write) || 0 },
      },
      limit: {
        context: Number(limit.context) || 200000,
        output: Number(limit.output) || 8192,
        ...(limit.input ? { input: Number(limit.input) } : {}),
      },
      capabilities: {
        temperature: caps.temperature === true,
        reasoning: caps.reasoning === true,
        attachment: caps.attachment === true || input.image === true,
        toolcall: caps.toolcall !== false,
        input: modalities(input),
        output: modalities(output),
        interleaved: false,
      },
      release_date: typeof raw.release_date === "string" ? raw.release_date : "",
      variants:
        raw.variants && typeof raw.variants === "object" && !Array.isArray(raw.variants) && Object.keys(raw.variants).length > 0
          ? raw.variants
          : variantsOf(key),
    },
  ]
}

// The cloud account's catalog: the tenant's enabled chat models, with the
// plan's points multiplier. Built-in metadata fills in what the catalog does
// not carry (limits, image input).
function catalogFromCloud(json) {
  const catalog = parseTenantCatalog(json)
  // The client shows this curated set; the tenant catalog also carries
  // pre-release, internal and routing-only entries. Keep the curated ones,
  // and if the plan has none of them, the other normal-looking chat models.
  const known = new Set(FALLBACK.map((m) => m.id))
  let entries = Object.entries(catalog).filter(([id]) => known.has(id))
  if (entries.length === 0) {
    entries = Object.entries(catalog).filter(
      ([id]) => !/-pre$/.test(id) && !/itwork/i.test(id) && !/-chat$/.test(id),
    )
  }
  const out = {}
  for (const [modelId, meta] of entries) {
    const f = FALLBACK.find((m) => m.id === modelId)
    const apiId = meta.turnId || modelId
    const raw = {
      id: apiId,
      api: { id: apiId },
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: f?.image === true,
        toolcall: true,
        input: { text: true, image: f?.image === true },
        output: { text: true },
      },
      limit: { context: f?.ctx ?? 200000, output: f?.out ?? 32768, input: f?.in },
      cost: f ? { input: f.cost[0], output: f.cost[1], cache: { read: f.cost[2], write: 0 } } : undefined,
      status: "active",
    }
    const hit = runtimeModel(raw, keyOf(modelId), maasBase(), prettyName(modelId))
    if (!hit) continue
    if (meta.rate) hit[1].rate = meta.rate
    out[hit[0]] = hit[1]
  }
  const order = new Map(FALLBACK.map((m, i) => [keyOf(m.id), i]))
  return Object.fromEntries(
    Object.entries(out).sort((a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999)),
  )
}

// A tiny OpenAI-shaped error body, so the agent shows the real reason.
function errorResponse(status, message, type = "lingee_cloud") {
  return new Response(JSON.stringify({ error: { message, type } }), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

// The only request headers sent toward Lingee. Agent/magpie headers
// (Authorization: Bearer magpie, x-api-key, x-stainless-*, anthropic-*,
// x-title, x-app, cookies, origin, referer) are deliberately not forwarded.
function lingeeHeaders(stream = false) {
  const h = new Headers()
  h.set("content-type", "application/json")
  h.set("accept", stream ? "text/event-stream" : "application/json")
  h.set("accept-language", LINGEE_ACCEPT_LANGUAGE)
  h.set("user-agent", LINGEE_UA)
  return h
}

export const LingeeAuthPlugin = async ({ client } = {}) => {
  const log = (level, message) => {
    try {
      client?.app?.log?.({ body: { service: PROVIDER, level, message } })
    } catch {}
  }

  const loginFailure = (e) => ({ type: "failed", error: e?.message ?? String(e) })

  const validateAccount = (v) => {
    const u = normalizeUsername(v)
    if (!u) return "请填写灵基账号（手机号或邮箱）"
    if (isEmail(u) || /^\d{1,4}-\d{3,15}$/.test(u)) return undefined
    return "账号格式：邮箱，或 86-13800138000"
  }

  const validatePhone = (v) => {
    const u = normalizeUsername(v)
    if (u && !isEmail(u) && /^\d{1,4}-\d{3,15}$/.test(u)) return undefined
    return "请输入手机号，如 86-13800138000"
  }

  const mfaCodeFlow = (login, { jar, username, tenant }) => {
    if (!login.mfaToken) {
      return {
        type: "failed",
        error: "灵基要求二次验证，但没有返回验证令牌。请稍后重试，或改用手机验证码方式。",
      }
    }
    const target = login.maskedTarget ? `（${login.maskedTarget}）` : ""
    return {
      url: "",
      instructions: `灵基要求二次验证${target}，请输入收到的验证码。`,
      method: "code",
      callback: async (code) => {
        const c = String(code ?? "").trim()
        if (!/^\d{4,8}$/.test(c)) return { type: "failed", error: "请输入收到的验证码" }
        try {
          const r = await verifyMfa(login.mfaToken, c, jar)
          if (r.needMfa) return { type: "failed", error: "二次验证未通过，请重新登录" }
          const account = await finishLogin(r, { username, tenant, jar })
          return account.needMfa ? { type: "failed", error: "仍需要二次验证，请重新登录" } : account
        } catch (e) {
          return loginFailure(e)
        }
      },
    }
  }

  const cloudSuccess = (login, { jar, username, tenant }) => ({
    url: "",
    instructions: "正在用灵基账号换取租户令牌…",
    method: "auto",
    callback: async () => {
      try {
        const account = await finishLogin(login, { username, tenant, jar })
        if (account.needMfa) return { type: "failed", error: "登录后仍需要二次验证，请改用“灵基手机验证码”方式" }
        return account
      } catch (e) {
        return loginFailure(e)
      }
    },
  })

  // The login window's "金蝶云授权登录", without the desktop client: the browser
  // signs in at passport.kingdee.com and the callback page sends it back to a
  // port of this machine (src/loopback.mjs), where the code is traded for the
  // tokens. magpie opens the page and waits for the callback; when the browser
  // is on another computer the page it ends on won't load, and its address
  // pasted into magpie's Callback URL field is opened here instead.
  //
  // One sign-in at a time: a new one closes the listener of the last.
  let kdcloudListener = null

  const kdcloudMethod = {
    type: "oauth",
    label: "金蝶云授权登录",
    authorize: async () => {
      kdcloudListener?.close()
      kdcloudListener = null
      let cfg
      let listener
      try {
        cfg = await oauth2Config()
        listener = await startCallbackServer({ state: cfg.state })
      } catch (e) {
        return loginFailure(e)
      }
      kdcloudListener = listener
      return {
        url: authorizeUrl(cfg, listener.clientType),
        instructions:
          "在浏览器里登录金蝶云账号并授权，完成后会自动回到这里。" +
          "浏览器在另一台电脑上时，把最后停住的那条 http://127.0.0.1:… 地址整条粘进 magpie 的「回调 URL」（Callback URL）输入框。",
        method: "auto",
        callback: async (_code, ctx = {}) => {
          const jar = newJar()
          try {
            const hit = await listener.wait(ctx.signal)
            const picked = pickOAuthTenant(await oauthTenants(hit, jar))
            if (picked.error) return { type: "failed", error: picked.error }
            const login = await oauthLogin({ code: hit.code, state: hit.state, tenantId: picked.tenant?.tenantId }, jar)
            return await finishOAuthLogin(login, { tenant: picked.tenant, jar })
          } catch (e) {
            return loginFailure(e)
          } finally {
            listener.close()
            if (kdcloudListener === listener) kdcloudListener = null
          }
        },
      }
    },
  }

  const passwordMethod = {
    type: "oauth",
    label: "灵基账号密码",
    prompts: [
      {
        type: "text",
        key: "username",
        message: "灵基账号（手机号或邮箱）",
        placeholder: "86-13800138000 / you@company.com",
        validate: validateAccount,
      },
      {
        type: "password",
        key: "password",
        message: "密码",
        validate: (v) => (String(v ?? "") ? undefined : "请填写密码"),
      },
      {
        type: "text",
        key: "tenant",
        message: "租户代码（可选；多租户时填写）",
        placeholder: "留空使用默认租户",
      },
    ],
    authorize: async (inputs) => {
      const username = normalizeUsername(inputs?.username)
      let password = String(inputs?.password ?? "")
      if (!username) return { type: "failed", error: "请填写灵基账号" }
      if (!isEmail(username) && !/^\d{1,4}-\d{3,15}$/.test(username)) {
        return { type: "failed", error: "账号格式：邮箱，或 86-13800138000" }
      }
      if (!password) return { type: "failed", error: "请填写密码" }
      const jar = newJar()
      let login
      try {
        login = await loginPassword(username, password, jar)
      } catch (e) {
        return loginFailure(e)
      }
      password = ""
      if (login.needMfa) return mfaCodeFlow(login, { jar, username, tenant: inputs?.tenant })
      return cloudSuccess(login, { jar, username, tenant: inputs?.tenant })
    },
  }

  const smsMethod = {
    type: "oauth",
    label: "灵基手机验证码",
    prompts: [
      {
        type: "text",
        key: "username",
        message: "手机号",
        placeholder: "86-13800138000",
        validate: validatePhone,
      },
      {
        type: "text",
        key: "tenant",
        message: "租户代码（可选；多租户时填写）",
        placeholder: "留空使用默认租户",
      },
    ],
    authorize: async (inputs) => {
      const username = normalizeUsername(inputs?.username)
      if (!username || isEmail(username) || !/^\d{1,4}-\d{3,15}$/.test(username)) {
        return { type: "failed", error: "请输入手机号，如 86-13800138000" }
      }
      const jar = newJar()
      let sent
      try {
        sent = await sendLoginCode(username, jar)
      } catch (e) {
        return loginFailure(e)
      }
      const extra = typeof sent?.message === "string" && sent.message ? ` ${sent.message}` : ""
      return {
        url: "",
        instructions: `验证码已发送到 ${username}。${extra}请在下面输入收到的验证码。`,
        method: "code",
        callback: async (code) => {
          const c = String(code ?? "").trim()
          if (!/^\d{4,8}$/.test(c)) return { type: "failed", error: "请输入收到的验证码" }
          try {
            const r = await loginByCode(username, c, jar)
            if (r.needMfa) return { type: "failed", error: "这个账号还需要二次验证，请改用“灵基账号密码”方式" }
            const account = await finishLogin(r, { username, tenant: inputs?.tenant, jar })
            return account.needMfa
              ? { type: "failed", error: "这个账号还需要二次验证，请改用“灵基账号密码”方式" }
              : account
          } catch (e) {
            return loginFailure(e)
          }
        },
      }
    },
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: maasBase(),
        models: fallbackModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      methods: [kdcloudMethod, passwordMethod, smsMethod],

      // The tenant token is short-lived; the kwork token from the password
      // login is what trades for a new one. A lapsed kwork token means a new
      // sign-in, which magpie surfaces on the account.
      async refresh(auth) {
        if (!auth?.token) return {}
        try {
          const t = await tenantToken(auth.token)
          return {
            access: typeof t.tenantUserToken === "string" ? t.tenantUserToken : auth.access,
            refresh: typeof t.tenantRefreshToken === "string" ? t.tenantRefreshToken : auth.refresh,
            expires: msOf(t.expiresAt),
          }
        } catch (e) {
          if (e?.status === 401 || e?.status === 403) {
            throw Object.assign(new Error("灵基登录已过期，请重新登录 lingee"), { signIn: "expired" })
          }
          throw e
        }
      },

      // magpie's own quota hook.
      async usage(getAuth) {
        const auth = await getAuth().catch(() => null)
        if (!auth?.token) {
          return { windows: [], error: "灵基登录已失效，请重新登录 lingee。" }
        }
        try {
          return pointsUsage(await fetchPoints(auth), auth)
        } catch (e) {
          if (e?.status === 401 || e?.status === 403) {
            throw Object.assign(new Error("灵基登录已过期，请重新登录 lingee"), { signIn: "expired" })
          }
          return { windows: [], error: `读取积分失败：${e?.message ?? e}` }
        }
      },

      // 灵基成长计划（Growth Program）的每日签到。magpie 的 auth.checkin 钩子
      // 让它在账号的签到开关打开时每天跑一次；手动可以用 magpie accounts checkin。
      // 这里先读 overview 判断今天是否已签，避免重复领取。
      async checkin(getAuth) {
        const auth = await getAuth().catch(() => null)
        if (auth?.source !== "cloud" || !auth?.token) {
          return { outcome: "ineligible", message: "灵基未登录，或这个账号不是账号登录" }
        }
        const expired = (e) =>
          e?.status === 401 || e?.status === 403
            ? Object.assign(new Error("灵基登录已过期，请重新登录 lingee"), { signIn: "expired" })
            : e
        let overview
        try {
          overview = await fetchGrowthOverview(auth)
        } catch (e) {
          const x = expired(e)
          if (x !== e) throw x
          // no answer from the service: let magpie retry sooner
          if (!e?.status) throw e
          return { outcome: "failed", message: `读取签到状态失败：${e.message}` }
        }
        const signIn = overview?.signIn ?? {}
        if (signIn.enabled !== true) {
          return { outcome: "inactive", message: "灵基成长计划的每日签到没有开启" }
        }
        const today = Number(signIn.todayRewardPoints) || 0
        if (signIn.signedInToday === true) {
          return { outcome: "done", ...(today > 0 ? { credit: today } : {}) }
        }
        try {
          const granted = await claimDailySignIn(auth)
          const credit = Number(granted?.grantedPoints) || 0
          const streak = Number(granted?.streakDays ?? granted?.streak) || 0
          return {
            outcome: "claimed",
            ...(credit > 0 ? { credit } : {}),
            ...(streak > 0 ? { streak } : {}),
          }
        } catch (e) {
          const x = expired(e)
          if (x !== e) throw x
          if (!e?.status) throw e
          // another client may have checked in between the two calls
          try {
            const again = await fetchGrowthOverview(auth)
            if (again?.signIn?.signedInToday === true) {
              const credit = Number(again.signIn.todayRewardPoints) || 0
              return { outcome: "done", ...(credit > 0 ? { credit } : {}) }
            }
          } catch {}
          return { outcome: "failed", message: e.message }
        }
      },

      async loader(getAuth) {
        const auth = await getAuth().catch(() => null)
        return {
          baseURL: maasBase(),
          apiKey: auth?.access || "lingee-cloud",
          async fetch(input, init = {}) {
            const current = await getAuth().catch(() => auth)
            if (current?.source !== "cloud" || !current?.access || !current?.token) {
              return errorResponse(
                401,
                "灵基登录已失效，请重新登录 lingee。 " +
                  "The Lingee sign-in expired; sign in again.",
                "lingee_signin_expired",
              )
            }
            let body = init.body
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            let stream = false
            try {
              if (typeof body === "string" && /\/chat\/completions$/.test(new URL(url).pathname)) {
                body = tuneChatBody(body, "application/json")
                try {
                  stream = JSON.parse(body)?.stream === true
                } catch {}
              }
            } catch {}
            const headers = lingeeHeaders(stream)
            for (const [k, v] of Object.entries(maasHeaders(current))) headers.set(k, v)
            if (current.token) headers.set("Cookie", `kwork_token=${current.token}`)
            return fetch(input, { ...init, headers, body })
          },
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (auth?.source !== "cloud" || !auth?.token) return provider?.models ?? {}
        try {
          const live = catalogFromCloud(await fetchTenantCatalog(auth))
          if (Object.keys(live).length > 0) return live
        } catch (e) {
          if (e?.status === 401 || e?.status === 403) {
            throw Object.assign(new Error("灵基登录已过期，请重新登录 lingee"), { signIn: "expired" })
          }
          log("warn", `cloud model list failed: ${e?.message ?? e}`)
        }
        return provider?.models ?? {}
      },
    },
  }
}

// Tests use these; magpie only calls exported functions, so an object export
// is safe.
export const _internal = {
  PROVIDER,
  FALLBACK,
  fallbackModels,
  catalogFromCloud,
  keyOf,
  prettyName,
}
