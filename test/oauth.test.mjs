// The Kingdee Cloud (passport) web sign-in without a real account: a local
// mock of app.lingee.com answers the requests the login window's
// "金蝶云授权登录" makes, and the browser's callback is a request to the
// plugin's own listener.

import { test, expect, afterAll } from "bun:test"
import { LingeeAuthPlugin } from "../index.mjs"
import { authorizeUrl, pickOAuthTenant } from "../src/cloud.mjs"
import { parseCallback, startCallbackServer } from "../src/loopback.mjs"

const seen = []
const now = Date.now()

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const body = await req.text()
    seen.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      headers: Object.fromEntries(req.headers.entries()),
      body,
    })
    if (url.pathname === "/auth/api/public/oauth2/config") {
      return Response.json({
        clientId: "19e0cb2861301bf51a01",
        authorizationUri: "https://passport.kingdee.com/portal/login",
        redirectUri: "https://app.lingee.com/auth/oauth2/callback",
        state: "state-1",
      })
    }
    if (url.pathname === "/work/auth/user-tenants") {
      const b = JSON.parse(body)
      if (b.code !== "the-code" || b.state !== "state-1") {
        return Response.json({ code: "5001013005", message: "认证失败" }, { status: 401 })
      }
      return Response.json({
        error_code: "0",
        items: [{ tenantId: "kwork", tenantCode: "kwork", tenantName: "金蝶软件（中国）有限公司", edition: "ENTERPRISE" }],
        defaultTenantCode: "",
      })
    }
    if (url.pathname === "/work/auth/oauth2/login") {
      const b = JSON.parse(body)
      if (b.code !== "the-code" || b.state !== "state-1") {
        return Response.json({ code: "5001013020", message: "登录已超时，请重新登录。" }, { status: 401 })
      }
      return Response.json({
        ok: true,
        error_code: "0",
        token: "kwork-token",
        tenantId: b.tenantId,
        tenantAccountId: "0",
        userId: "user-1",
        role: "member",
        displayName: "Ada",
        expiresAt: String(now + 3600_000),
        tenantUserToken: "tua1_…",
        needSelectTenant: false,
        defaultTenantCode: "",
      })
    }
    if (url.pathname === "/work/auth/tenant-token") {
      return Response.json({
        error_code: "0",
        tenantUserToken: "fresh-tenant",
        tenantRefreshToken: "fresh-refresh",
        expiresAt: now + 3600_000,
      })
    }
    return Response.json({ message: "not found" }, { status: 404 })
  },
})

process.env.LINGEE_CLOUD_BASE = `http://127.0.0.1:${server.port}`

afterAll(() => {
  server.stop()
  delete process.env.LINGEE_CLOUD_BASE
})

const cfg = {
  clientId: "19e0cb2861301bf51a01",
  authorizationUri: "https://passport.kingdee.com/portal/login",
  redirectUri: "https://app.lingee.com/auth/oauth2/callback",
  state: "st4te",
}

test("authorizeUrl opens passport with the callback's client_type, as the desktop client does", () => {
  const url = new URL(authorizeUrl(cfg, "http://127.0.0.1:54988/cb?x"))
  expect(url.origin + url.pathname).toBe("https://passport.kingdee.com/portal/login")
  expect(url.searchParams.get("client_id")).toBe(cfg.clientId)
  expect(url.searchParams.get("response_type")).toBe("code")
  expect(url.searchParams.get("state")).toBe("st4te")
  // the callback address the browser ends on, client_type and all
  expect(url.searchParams.get("redirect_uri")).toBe(
    "https://app.lingee.com/auth/oauth2/callback?client_type=http://127.0.0.1:54988/cb?x",
  )
  // the desktop client's own address, with its protocol
  expect(authorizeUrl(cfg, "kingdee-lingee")).toContain(
    "redirect_uri=" + encodeURIComponent("https://app.lingee.com/auth/oauth2/callback?client_type=kingdee-lingee"),
  )
})

test("parseCallback reads the code and state the callback page sends", () => {
  expect(parseCallback("/cb?x://oauth2/callback?code=3769283000846721024rblhlxzif0p1i&state=d392d944162f42828da7f62cf7736699")).toEqual({
    code: "3769283000846721024rblhlxzif0p1i",
    state: "d392d944162f42828da7f62cf7736699",
  })
  expect(parseCallback("/cb?code=a%20b&state=c")).toEqual({ code: "a b", state: "c" })
  expect(parseCallback("/favicon.ico")).toBeNull()
  expect(parseCallback("/cb?code=only")).toBeNull()
  expect(parseCallback("/cb?xcode=1&state=2")).toBeNull()
})

test("pickOAuthTenant follows the login window's choice", () => {
  const items = [
    { tenantId: "1", tenantCode: "a", tenantName: "A" },
    { tenantId: "2", tenantCode: "b", tenantName: "B" },
  ]
  expect(pickOAuthTenant({ items: [] }).error).toContain("没有返回可用租户")
  expect(pickOAuthTenant({ items: [items[1]] }).tenant.tenantId).toBe("2")
  expect(pickOAuthTenant({ items, defaultTenantCode: "b" }).tenant.tenantId).toBe("2")
  expect(pickOAuthTenant({ items, defaultTenantCode: "2" }).tenant.tenantId).toBe("2")
  // a picker needs an answer mid-sign-in, which magpie's "auto" method has no place for
  expect(pickOAuthTenant({ items }).error).toContain("多个租户")
  expect(pickOAuthTenant({ items }).error).toContain("A/a/1、B/b/2")
})

