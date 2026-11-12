import { test, expect } from "bun:test"
import { _internal } from "../index.mjs"

const { fallbackModels, keyOf, prettyName } = _internal

test("keyOf drops the -prd suffix Lingee adds to its model ids", () => {
  expect(keyOf("deepseek-v4.1-flash-prd")).toBe("deepseek-v4.1-flash")
  expect(keyOf("glm-5.3-high-prd")).toBe("glm-5.3-high")
  expect(keyOf("already-clean")).toBe("already-clean")
})

test("prettyName uses the built-in table and falls back to a readable slug", () => {
  expect(prettyName("glm-5.3-high-prd")).toBe("GLM-5.3 High")
  expect(prettyName("kimi-k3-prd")).toBe("Kimi K3")
  expect(prettyName("brand-new-model-prd")).toBe("Brand New Model")
})

test("fallbackModels matches the config-hook shape and covers every built-in model", () => {
  const list = fallbackModels()
  expect(Object.keys(list).length).toBe(_internal.FALLBACK.length)
  for (const [key, m] of Object.entries(list)) {
    expect(key.endsWith("-prd")).toBe(false)
    expect(m.id.endsWith("-prd")).toBe(true)
    expect(m.tool_call).toBe(true)
    expect(m.modalities.input[0]).toBe("text")
    expect(m.limit.context).toBe(1000000)
  }
})
