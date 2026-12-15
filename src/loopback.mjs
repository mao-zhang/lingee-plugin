// The local listener a Kingdee Cloud (passport) sign-in comes back to.
//
// The Lingee desktop client hands the authorization code to the app through
// its kingdee-lingee:// protocol. A plugin has no protocol handler, so the
// callback page's client_type carries a loopback address instead: the page
// sends the browser to "<client_type>://oauth2/callback?code=…&state=…",
// which is this listener's /cb with the code and state in its query.
//
// The browser may be on another computer (magpie on a server, in Docker or
// in WSL): the page it ends on doesn't load there, and its address is pasted
// into magpie, which opens it on this machine (magpie's
// internal/provider/pluginsignin_paste.go). So the one address that is this
// sign-in's callback answers 200 whether a browser or magpie asked, and
// anything else answers 404, which lets magpie say at once that a pasted
// address is the wrong one instead of waiting for a sign-in that never ends.

import http from "node:http"
import { readFileSync } from "node:fs"

// magpie gives an "auto" sign-in ten minutes (its signInTimeout); the
// listener ends itself a little before, so a sign-in nobody finishes says
// why instead of being cut off.
export const CALLBACK_WAIT = 9.5 * 60 * 1000

// A late repeat of the finished callback (a tab reloaded, an address pasted
// twice) is still answered for a while, then the port is freed.
const LINGER = 10 * 1000

// callbackHost is the address the listener binds. In WSL the browser runs on
// Windows, which reaches a WSL service bound to every address through
// 127.0.0.1 (localhost forwarding); one bound to WSL's own 127.0.0.1 is not
// reachable from there. Everywhere else only this machine may reach it.
export function callbackHost() {
  if (process.env.LINGEE_LOOPBACK_HOST) return process.env.LINGEE_LOOPBACK_HOST
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return "0.0.0.0"
  try {
    if (/microsoft/i.test(readFileSync("/proc/version", "utf8"))) return "0.0.0.0"
  } catch {}
  return "127.0.0.1"
}

function decode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// parseCallback reads the code and state out of a request line. The callback
// page's address is /cb?x://oauth2/callback?code=…&state=…, whose first
// query parameter is "x://oauth2/callback?code"; a plain
// /cb?code=…&state=… is read the same way.
export function parseCallback(raw) {
  const text = String(raw ?? "")
  const code = /[?&]code=([^&#\s]*)/.exec(text)?.[1]
  const state = /[?&]state=([^&#\s]*)/.exec(text)?.[1]
  if (!code || !state) return null
  return { code: decode(code), state: decode(state) }
}

const page = (title, body) =>
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${title}</title><body style="font:16px/1.7 system-ui,sans-serif;padding:48px;color:#1f2329">` +
  `<h2>${title}</h2><p>${body}</p></body></html>`

function abortError() {
  return Object.assign(new Error("登录已取消"), { name: "AbortError" })
}

// startCallbackServer listens on a free port for the one callback of a
// sign-in whose state is `state`, and hands its code over through wait().
// Nothing but the code and state of this sign-in is read from a request.
export async function startCallbackServer({ state, timeoutMs = CALLBACK_WAIT, host = callbackHost() } = {}) {
  const expected = String(state ?? "")
  if (!expected) throw new Error("金蝶云授权需要一个 state")

  let settle
  let fail
  const outcome = new Promise((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  // nobody may be left with an unhandled rejection when no one waits
  outcome.catch(() => {})

  let got = null
  let closed = false
  let timer = null
  let lingerTimer = null

  const server = http.createServer((req, res) => {
    // each answer on its own connection, so none holds the port open
    res.setHeader("Connection", "close")
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET" }).end()
      return
    }
    const hit = parseCallback(req.url)
    if (!hit || hit.state !== expected) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      res.end("not this sign-in's callback")
      return
    }
    if (got) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      res.end(page("登录已完成", "这个授权已经处理过，可以关闭页面。"))
      return
    }
    got = hit
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(page("已收到金蝶云授权", "可以关闭这个页面，回到 magpie。"))
    settle(hit)
  })

  function end(error) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    clearTimeout(lingerTimer)
    server.close()
    server.closeAllConnections?.()
    if (error) fail(error)
  }

  timer = setTimeout(() => end(new Error("等待金蝶云授权超时，请重新登录")), timeoutMs)

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, host, () => {
      server.removeListener("error", reject)
      // a later error must not take the process down with the sign-in
      server.on("error", () => {})
      resolve()
    })
  })

  const { port } = server.address()

  return {
    port,
    // what the callback page is told to open: "<this>://oauth2/callback?…"
    // becomes http://127.0.0.1:<port>/cb?x://oauth2/callback?code=…&state=…
    clientType: `http://127.0.0.1:${port}/cb?x`,
    // wait resolves with { code, state } once the callback arrives, or
    // rejects when the sign-in is cancelled (signal), times out or is closed.
    wait(signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      if (!signal) return outcome
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError())
        signal.addEventListener("abort", onAbort, { once: true })
        outcome.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort))
      })
    },
    // close frees the port: at once while nothing came, a little after a
    // finished callback so a repeat of its address still gets an answer.
    close() {
      if (got) {
        if (!lingerTimer) lingerTimer = setTimeout(() => end(), LINGER)
        lingerTimer.unref?.()
      } else {
        end(new Error("登录已取消"))
      }
    },
  }
}
