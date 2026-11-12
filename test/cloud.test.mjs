import { test, expect } from "bun:test"
import crypto from "node:crypto"
import {
  normalizeUsername,
  encryptPassword,
  pickTenant,
  msOf,
  pointsUsage,
  parseTenantCatalog,
  tuneChatBody,
  maasHeaders,
  kworkHeaders,
} from "../src/cloud.mjs"
import { _internal } from "../index.mjs"

const { catalogFromCloud } = _internal

test("normalizeUsername turns phone numbers into Lingee's <cc>-<number> form", () => {
  expect(normalizeUsername("13800138000")).toBe("86-13800138000")
  expect(normalizeUsername("+86 13800138000")).toBe("86-13800138000")
  expect(normalizeUsername("86-13800138000")).toBe("86-13800138000")
  expect(normalizeUsername("+1-4155551234")).toBe("1-4155551234")
  expect(normalizeUsername(" user@example.com ")).toBe("user@example.com")
  expect(normalizeUsername("")).toBe("")
})

test("encryptPassword uses PKCS#1 v1.5 on the server's raw SPKI key", () => {
  const { publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
  })
  const raw = publicKey.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")
  const first = encryptPassword("correct horse battery staple", raw)
  const second = encryptPassword("correct horse battery staple", raw)
  // a 2048-bit RSA block is 256 bytes; PKCS#1 v1.5 also randomizes padding
  expect(Buffer.from(first, "base64").length).toBe(256)
  expect(first).not.toBe(second)
})

test("pickTenant follows the login window's choice", () => {
  const one = { tenants: [{ tenantId: "10", tenantCode: "acme", tenantName: "Acme" }], tenantId: "10" }
  expect(pickTenant(one).tenant.tenantId).toBe("10")

  const defaultValue = {
    tenants: [
      { tenantId: "1", tenantCode: "a", tenantName: "A" },
      { tenantId: "2", tenantCode: "b", tenantName: "B" },
    ],
    defaultTenantCode: "b",
  }
  expect(pickTenant(defaultValue).tenant.tenantId).toBe("2")
  expect(pickTenant(defaultValue, "A").tenant.tenantId).toBe("1")
  expect(pickTenant(defaultValue, "nope").error).toContain("未找到")
  expect(pickTenant({ tenants: defaultValue.tenants }).error).toContain("多个租户")
})

test("msOf accepts seconds, milliseconds, numeric strings and dates", () => {
  expect(msOf(1790000000)).toBe(1790000000000)
  expect(msOf(1790000000000)).toBe(1790000000000)
  expect(msOf("1790000000")).toBe(1790000000000)
  expect(msOf("2026-11-12T00:00:00Z")).toBe(Date.parse("2026-11-12T00:00:00Z"))
  expect(msOf("not a date")).toBe(0)
  expect(msOf(null)).toBe(0)
})

test("pointsUsage turns the points endpoint into magpie windows", () => {
  const usage = pointsUsage(
    { totalPoints: 1000, usedPoints: 370, sharedQuota: 200, sharedUsed: 20, expireDate: 1790000000000 },
    { tenantName: "Acme", displayName: "Ada" },
  )
  expect(usage.plan).toBe("Acme")
  expect(usage.user).toBe("Ada")
  expect(usage.windows.length).toBe(2)
  expect(usage.windows[0]).toMatchObject({ name: "订阅积分", amount: 370, limit: 1000, unit: "积分" })
  expect(usage.windows[0].resetsAt).toBe(new Date(1790000000000).toISOString())
  expect(usage.windows[1]).toMatchObject({ name: "共享积分", amount: 20, limit: 200, aside: true })
})

test("pointsUsage reports a shape it cannot show instead of a zero window", () => {
  const usage = pointsUsage({ totalPoints: 0, usedPoints: 0, sharedQuota: 0, sharedUsed: 0 })
  expect(usage.windows).toEqual([])
  expect(typeof usage.error).toBe("string")
})

const catalogRow = (modelId, lingeeModelId, extra = {}) => ({
  modelId,
  lingeeModelId,
  domain: lingeeModelId.split("/")[1],
  subDomain: lingeeModelId.split("/")[3],
  modelLevel: lingeeModelId.split("/")[2],
  enabled: true,
  modelType: "LLM",
  consumptionCoefficient: 0.3,
  ...extra,
})

test("parseTenantCatalog keeps enabled chat models once and picks the work_manage turn key", () => {
  const json = {
    code: 200,
    data: [
      catalogRow("deepseek-v4.1-flash-prd", "lg:production/build/fast/default/default"),
      catalogRow("deepseek-v4.1-flash-prd", "lg:production/build/fast/default/lg_harness_prompt"),
      catalogRow("deepseek-v4.1-flash-prd", "lg:production/work_manage/fast/default/lg_harness_turn"),
      catalogRow("seedream-5.0-pro-prd", "lg:production/build/expert/default/lg_harness_text2image"),
      catalogRow("off-prd", "lg:production/build/fast/default/default", { enabled: false }),
      catalogRow("image-prd", "lg:production/build/fast/default/default", { modelType: "IMAGE" }),
      catalogRow("lg:production/build/fast/default/default", "lg:production/build/fast/default/default"),
    ],
  }
  const models = parseTenantCatalog(json)
  expect(Object.keys(models)).toEqual(["deepseek-v4.1-flash-prd"])
  expect(models["deepseek-v4.1-flash-prd"].rate).toBe(0.3)
  expect(models["deepseek-v4.1-flash-prd"].turnId).toBe(
    "lg:production/work_manage/fast/default/lg_harness_turn",
  )
})

