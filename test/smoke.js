process.env.NODE_ENV = "test"
const assert = require("assert")
const mongoose = require("mongoose")
const { MongoMemoryServer } = require("mongodb-memory-server")

;(async () => {
  const mongod = await MongoMemoryServer.create()
  await mongoose.connect(mongod.getUri())
  const app = require("../src/app")
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  let token
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: await res.json() }
  }
  const D = "2026-11-27"

  let r = await call("POST", "/api/auth/signup", {
    name: "Asang", email: "A@x.com", password: "password123", character: "man",
    profile: { goal: "lose", weightKg: 80, sleepGoal: "7-8", activityTime: { gym: { perWeek: 3, minutes: 45 } } },
  })
  assert.equal(r.status, 201, JSON.stringify(r.body)); token = r.body.token
  assert.equal(r.body.user.email, "a@x.com")
  assert.equal((await call("POST", "/api/auth/signup", { name: "x", email: "a@x.com", password: "password123" })).status, 409)
  assert.equal((await call("POST", "/api/auth/login", { email: "a@x.com", password: "bad" })).status, 401)
  r = await call("POST", "/api/auth/login", { email: "a@x.com", password: "password123" }); assert.equal(r.status, 200)

  r = await call("PATCH", "/api/profile", { profile: { targetKg: 72 } })
  assert.equal(r.body.profile.goal, "lose"); assert.equal(r.body.profile.targetKg, 72)
  assert.equal((await call("PATCH", "/api/profile", { profile: { goal: "nope" } })).status, 400)

  await call("POST", "/api/days/water", { ml: 250, date: D })
  r = await call("POST", "/api/days/water", { ml: 2500, date: D }); assert.equal(r.body.waterMl, 2750)
  await call("POST", "/api/days/meals", { date: D })
  await call("PATCH", "/api/days/checkin", { date: D, answers: { focus: "cardio", mood: 3 } })
  await call("PATCH", "/api/days/checkin", { date: D, answers: { pain: { hasPain: true, location: "back", level: 4 } } })
  await call("POST", "/api/days/checkin/complete", { date: D })
  await call("PUT", "/api/days/health", { date: D, steps: 9000, sleepHours: 7.5 })
  r = await call("GET", `/api/days/today?date=${D}`)
  assert.equal(r.body.meals, 1); assert.equal(r.body.checkIn.answers.focus, "cardio")
  assert.equal(r.body.checkIn.answers.pain.level, 4); assert.equal(r.body.checkIn.completed, true)

  r = await call("GET", `/api/days/week?date=${D}`); assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body.goals.water.slice(-1), ["met"]); assert.equal(r.body.metCounts.steps, 1)
  r = await call("GET", `/api/days?from=2026-11-01&to=${D}`); assert.equal(r.body.entries.length, 1)

  r = await call("POST", "/api/auth/forgot-password", { email: "a@x.com" })
  r = await call("POST", "/api/auth/reset-password", { token: r.body.devResetToken, newPassword: "newpassword1" })
  assert.equal(r.status, 200)
  assert.equal((await call("POST", "/api/auth/login", { email: "a@x.com", password: "newpassword1" })).status, 200)

  token = undefined
  assert.equal((await call("GET", "/api/days/today")).status, 401)
  console.log("ALL OK")
  server.close(); await mongoose.disconnect(); await mongod.stop()
})().catch((e) => { console.error(e); process.exit(1) })
