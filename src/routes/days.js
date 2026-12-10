const express = require("express")
const { z } = require("zod")
const DailyEntry = require("../models/DailyEntry")
const auth = require("../middleware/auth")
const { liftCheckIn } = require("./compat")
const { syncSchema, syncDay } = require("../services/daySync")
const { triggerGeneration } = require("../services/planService")
const { checkInAnswersSchema } = require("./schemas")
const { wrap, validate, todayStr, dateStr, addDays, HttpError } = require("../utils/http")

const router = express.Router()
router.use(auth)

const WATER_GOAL_ML = 2500
const STEPS_GOAL = 8000

/**
 * The phone decides what "today" is (its local day). Send `?date=yyyy-MM-dd`
 * (or `date` in the body); the server's day is only a fallback.
 */
const dateQuery = z.object({ date: dateStr.optional() }).passthrough()
const resolveDate = (req) => (req.body && req.body.date) || req.query.date || todayStr()

const upsert = (userId, date, update) =>
  DailyEntry.findOneAndUpdate({ user: userId, date }, update, {
    returnDocument: "after",
    upsert: true,
    setDefaultsOnInsert: true,
  })

const empty = (date) => ({ date, waterMl: 0, meals: 0, meditated: false, checkIn: { answers: {}, completed: false } })
const view = (e, date) => (e ? e.toJSON() : empty(date))

// ---- a single day: everything the Home / Track tabs need -------------------
router.get(
  "/today",
  validate(dateQuery, "query"),
  wrap(async (req, res) => {
    const date = resolveDate(req)
    res.json({
      ...view(await DailyEntry.findOne({ user: req.user.id, date }), date),
      goals: { waterMl: WATER_GOAL_ML, steps: STEPS_GOAL },
    })
  }),
)

// ---- one combined flush for a whole day ------------------------------------
// The app can queue everything offline and send it in one request when a workout finishes.
// Idempotent: replaying the same payload leaves the same state. See services/daySync.js
// for the wearable-vs-typed precedence rules.
router.put(
  "/sync",
  validate(syncSchema),
  wrap(async (req, res) => {
    const date = resolveDate(req)
    const { entry, skipped } = await syncDay(req.user.id, date, req.body)

    // The flush that finishes a check-in starts the plan too, without blocking.
    const completed = !!(req.body.checkIn && req.body.checkIn.completed)
    const plan = completed ? await triggerGeneration(req.user, date) : undefined

    res.json({
      ...view(entry, date),
      ...(skipped.length ? { skipped } : {}),
      ...(plan ? { plan } : {}),
      goals: { waterMl: WATER_GOAL_ML, steps: STEPS_GOAL },
    })
  }),
)

// ---- quick logs (Track tab) -------------------------------------------------
router.post(
  "/water",
  validate(z.object({ ml: z.number().int().min(-5000).max(5000), date: dateStr.optional() })),
  wrap(async (req, res) => {
    const date = resolveDate(req)
    let entry = await upsert(req.user.id, date, { $inc: { waterMl: req.body.ml } })
    if (entry.waterMl < 0) entry = await upsert(req.user.id, date, { $set: { waterMl: 0 } })
    res.json(entry)
  }),
)

router.post(
  "/meals",
  validate(z.object({ count: z.number().int().min(-20).max(20).default(1), date: dateStr.optional() })),
  wrap(async (req, res) => {
    const date = resolveDate(req)
    let entry = await upsert(req.user.id, date, { $inc: { meals: req.body.count } })
    if (entry.meals < 0) entry = await upsert(req.user.id, date, { $set: { meals: 0 } })
    res.json(entry)
  }),
)

router.post(
  "/meditation",
  validate(z.object({ done: z.boolean().default(true), date: dateStr.optional() })),
  wrap(async (req, res) => {
    res.json(await upsert(req.user.id, resolveDate(req), { $set: { meditated: req.body.done } }))
  }),
)

// ---- daily check-in ----------------------------------------------------------
// Merge answers step by step, exactly like `updateCheckIn`. Accepts both the nested
// `{answers, date}` shape and the app's flat blob (see routes/compat.js), and `completed`
// inline — so one request from the phone can merge the answers and finish the check-in.
router.patch(
  "/checkin",
  validate(
    z.preprocess(
      liftCheckIn,
      z
        .object({
          answers: checkInAnswersSchema.default({}),
          date: dateStr.optional(),
          completed: z.boolean().optional(),
          completedAt: z.coerce.date().optional(),
        })
        .strict(),
    ),
  ),
  wrap(async (req, res) => {
    const { answers, completed, completedAt } = req.body
    const $set = {}
    const $unset = {}
    for (const [k, v] of Object.entries(answers)) $set[`checkIn.answers.${k}`] = v

    if (completed === true) {
      $set["checkIn.completed"] = true
      $set["checkIn.completedAt"] = completedAt || new Date()
    } else if (completed === false) {
      $set["checkIn.completed"] = false
      // Mongoose drops `undefined` from $set, so clearing needs $unset.
      $unset["checkIn.completedAt"] = ""
    }

    if (!Object.keys($set).length) throw new HttpError(400, "No answers sent")
    const update = Object.keys($unset).length ? { $set, $unset } : { $set }
    const date = resolveDate(req)
    const entry = await upsert(req.user.id, date, update)

    // Finishing the check-in starts the plan without blocking this response, so it is
    // usually ready by the time Home mounts.
    const plan = completed === true ? await triggerGeneration(req.user, date) : undefined
    res.json({ ...entry.toJSON(), ...(plan ? { plan } : {}) })
  }),
)