test("catalogFromCloud builds runtime models with the turn key, rate and built-in limits", () => {
  const live = catalogFromCloud({
    data: [
      catalogRow("deepseek-v4.1-flash-prd", "lg:production/build/fast/default/default"),
      catalogRow("deepseek-v4.1-flash-prd", "lg:production/work_manage/fast/default/lg_harness_turn"),
      catalogRow("glm-5.3-high-prd", "lg:production/build/GLM-5.3/default/default", { consumptionCoefficient: 1.2 }),
      catalogRow("glm-5.3-high-prd", "lg:production/work_manage/GLM-5.3/default/lg_harness_turn", {
        consumptionCoefficient: 1.2,
      }),
    ],
  })
  expect(Object.keys(live)).toEqual(["deepseek-v4.1-flash", "glm-5.3-high"])
  const known = live["deepseek-v4.1-flash"]
  expect(known.api.id).toBe("lg:production/work_manage/fast/default/lg_harness_turn")
  expect(known.name).toBe("DeepSeek V4.1 Flash")
  expect(known.limit.context).toBe(1000000)
  expect(known.limit.output).toBe(384000)
  expect(known.rate).toBe(0.3)
  expect(known.variants.low).toEqual({ reasoningEffort: "low" })
  expect(live["glm-5.3-high"].api.id).toBe("lg:production/work_manage/GLM-5.3/default/lg_harness_turn")
  expect(live["glm-5.3-high"].rate).toBe(1.2)
})

test("catalogFromCloud falls back to other chat models when none of the known ones are enabled", () => {
  const live = catalogFromCloud({
    data: [
      catalogRow("future-model-prd", "lg:production/build/fast/default/default", { consumptionCoefficient: 2 }),
      catalogRow("future-model-prd", "lg:production/work_manage/fast/default/lg_harness_turn", {
        consumptionCoefficient: 2,
      }),
      catalogRow("future-model-pre", "lg:production/build/fast/default/default"),
      catalogRow("future-itwork-prd", "lg:production/build/fast/default/default"),
    ],
  })
  expect(Object.keys(live)).toEqual(["future-model"])
  expect(live["future-model"].api.id).toBe("lg:production/work_manage/fast/default/lg_harness_turn")
  expect(live["future-model"].limit.context).toBe(200000)
  expect(live["future-model"].limit.output).toBe(32768)
  expect(live["future-model"].rate).toBe(2)
})

test("tuneChatBody adds the parameters Lingee's client uses for a turn", () => {
  const deepseek = JSON.parse(
    tuneChatBody(
      JSON.stringify({
        model: "lg:production/work_manage/fast/default/lg_harness_turn",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    ),
  )
  expect(deepseek.enable_thinking).toBe(true)
  expect(deepseek.reasoning_effort).toBe("low")

  const glm = JSON.parse(
    tuneChatBody(
      JSON.stringify({
        model: "lg:production/work_manage/GLM-5.3/default/lg_harness_turn",
        tools: [{ type: "function", function: { name: "x" } }],
        messages: [],
      }),
    ),
  )
  expect(glm.enable_thinking).toBeUndefined()
  expect(glm.reasoning_effort).toBe("high")
  expect(glm.tool_stream).toBe(true)

  const chosen = JSON.parse(
    tuneChatBody(
      JSON.stringify({
        model: "lg:production/work_manage/GLM-5.3/default/lg_harness_turn",
        reasoning_effort: "max",
        messages: [],
      }),
    ),
  )
  expect(chosen.reasoning_effort).toBe("max")

  const qwen = JSON.parse(
    tuneChatBody(
      JSON.stringify({
        model: "lg:production/work_manage/Qwen3.8-Flash/default/lg_harness_turn",
        messages: [],
      }),
    ),
  )
  expect(qwen.enable_thinking).toBe(false)

  const plain = JSON.stringify({ model: "deepseek-v4.1-flash-prd", messages: [] })
  expect(tuneChatBody(plain)).toBe(plain)
})

test("the cloud headers carry both tokens and the tenant identity", () => {
  const auth = {
    source: "cloud",
    access: "tenant-token",
    token: "kwork-token",
    tenantId: "123",
    tenantAccountId: "456",
    userId: "789",
  }
  expect(maasHeaders(auth)).toMatchObject({
    Authorization: "Bearer tenant-token",
    "X-Lingee-Tenant-User-Token": "tenant-token",
    "X-Lingee-Token": "kwork-token",
    "X-Lingee-Tenant-Id": "123",
    "X-Lingee-Account-Id": "456",
    "X-Lingee-User-Id": "789",
  })
  expect(kworkHeaders(auth)).toMatchObject({
    Authorization: "Bearer kwork-token",
    Cookie: "kwork_token=kwork-token",
  })
})
