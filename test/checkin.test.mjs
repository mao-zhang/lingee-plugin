// Daily check-in (Growth Program) without a real account: a local mock of
// app.lingee.com answers the two endpoints the Lingee dashboard itself calls.

import { test, expect, afterAll, beforeEach } from "bun:test"
import { LingeeAuthPlugin } from "../index.mjs"

const state = {
  signedIn: false,
  enabled: true,
  signInCode: 0,
  signInStatus: 200,
  overviewStatus: 200,
}
const seen = []

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const body = await req.text()
    seen.push({
      method: req.method,
      path: url.pathname,
      headers: Object.fromEntries(req.headers.entries()),
      body,
    })
    if (url.pathname.endsWith("/api/discovery/growth/user/overview")) {
      return Response.json(
        {
          code: state.overviewStatus === 200 ? 0 : state.overviewStatus,
          data: {
            signIn: {
              enabled: state.enabled,
              signedInToday: state.signedIn,
              todayRewardPoints: 5,
            },
          },
        },
        { status: state.overviewStatus },
      )
    }
    if (url.pathname.endsWith("/api/discovery/growth/user/sign-in")) {
      if (state.signInStatus !== 200) {
        return Response.json({ code: state.signInStatus, message: "登录已过期" }, { status: state.signInStatus })
      }
      if (state.signInCode !== 0) {
        return Response.json({ code: state.signInCode, message: "签到失败，请稍后重试" })
      }
      state.signedIn = true
      return Response.json({ code: 0, data: { grantedPoints: 5 } })
    }
    return Response.json({ message: "not found" }, { status: 404 })
  },
})

process.env.LINGEE_CLOUD_BASE = `http://127.0.0.1:${server.port}`

afterAll(() => {
  server.stop()
  delete process.env.LINGEE_CLOUD_BASE
})

beforeEach(() => {
  state.signedIn = false
  state.enabled = true
  state.signInCode = 0
  state.signInStatus = 200
  state.overviewStatus = 200
  seen.length = 0
})

const auth = {
  source: "cloud",
  access: "tenant-token",
  token: "kwork-token",
  tenantId: "ten-1",
  tenantName: "Acme",
}

const getAuth = async () => auth
const checkin = async () => {
  const hooks = await LingeeAuthPlugin({ client: {} })
  return hooks.auth.checkin(getAuth)
}

test("claims today's check-in when it is still open", async () => {
  const out = await checkin()
  expect(out).toEqual({ outcome: "claimed", credit: 5 })
  expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
    "GET /api/discovery/growth/user/overview",
    "POST /api/discovery/growth/user/sign-in",
  ])
  const post = seen[1]
  expect(post.headers.authorization).toBe("Bearer kwork-token")
  expect(post.headers.cookie).toBe("kwork_token=kwork-token")
  expect(post.headers["user-agent"]).toContain("app/lingee/")
  // nothing from the agent or magpie is forwarded
  expect(post.headers["x-api-key"]).toBeUndefined()
})

test("reports done without claiming when today is already signed in", async () => {
  state.signedIn = true
  const out = await checkin()
  expect(out).toEqual({ outcome: "done", credit: 5 })
  expect(seen.some((r) => r.method === "POST")).toBe(false)
})

test("reports inactive when the program's check-in is off", async () => {
  state.enabled = false
  const out = await checkin()
  expect(out).toEqual({ outcome: "inactive", message: "灵基成长计划的每日签到没有开启" })
})

test("a failed claim is a failed outcome, not a throw", async () => {
  state.signInCode = 500
  const out = await checkin()
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("签到失败")
})

test("a lapsed sign-in throws so magpie marks the account", async () => {
  state.signInStatus = 401
  await expect(checkin()).rejects.toMatchObject({ signIn: "expired" })
})