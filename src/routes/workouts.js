const express = require("express")
const { z } = require("zod")

const WorkoutSession = require("../models/WorkoutSession")
const auth = require("../middleware/auth")
const C = require("../constants")
const { syncSchema, syncDay } = require("../services/daySync")
const { wrap, validate, todayStr, dateStr } = require("../utils/http")

const router = express.Router()
router.use(auth)

const sessionSchema = z
  .object({
    date: dateStr.optional(),
    plan: z.string().length(24).optional(),
    startedAt: z.coerce.date().optional(),
    completedAt: z.coerce.date().optional(),
    durationMin: z.number().min(0).max(600).optional(),
    status: z.enum(["completed", "partial", "skipped"]).default("completed"),
    blocksCompleted: z
      .array(
        z.object({
          phase: z.enum(["warmup", "main", "cooldown"]),
          done: z.boolean(),
        }).strict(),
      )
      .max(10)
      .optional(),
    perceivedEffort: z.number().int().min(1).max(10).optional(),
    painAfter: z
      .object({
        hasPain: z.boolean(),
        location: z.enum(C.PAIN_LOCATIONS).optional(),
        level: z.number().int().min(1).max(10).optional(),
      })
      .strict()
      .optional(),
    metrics: z
      .object({
        steps: z.number().min(0).max(200000),
        activeKcal: z.number().min(0).max(20000),
        avgHeartRate: z.number().min(20).max(250),
        maxHeartRate: z.number().min(20).max(250),
        activeMinutes: z.number().min(0).max(600),
      })
      .partial()
      .strict()
      .optional(),
    source: z.enum(C.DATA_SOURCES).default("manual"),

    /**
     * Everything else known about the day, so finishing a workout is ONE request that
     * carries the check-in answers, the wearable metrics and the session together.
     */
    sync: syncSchema.optional(),
  })
  .strict()

// ---- log a finished workout -------------------------------------------------
router.post(
  "/",
  validate(sessionSchema),
  wrap(async (req, res) => {
    const { sync, ...session } = req.body
    const date = session.date || sync?.date || todayStr()

    const saved = await WorkoutSession.create({ ...session, date, user: req.user.id })
    const day = sync ? await syncDay(req.user.id, date, sync) : null

    res.status(201).json({
      workout: saved,
      ...(day ? { day: day.entry, ...(day.skipped.length ? { skipped: day.skipped } : {}) } : {}),
    })
  }),
)

// ---- history: Home's "Recent workouts" and its {done} of {goal} count -------
router.get(
  "/",
  validate(z.object({ from: dateStr.optional(), to: dateStr.optional() }).strict(), "query"),
  wrap(async (req, res) => {
    const to = req.query.to || todayStr()
    const from = req.query.from || "0000-01-01"
    const workouts = await WorkoutSession.find({
      user: req.user.id,
      date: { $gte: from, $lte: to },
    })
      .sort({ date: -1, createdAt: -1 })
      .limit(200)

    const completed = workouts.filter((w) => w.status === "completed")
    res.json({
      from,
      to,
      workouts,
      totals: {
        completed: completed.length,
        minutes: completed.reduce((sum, w) => sum + (w.durationMin || 0), 0),
      },
    })
  }),
)

module.exports = router