test("the listener takes this sign-in's callback and nothing else", async () => {
  const state = "d392d944162f42828da7f62cf7736699"
  const listener = await startCallbackServer({ state, host: "127.0.0.1" })
  try {
    expect(listener.clientType).toBe(`http://127.0.0.1:${listener.port}/cb?x`)
    const base = `http://127.0.0.1:${listener.port}`
    expect((await fetch(`${base}/favicon.ico`)).status).toBe(404)
    // another sign-in's address: magpie says at once that a paste is the wrong one
    expect((await fetch(`${base}/cb?x://oauth2/callback?code=c&state=someone-elses`)).status).toBe(404)

    const res = await fetch(`${base}/cb?x://oauth2/callback?code=the-code&state=${state}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("已收到金蝶云授权")
    expect(await listener.wait()).toEqual({ code: "the-code", state })
    // the same address again (a tab reloaded, an address pasted twice)
    expect((await fetch(`${base}/cb?x://oauth2/callback?code=the-code&state=${state}`)).status).toBe(200)
  } finally {
    listener.close()
  }
})

test("a cancelled or forgotten sign-in ends the wait", async () => {
  const listener = await startCallbackServer({ state: "s", host: "127.0.0.1" })
  const ctl = new AbortController()
  const waiting = listener.wait(ctl.signal)
  ctl.abort()
  await expect(waiting).rejects.toThrow("登录已取消")
  listener.close()

  const other = await startCallbackServer({ state: "s", host: "127.0.0.1" })
  const left = other.wait()
  other.close()
  await expect(left).rejects.toThrow("登录已取消")

  const late = await startCallbackServer({ state: "s", host: "127.0.0.1", timeoutMs: 50 })
  await expect(late.wait()).rejects.toThrow("超时")
})

test("金蝶云授权登录: the callback the browser is sent to is traded for the account", async () => {
  const hooks = await LingeeAuthPlugin({ client: {} })
  const method = hooks.auth.methods[0]
  expect(method.label).toBe("金蝶云授权登录")
  expect(hooks.auth.methods.map((m) => m.label)).toEqual(["金蝶云授权登录", "灵基账号密码", "灵基手机验证码"])

  seen.length = 0
  const a = await method.authorize()
  expect(a.method).toBe("auto")
  expect(a.instructions).toContain("Callback URL")
  // the page the browser is sent to, and where the callback page sends it back
  const url = new URL(a.url)
  expect(url.origin + url.pathname).toBe("https://passport.kingdee.com/portal/login")
  expect(url.searchParams.get("state")).toBe("state-1")
  const clientType = url.searchParams.get("redirect_uri").split("client_type=")[1]
  expect(clientType).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cb\?x$/)

  const account = a.callback()
  // the callback page opens "<client_type>://oauth2/callback?code=…&state=…"
  const res = await fetch(`${clientType}://oauth2/callback?code=the-code&state=state-1`)
  expect(res.status).toBe(200)
  expect(await account).toMatchObject({
    type: "success",
    source: "cloud",
    access: "fresh-tenant",
    refresh: "fresh-refresh",
    token: "kwork-token",
    tenantId: "kwork",
    tenantCode: "kwork",
    tenantName: "金蝶软件（中国）有限公司",
    userId: "user-1",
    displayName: "Ada",
    accountId: "Ada",
    uid: "user-1",
  })

  const tenants = seen.find((r) => r.path === "/work/auth/user-tenants")
  expect(JSON.parse(tenants.body)).toEqual({ code: "the-code", state: "state-1" })
  expect(tenants.headers["x-lingee-client-type"]).toBe("desktop")
  const login = seen.find((r) => r.path === "/work/auth/oauth2/login")
  expect(JSON.parse(login.body)).toEqual({ code: "the-code", state: "state-1", tenantId: "kwork" })
  const token = seen.find((r) => r.path === "/work/auth/tenant-token")
  expect(token.headers.authorization).toBe("Bearer kwork-token")
  // the public config is asked first, and nothing is sent to the MaaS side
  expect(seen[0].path).toBe("/auth/api/public/oauth2/config")
  expect(seen.every((r) => !r.path.startsWith("/maas/"))).toBe(true)
})

test("金蝶云授权登录: a code passport refuses is reported, not signed in", async () => {
  const hooks = await LingeeAuthPlugin({ client: {} })
  const a = await hooks.auth.methods[0].authorize()
  const clientType = new URL(a.url).searchParams.get("redirect_uri").split("client_type=")[1]
  const account = a.callback()
  await fetch(`${clientType}://oauth2/callback?code=stale&state=state-1`)
  expect(await account).toEqual({ type: "failed", error: "认证失败" })
})

test("金蝶云授权登录: another sign-in's callback is left alone", async () => {
  const hooks = await LingeeAuthPlugin({ client: {} })
  const a = await hooks.auth.methods[0].authorize()
  const clientType = new URL(a.url).searchParams.get("redirect_uri").split("client_type=")[1]
  const account = a.callback()
  const wrong = await fetch(`${clientType}://oauth2/callback?code=the-code&state=another-sign-in`)
  expect(wrong.status).toBe(404)
  await fetch(`${clientType}://oauth2/callback?code=the-code&state=state-1`)
  expect((await account).type).toBe("success")
})
