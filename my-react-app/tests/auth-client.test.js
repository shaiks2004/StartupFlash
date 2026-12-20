import assert from "node:assert/strict"
import test from "node:test"
import { refreshAuthSession } from "../src/services/auth-api.js"

test("refreshAuthSession retries once after 503 Retry-After and uses credentials: include + CSRF header", async () => {
  const calls = []
  const sleepWaits = []
  let attempt = 0

  const result = await refreshAuthSession("csrf-token-value-1234", {
    jitterMs: () => 150,
    sleep: async (ms) => {
      sleepWaits.push(ms)
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      attempt += 1
      if (attempt === 1) {
        return new Response(JSON.stringify({
          error: { code: "refresh_in_progress", message: "Refresh in progress" }
        }), {
          status: 503,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "2"
          }
        })
      }
      return new Response(JSON.stringify({
        data: {
          user: { id: "u1", roles: ["author"], permissions: ["articles.read.own"] },
          csrfToken: "csrf-token-value-1234",
          expiresAt: "2026-12-18T00:00:00.000Z"
        }
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    }
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.credentials, "include")
  assert.equal(calls[0].init.headers["X-CSRF-Token"], "csrf-token-value-1234")
  assert.deepEqual(sleepWaits, [2150])
  assert.equal(result.user.id, "u1")
})

test("refreshAuthSession stops after 1 bounded retry on persistent 503 and returns null on 401 without retrying", async () => {
  let calls503 = 0
  await assert.rejects(
    () => refreshAuthSession("csrf-token-value-1234", {
      jitterMs: () => 100,
      sleep: async () => {},
      fetchImpl: async () => {
        calls503 += 1
        return new Response(JSON.stringify({
          error: { code: "refresh_in_progress", message: "Busy" }
        }), {
          status: 503,
          headers: { "Retry-After": "2" }
        })
      }
    }),
    (err) => err.status === 503 && err.code === "refresh_in_progress"
  )
  assert.equal(calls503, 2)

  let calls401 = 0
  const expiredResult = await refreshAuthSession("csrf-token-value-1234", {
    sleep: async () => {},
    fetchImpl: async () => {
      calls401 += 1
      return new Response(JSON.stringify({
        error: { code: "session_expired", message: "Expired" }
      }), {
        status: 401
      })
    }
  })
  assert.equal(expiredResult, null)
  assert.equal(calls401, 1)
})