router.post(
  "/checkin/complete",
  validate(z.object({ date: dateStr.optional() })),
  wrap(async (req, res) => {
    const date = resolveDate(req)
    const entry = await upsert(req.user.id, date, {
      $set: { "checkIn.completed": true, "checkIn.completedAt": new Date() },
    })
    const plan = await triggerGeneration(req.user, date)
    res.json({ ...entry.toJSON(), plan })
  }),
)

// ---- health data synced from the phone (Health Connect) ---------------------
router.put(
  "/health",
  validate(
    z.object({
      steps: z.number().min(0).max(200000).optional(),
      sleepHours: z.number().min(0).max(24).optional(),
      weightKg: z.number().min(20).max(500).optional(),
      restingHeartRate: z.number().min(20).max(250).optional(),
      date: dateStr.optional(),
    }),
  ),
  wrap(async (req, res) => {
    const { date: _d, ...fields } = req.body
    if (!Object.keys(fields).length) throw new HttpError(400, "No health data sent")
    res.json(await upsert(req.user.id, resolveDate(req), { $set: fields }))
  }),
)

// ---- history ------------------------------------------------------------------
router.get(
  "/",
  validate(z.object({ from: dateStr, to: dateStr }), "query"),
  wrap(async (req, res) => {
    const { from, to } = req.query
    const entries = await DailyEntry.find({ user: req.user.id, date: { $gte: from, $lte: to } })
      .sort({ date: 1 })
      .limit(366)
    res.json({ entries })
  }),
)

// ---- Goals / Insights: last 7 days, replaces the app's SAMPLE data -------------
const sleepTarget = (user) => {
  const g = user.profile && user.profile.sleepGoal // "7-8" -> 7
  return g ? Number(g.split("-")[0]) : 7
}

router.get(
  "/week",
  validate(dateQuery, "query"),
  wrap(async (req, res) => {
    const today = resolveDate(req)
    const start = addDays(today, -6)
    const entries = await DailyEntry.find({ user: req.user.id, date: { $gte: start, $lte: today } })
    const byDate = Object.fromEntries(entries.map((e) => [e.date, e]))
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
    const sleepMin = sleepTarget(req.user)

    const sleepOf = (e) => (e ? e.sleepHours ?? e.checkIn?.answers?.sleepHours : undefined)
    const state = (date, met) => (met ? "met" : date === today ? "today" : "notMet")

    const goals = {
      sleep: days.map((d) => state(d, (sleepOf(byDate[d]) ?? 0) >= sleepMin)),
      steps: days.map((d) => state(d, (byDate[d]?.steps ?? 0) >= STEPS_GOAL)),
      water: days.map((d) => state(d, (byDate[d]?.waterMl ?? 0) >= WATER_GOAL_ML)),
      meditate: days.map((d) => state(d, !!byDate[d]?.meditated)),
    }
    const metCount = (arr) => arr.filter((s) => s === "met").length

    const avg = (vals) => {
      const v = vals.filter((x) => typeof x === "number")
      return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null
    }
    const daily = days.map((date) => {
      const e = byDate[date]
      return {
        date,
        steps: e?.steps ?? null,
        sleepHours: sleepOf(e) ?? null,
        waterMl: e?.waterMl ?? 0,
        meals: e?.meals ?? 0,
        mood: e?.checkIn?.answers?.mood ?? null,
        energy: e?.checkIn?.answers?.energy ?? null,
        weightKg: e?.weightKg ?? null,
      }
    })

    res.json({
      from: start,
      to: today,
      days,
      goals,
      metCounts: Object.fromEntries(Object.entries(goals).map(([k, v]) => [k, metCount(v)])),
      averages: {
        steps: avg(daily.map((d) => d.steps)),
        sleepHours: avg(daily.map((d) => d.sleepHours)),
        waterMl: avg(daily.map((d) => d.waterMl)),
        mood: avg(daily.map((d) => d.mood)),
        energy: avg(daily.map((d) => d.energy)),
      },
      daily,
    })
  }),
)

module.exports = router
