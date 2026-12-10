process.env.NODE_ENV = "test"
// Canned model responses: the OpenAI SDK is never loaded, no key is needed, no network.
process.env.AI_FAKE = "1"
const assert = require("assert")
const mongoose = require("mongoose")
const { MongoMemoryServer } = require("mongodb-memory-server")

// Pure maths first: no point starting Mongo if the engine is wrong.
require("./engine")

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
  assert.equal((await call("PATCH", "/api/profile", { goal: "nope" })).status, 400)

  // --- flat profile bodies: the app posts its MMKV blob at one level -------------------
  // Before the compat lifter these returned 200 and saved NOTHING (zod stripped them).
  r = await call("PATCH", "/api/profile", {
    character: "woman", ageRange: "25-34", heightCm: 165, weightKg: 72,
    pace: "gentle", sleepGoal: "7-8", focusAreas: ["sleep", "move"],
    activityTime: { gym: { perWeek: 3, minutes: 45 } },
    sex: "female", diet: "veg", allergies: ["peanuts"], conditions: ["pcos"],
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.profile.heightCm, 165, "flat profile keys must persist")
  assert.equal(r.body.profile.sleepGoal, "7-8")
  assert.equal(r.body.profile.sex, "female")
  assert.equal(r.body.profile.diet, "veg")
  assert.deepEqual(r.body.profile.conditions, ["pcos"])
  assert.equal(r.body.character, "woman", "character stays top-level")
  assert.equal(r.body.profile.targetKg, 72, "untouched keys survive a merge")
  // A typo must now fail loudly instead of vanishing.
  r = await call("PATCH", "/api/profile", { heigthCm: 165 })
  assert.equal(r.status, 400, "unknown keys must 400, not be silently dropped")

  // Signup is the main profile write path, since onboarding runs before the account exists.
  r = await call("POST", "/api/auth/signup", {
    name: "Flat", email: "flat@x.com", password: "password123",
    character: "man", ageRange: "35-44", heightCm: 180, weightKg: 88, goal: "strength",
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.equal(r.body.user.profile.heightCm, 180, "flat signup profile must persist")
  assert.equal(r.body.user.profile.goal, "strength")
  assert.equal(r.body.user.character, "man")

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

  // --- flat check-in: one request merges the answers AND finishes the check-in ---------
  const D2 = "2026-11-28"
  r = await call("PATCH", "/api/days/checkin", {
    date: D2, focus: "strength", minutes: 45, energy: 3, soreness: 1,
    pain: { hasPain: true, location: "rightKnee", level: 4 },
    completed: true, completedAt: "2026-11-28T07:12:00.000Z",
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.checkIn.answers.focus, "strength")
  assert.equal(r.body.checkIn.answers.minutes, 45)
  assert.equal(r.body.checkIn.answers.pain.location, "rightKnee")
  assert.equal(r.body.checkIn.completed, true, "inline completed must finish the check-in")
  assert.equal(new Date(r.body.checkIn.completedAt).toISOString(), "2026-11-28T07:12:00.000Z")
  // A closed pain location: the guardrail avoid-map keys off it.
  assert.equal((await call("PATCH", "/api/days/checkin",
    { date: D2, pain: { hasPain: true, location: "elbow" } })).status, 400)
  assert.equal((await call("PATCH", "/api/days/checkin", { date: D2 })).status, 400)

  // --- PUT /api/days/sync: one combined, idempotent flush ------------------------------
  const D3 = "2026-11-29"
  const syncBody = {
    date: D3,
    checkIn: { answers: { focus: "cardio", energy: 2 }, completed: true },
    health: { steps: 7000, sleepHours: 6.5, source: "healthConnect",
              measuredAt: "2026-11-29T06:00:00.000Z" },
    logs: { waterMl: 1500, meals: 2, meditated: true },
  }
  r = await call("PUT", "/api/days/sync", syncBody)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.steps, 7000); assert.equal(r.body.waterMl, 1500)
  assert.equal(r.body.checkIn.answers.focus, "cardio")
  assert.equal(r.body.checkIn.completed, true)
  assert.equal(r.body.healthSource, "healthConnect")
  // Replaying the identical payload must not change anything.
  r = await call("PUT", "/api/days/sync", syncBody)
  assert.equal(r.body.steps, 7000); assert.equal(r.body.waterMl, 1500)
  assert.equal(r.body.meals, 2, "replay must be a no-op")

  // A typed number must not clobber what the watch measured.
  r = await call("PUT", "/api/days/sync", { date: D3, health: { steps: 11, source: "manual" } })
  assert.equal(r.body.steps, 7000, "manual must not overwrite a healthConnect metric")
  assert.deepEqual(r.body.skipped, ["steps"])
  // A newer device reading may.
  r = await call("PUT", "/api/days/sync",
    { date: D3, health: { steps: 9100, source: "healthConnect" } })
  assert.equal(r.body.steps, 9100)

  // weightKg: recency decides, whichever source it came from.
  await call("PUT", "/api/days/sync", { date: D3,
    health: { weightKg: 71, source: "healthConnect", measuredAt: "2026-11-29T08:00:00.000Z" } })
  r = await call("PUT", "/api/days/sync", { date: D3,
    health: { weightKg: 99, source: "manual", measuredAt: "2026-11-29T07:00:00.000Z" } })
  assert.equal(r.body.weightKg, 71, "an older reading must not overwrite a newer one")
  assert.deepEqual(r.body.skipped, ["weightKg"])
  // A partial payload must leave everything else alone.
  r = await call("PUT", "/api/days/sync", { date: D3, logs: { waterMl: 1750 } })
  assert.equal(r.body.waterMl, 1750); assert.equal(r.body.meals, 2)
  assert.equal(r.body.checkIn.answers.focus, "cardio")

  // --- workouts: the end-of-workout flush carries the day with it -----------------------
  r = await call("POST", "/api/workouts", {
    date: D3, durationMin: 32, perceivedEffort: 6, status: "completed",
    metrics: { activeKcal: 240, avgHeartRate: 132 },
    source: "healthConnect",
    sync: { logs: { waterMl: 2000 } },
  })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  assert.equal(r.body.workout.durationMin, 32)
  assert.equal(r.body.day.waterMl, 2000, "the sync block must apply in the same request")
  r = await call("GET", `/api/workouts?from=2026-11-01&to=${D3}`)
  assert.equal(r.body.workouts.length, 1); assert.equal(r.body.totals.completed, 1)
  assert.equal(r.body.totals.minutes, 32)

  // Finish the profile so the journey numbers are the engine's pinned example.
  // `weeklyMinutes` reduces over `activities`, looking up each one's time — so the times
  // alone do nothing, exactly as in the app's utils/profile.ts.
  r = await call("PATCH", "/api/profile", {
    targetKg: 66,
    activities: ["gym", "walking"],
    activityTime: { gym: { perWeek: 3, minutes: 45 }, walking: { perWeek: 4, minutes: 30 } },
    bedtime: "23:00", wakeTime: "07:00",
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.profile.activityTime.gym.perWeek, 3, "activityTime round-trips")
  assert.equal(r.body.profile.sex, "female", "earlier keys survive another merge")

  // --- GET /api/journey: the deterministic targets -------------------------------------
  // The profile set above is the engine's pinned example, so the numbers are known.
  r = await call("GET", `/api/journey?date=${D3}`)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.energy.bmr, 1443, "journey bmr")
  assert.equal(r.body.energy.tdee, 2236, "journey tdee")
  assert.equal(r.body.energy.calorieTarget, 1960, "journey calorieTarget")
  assert.equal(r.body.macros.proteinG, 115)
  assert.equal(r.body.weight.weeksToTarget, 24)
  assert.equal(r.body.weight.minHealthyWeightKg, 50.5)
  assert.equal(r.body.targets.waterMl, 2500)
  assert.equal(r.body.training.sessionsPerWeek, 6)
  assert.equal(r.body.engineVersion, "journey-1")
  assert.equal(r.body.decisionVersion, "decision-1")
  // D3's check-in said focus cardio, energy 2, and the synced sleep was 6.5 h.
  // 60 + (2-2.5)*12 - clamp((6.5-7)*5) = 60 - 6 - 2.5 => 51.5 -> 52, fair.
  assert.equal(r.body.recovery.score, 52, "recovery uses the synced sleep, not the typed one")
  assert.equal(r.body.recovery.band, "fair")
  assert.equal(r.body.recommendation.kind, "focus")
  assert.equal(r.body.recommendation.titleTx, "home:recCardio")
  assert.equal(r.body.recommendation.minutes, 30)
  // Reasons must stay i18n keys so the app's reasonText() still renders them.
  assert.ok(r.body.recovery.reasons.every((x) => typeof x.tx === "string" && x.tx.includes(":")))
  assert.equal(r.body.checkIn.completed, true)
  // A day with no check-in still returns targets, just no score.
  r = await call("GET", "/api/journey?date=2026-12-31")
  assert.equal(r.body.recovery, null, "no check-in means no recovery score")
  assert.equal(r.body.energy.calorieTarget, 1960, "targets do not depend on the check-in")
  assert.equal((await call("GET", "/api/journey?date=nope")).status, 400)

  r = await call("GET", `/api/days/week?date=${D}`); assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body.goals.water.slice(-1), ["met"]); assert.equal(r.body.metCounts.steps, 1)
  r = await call("GET", `/api/days?from=2026-11-01&to=${D}`); assert.equal(r.body.entries.length, 1)

  // --- GET /api/plan/today -------------------------------------------------------------
  const config = require("../src/config")
  /** Poll like the app does: the session is renderable on every status. */
  const pollPlan = async (date) => {
    for (let i = 0; i < 40; i++) {
      const res = await call("GET", `/api/plan/today?date=${date}`)
      assert.ok(res.body.session, "a session must be present on every status")
      if (res.body.status !== "pending") return res
      await new Promise((done) => setTimeout(done, 25))
    }
    throw new Error("plan stayed pending")
  }

  // Nothing to build from yet: not a 404, so the app can show "finish your check-in".
  const DP = "2026-12-01"
  r = await call("GET", `/api/plan/today?date=${DP}`)
  assert.equal(r.status, 200)
  assert.equal(r.body.status, "none")
  assert.equal(r.body.reason, "checkInIncomplete")

  // Completing the check-in starts generation without blocking the response.
  r = await call("PATCH", "/api/days/checkin", {
    date: DP, focus: "strength", minutes: 15, energy: 3, soreness: 1,
    pain: { hasPain: true, location: "leftKnee", level: 5 },
    completed: true,
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(r.body.plan, "completing a check-in reports the plan status")

  r = await pollPlan(DP)
  assert.equal(r.status, 200)
  assert.equal(r.body.status, "ready")
  assert.equal(r.body.source, "ai", JSON.stringify(r.body.aiError || {}))
  assert.ok(r.body.session.blocks.length > 0, "the session has blocks")
  assert.ok(r.body.session.disclaimer.length > 0, "every session carries a disclaimer")
  // They said they had 15 minutes, so the 45-minute strength default must be cut down.
  assert.ok(r.body.session.totalMinutes <= 15,
    `the session fits the stated 15 minutes: got ${r.body.session.totalMinutes}`)
  assert.equal(r.body.recommendation.titleTx, "home:recStrength")
  assert.ok(r.body.recovery.score > 0, "the decision snapshot rides along")
  assert.equal(r.body.engineVersion, "journey-1")
  const firstGeneratedAt = r.body.generatedAt
  assert.ok(firstGeneratedAt, "a ready plan records when it was generated")

  // Unchanged inputs must not pay for a second generation.
  r = await call("GET", `/api/plan/today?date=${DP}`)
  assert.equal(r.body.generatedAt, firstGeneratedAt, "an unchanged plan is reused")

  // Changing an answer changes the hash, so the plan is rebuilt.
  await call("PATCH", "/api/days/checkin", { date: DP, energy: 4 })
  r = await pollPlan(DP)
  assert.notEqual(r.body.generatedAt, firstGeneratedAt, "a changed answer regenerates")

  // ?wait=1 returns a finished plan in one request, for the Start button.
  r = await call("GET", `/api/plan/today?date=${DP}&wait=1`)
  assert.equal(r.body.status, "ready")

  // --- a red flag must never reach the model -------------------------------------------
  const DF = "2026-12-02"
  await call("PATCH", "/api/days/checkin", {
    date: DF, focus: "strength", pain: { hasPain: true, location: "chest", level: 2 },
    completed: true,
  })
  r = await pollPlan(DF)
  assert.equal(r.body.source, "guardrail", "a red flag is answered deterministically")
  assert.equal(r.body.model, null, "a red-flagged day must not call the model")
  assert.equal(r.body.session.totalMinutes, 0, "chest pain means no training")
  assert.equal(r.body.session.safetyFlag, true)
  assert.equal(r.body.redFlag.code, "chestPain")
  assert.ok(/healthcare professional/i.test(r.body.session.coachNotes.join(" ")))

  // --- every AI failure still yields a usable plan --------------------------------------
  const modes = [
    ["refusal", "refusal"],
    ["error", "rate_limit"],
    ["garbage", "unparseable"],
  ]
  let dayN = 3
  for (const [mode, expectedKind] of modes) {
    const d = `2026-12-${String(dayN++).padStart(2, "0")}`
    config.aiFake = mode
    await call("PATCH", "/api/days/checkin", { date: d, focus: "cardio", energy: 3, completed: true })
    r = await pollPlan(d)
    assert.equal(r.body.status, "ready", `${mode}: still ready`)
    assert.equal(r.body.source, "fallback", `${mode}: falls back`)
    assert.ok(r.body.session.blocks.length > 0, `${mode}: a real session is returned`)
    const plan = await mongoose.connection
      .collection("dailyplans")
      .findOne({ date: d })
    assert.equal(plan.aiError.kind, expectedKind, `${mode}: the failure is recorded`)
  }

  // An over-long, rule-breaking plan is clamped rather than trusted.
  config.aiFake = "overlong"
  const DC = "2026-12-06"
  await call("PATCH", "/api/days/checkin", {
    date: DC, focus: "strength", minutes: 30, energy: 3,
    pain: { hasPain: true, location: "leftKnee", level: 5 },
    completed: true,
  })
  r = await pollPlan(DC)
  assert.equal(r.body.status, "ready")
  assert.ok(r.body.session.totalMinutes <= 30, `clamped to 30: got ${r.body.session.totalMinutes}`)
  assert.equal(r.body.session.intensity, "easy", "intensity is clamped to the cap")
  const names = r.body.session.blocks.flatMap((b) => b.exercises.map((e) => e.name)).join(" ")
  assert.ok(!/lunge/i.test(names), "a blocked exercise is dropped, not rendered")
  assert.ok(r.body.clamped.length > 0, "what was changed is recorded")
  config.aiFake = "1"

  // --- regenerate forces a rebuild even when nothing changed ---------------------------
  r = await call("GET", `/api/plan/today?date=${DP}`)
  const beforeRegen = r.body.generatedAt
  r = await call("POST", "/api/plan/today/regenerate", { date: DP })
  assert.ok([200, 202].includes(r.status), JSON.stringify(r.body))
  r = await pollPlan(DP)
  assert.notEqual(r.body.generatedAt, beforeRegen, "regenerate must rebuild, not reuse")

  // --- regeneration is rate limited ----------------------------------------------------
  let limited = false
  for (let i = 0; i < config.planRatePerHour + 1; i++) {
    const res = await call("POST", "/api/plan/today/regenerate", { date: DP })
    if (res.status === 429) limited = true
  }
  assert.ok(limited, "regeneration is rate limited per user")
  // Reading the plan still works after the write limit is hit.
  assert.equal((await call("GET", `/api/plan/today?date=${DP}`)).status, 200)

  r = await call("POST", "/api/auth/forgot-password", { email: "a@x.com" })
  r = await call("POST", "/api/auth/reset-password", { token: r.body.devResetToken, newPassword: "newpassword1" })
  assert.equal(r.status, 200)
  assert.equal((await call("POST", "/api/auth/login", { email: "a@x.com", password: "newpassword1" })).status, 200)

  token = undefined
  assert.equal((await call("GET", "/api/days/today")).status, 401)
  console.log("ALL OK")
  server.close(); await mongoose.disconnect(); await mongod.stop()
})().catch((e) => { console.error(e); process.exit(1) })
