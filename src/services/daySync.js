const { z } = require("zod")

const DailyEntry = require("../models/DailyEntry")
const { checkInAnswersSchema } = require("../routes/schemas")
const { dateStr } = require("../utils/http")

/**
 * One combined, idempotent write for a single day.
 *
 * Values reach us from two places: subjective answers typed on the phone, and objective
 * metrics read from Health Connect / a wearable. The natural moment to flush both is when a
 * workout finishes, so this takes everything at once and merges field by field — never a
 * blind $set of a subdocument. Sending the same payload twice leaves the same state.
 *
 * Precedence (see also the README):
 *   steps / sleepHours / restingHeartRate / activeKcal -> the device wins; a later `manual`
 *     sync never overwrites a value a wearable already wrote for that day.
 *   weightKg -> whichever reading is newer by `measuredAt` (smart scale or typed by hand).
 *   mood / energy / soreness / pain / rested / focus / minutes -> phone only, no device
 *     equivalent, so they are merged as sent.
 *   waterMl / meals -> SET to the client's absolute local totals. The POST /water and
 *     /meals endpoints INCREMENT instead; use one or the other for a day, never both.
 */

const healthSchema = z
  .object({
    steps: z.number().min(0).max(200000),
    sleepHours: z.number().min(0).max(24),
    weightKg: z.number().min(20).max(500),
    restingHeartRate: z.number().min(20).max(250),
    activeKcal: z.number().min(0).max(20000),
    source: z.enum(["manual", "healthConnect", "mixed"]),
    measuredAt: z.coerce.date(),
  })
  .partial()
  .strict()

const logsSchema = z
  .object({
    waterMl: z.number().int().min(0).max(20000),
    meals: z.number().int().min(0).max(20),
    meditated: z.boolean(),
  })
  .partial()
  .strict()

const checkInSchema = z
  .object({
    answers: checkInAnswersSchema.default({}),
    completed: z.boolean().optional(),
    completedAt: z.coerce.date().optional(),
  })
  .strict()

/** The body shape shared by PUT /api/days/sync and the `sync` block of POST /api/workouts. */
const syncSchema = z
  .object({
    date: dateStr.optional(),
    checkIn: checkInSchema.optional(),
    health: healthSchema.optional(),
    logs: logsSchema.optional(),
  })
  .strict()

/** Objective metrics a wearable measures better than a person can estimate. */
const DEVICE_METRICS = ["steps", "sleepHours", "restingHeartRate", "activeKcal"]

/**
 * Builds the Mongo update for one sync payload. Pure, given the existing entry — which is
 * what makes the precedence rules testable without a database.
 */
function buildSyncUpdate(payload, existing) {
  const $set = {}
  const $unset = {}
  const skipped = []

  const { checkIn, health, logs } = payload

  if (checkIn) {
    for (const [key, value] of Object.entries(checkIn.answers || {})) {
      $set[`checkIn.answers.${key}`] = value
    }
    if (checkIn.completed === true) {
      $set["checkIn.completed"] = true
      $set["checkIn.completedAt"] = checkIn.completedAt || new Date()
    } else if (checkIn.completed === false) {
      $set["checkIn.completed"] = false
      $unset["checkIn.completedAt"] = ""
    }
  }

  if (logs) {
    // Absolute totals from the phone's local store, which is authoritative for these.
    if (logs.waterMl !== undefined) $set.waterMl = logs.waterMl
    if (logs.meals !== undefined) $set.meals = logs.meals
    if (logs.meditated !== undefined) $set.meditated = logs.meditated
  }

  if (health) {
    const source = health.source || "manual"
    const measuredAt = health.measuredAt || new Date()
    // A typed number must not clobber what the watch already measured today.
    const deviceAlreadyWrote = existing && existing.healthSource === "healthConnect"
    const mayWriteMetrics = source === "healthConnect" || !deviceAlreadyWrote
    let wrote = false

    for (const key of DEVICE_METRICS) {
      if (health[key] === undefined) continue
      if (mayWriteMetrics) {
        $set[key] = health[key]
        wrote = true
      } else {
        skipped.push(key)
      }
    }

    // Weight can come from a scale or by hand, so recency decides rather than source.
    if (health.weightKg !== undefined) {
      const previous = existing && existing.weightMeasuredAt
      if (!previous || measuredAt >= previous) {
        $set.weightKg = health.weightKg
        $set.weightMeasuredAt = measuredAt
        wrote = true
      } else {
        skipped.push("weightKg")
      }
    }

    if (wrote) {
      $set.healthSource =
        existing && existing.healthSource && existing.healthSource !== source
          ? "mixed"
          : source
      $set.healthMeasuredAt = measuredAt
    }
  }

  return { $set, $unset, skipped }
}

/** Applies a sync payload and returns the stored entry. */
async function syncDay(userId, date, payload) {
  const existing = await DailyEntry.findOne({ user: userId, date })
  const { $set, $unset, skipped } = buildSyncUpdate(payload, existing)

  if (!Object.keys($set).length && !Object.keys($unset).length) {
    return { entry: existing, skipped, changed: false }
  }

  const update = Object.keys($unset).length ? { $set, $unset } : { $set }
  const entry = await DailyEntry.findOneAndUpdate({ user: userId, date }, update, {
    returnDocument: "after",
    upsert: true,
    setDefaultsOnInsert: true,
  })
  return { entry, skipped, changed: true }
}

module.exports = { syncSchema, buildSyncUpdate, syncDay, DEVICE_METRICS }
