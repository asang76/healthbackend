const crypto = require("crypto")

const config = require("../config")
const DailyEntry = require("../models/DailyEntry")
const DailyPlan = require("../models/DailyPlan")
const WorkoutSession = require("../models/WorkoutSession")
const decision = require("./decision")
const guardrails = require("./guardrails")
const journeyEngine = require("./journey")
const templates = require("./sessionTemplates")
const { generateSession, PROMPT_VERSION } = require("./ai/generateSession")
const { canonicalJson, addDays, todayStr } = require("../utils/http")

/**
 * Owns the daily plan's lifecycle: when to reuse, when to regenerate, who gets to
 * generate, and what the app sees in the meantime.
 *
 * Two promises hold throughout:
 *   1. A red-flagged day never reaches the model. Those plans are written here from
 *      services/sessionTemplates.js, so they cost nothing and cannot be argued with.
 *   2. The app always has a renderable `session`, on every status. Generation runs in the
 *      background and the response carries the deterministic session immediately, so there
 *      is no empty state and nothing to wait for.
 */

/** Guards against two requests in THIS process both generating the same day. */
const inFlight = new Map()

/** Profile fields that genuinely change the session. Logging water must not cost a call. */
const MATERIAL_PROFILE_KEYS = [
  "sex", "ageRange", "heightCm", "weightKg", "goal", "targetKg", "pace",
  "conditions", "healthNotes", "activities", "activityTime", "focusAreas",
  "sleepGoal", "diet", "allergies",
]

const pick = (source, keys) => {
  const out = {}
  for (const key of keys) if (source && source[key] !== undefined) out[key] = source[key]
  return out
}

function inputHash({ profile, answers, sleepHours }) {
  return crypto
    .createHash("sha256")
    .update(
      canonicalJson({
        v: 1,
        engineVersion: journeyEngine.ENGINE_VERSION,
        decisionVersion: decision.DECISION_VERSION,
        constraintsVersion: guardrails.CONSTRAINTS_VERSION,
        promptVersion: PROMPT_VERSION,
        model: config.aiModel,
        aiEnabled: config.aiEnabled,
        answers: pick(answers, ["focus", "minutes", "sleepHours", "rested", "mood", "energy", "soreness", "pain"]),
        sleepHours: sleepHours ?? null,
        profile: pick(profile, MATERIAL_PROFILE_KEYS),
      }),
    )
    .digest("hex")
}

/** Last 7 days of logged sessions, so the model can progress or back off. */
async function recentHistory(userId, date) {
  const from = addDays(date, -7)
  const sessions = await WorkoutSession.find({
    user: userId,
    date: { $gte: from, $lt: date },
    status: "completed",
  }).select("durationMin perceivedEffort")

  if (!sessions.length) return { sessions: 0, minutes: 0, avgEffort: null }
  const efforts = sessions.map((s) => s.perceivedEffort).filter((e) => typeof e === "number")
  return {
    sessions: sessions.length,
    minutes: sessions.reduce((sum, s) => sum + (s.durationMin || 0), 0),
    avgEffort: efforts.length
      ? Math.round((efforts.reduce((a, b) => a + b, 0) / efforts.length) * 10) / 10
      : null,
  }
}

/** The deterministic session a red flag gets, chosen by its code. */
function guardrailSession(redFlag, constraints) {
  if (redFlag.severity === "rest" || redFlag.severity === "urgent") {
    return templates.fullRest(redFlag.message)
  }
  if (redFlag.code === "heartCondition") return templates.gentleWalkAndBreathing(redFlag.message)
  if (redFlag.code === "pregnancy") return templates.gentleWalkAndBreathing(redFlag.message)
  return templates.lightMobility(constraints.maxMinutes || 20, redFlag.message, constraints)
}

/** Everything the engine says about this day, before any question of generating. */
async function assess(user, date) {
  const profile = user.profile && user.profile.toObject
    ? user.profile.toObject({ flattenMaps: true })
    : user.profile || {}

  const entry = await DailyEntry.findOne({ user: user.id, date })
  const answers = (entry && entry.toObject().checkIn && entry.toObject().checkIn.answers) || {}
  const sleepHours = decision.sleepForRecovery(entry, answers)

  const journey = journeyEngine.compute(profile, date)
  const recovery = decision.computeRecovery(answers, sleepHours)
  const recommendation = decision.recommendToday(answers, recovery)
  const { redFlag, constraints } = guardrails.evaluate({
    profile, answers, sleepHours, recovery, recommendation, journey,
  })

  return {
    profile, entry, answers, sleepHours, journey, recovery, recommendation, redFlag, constraints,
    completed: !!(entry && entry.checkIn && entry.checkIn.completed),
    hash: inputHash({ profile, answers, sleepHours }),
  }
}

const snapshotOf = (a) => ({
  engineVersion: a.journey.engineVersion,
  decisionVersion: decision.DECISION_VERSION,
  recovery: a.recovery || undefined,
  recommendation: a.recommendation,
  redFlag: a.redFlag || null,
  constraints: a.constraints,
})

/**
 * Claims the day for generation. The unique {user, date} index is the lock: whoever writes
 * `pending` first owns it. A `pending` doc older than planStaleMs was orphaned — the free
 * instance slept mid-generation — so it is reclaimable.
 */
async function claim(userId, date, assessment, force = false) {
  const staleBefore = new Date(Date.now() - config.planStaleMs)
  const set = {
    status: "pending",
    startedAt: new Date(),
    inputHash: assessment.hash,
    ...snapshotOf(assessment),
  }

  // A forced rebuild takes the day whatever state it is in; otherwise only a failed, an
  // orphaned, or a now-stale plan may be taken over.
  const match = force
    ? { user: userId, date }
    : {
        user: userId,
        date,
        $or: [
          { status: "failed" },
          { status: "pending", startedAt: { $lt: staleBefore } },
          { status: "ready", inputHash: { $ne: assessment.hash } },
        ],
      }

  const claimed = await DailyPlan.findOneAndUpdate(
    match,
    { $set: set, $inc: { attempts: 1 } },
    { returnDocument: "after" },
  )
  if (claimed) return claimed

  try {
    return await DailyPlan.create({ user: userId, date, attempts: 1, ...set })
  } catch (err) {
    // Someone else got there first; their document is the live one.
    if (err && err.code === 11000) return null
    throw err
  }
}

/** Runs the model and writes the result. Never throws; failures land as a fallback plan. */
async function runGeneration(user, date, assessment, planId) {
  const startedAt = Date.now()
  let result
  try {
    const history = await recentHistory(user.id, date)
    result = await generateSession({
      date,
      journey: assessment.journey,
      recovery: assessment.recovery,
      recommendation: assessment.recommendation,
      constraints: assessment.constraints,
      history,
    })
  } catch (err) {
    // A bug in our own code must still leave the app with a usable plan.
    console.error("plan.generate unexpected error:", err && err.message)
    result = {
      session: templates.fallbackSession(assessment.constraints, assessment.recommendation),
      source: "fallback",
      clamped: [],
      aiError: { kind: "internal", message: err && err.message },
    }
  }

  const durationMs = Date.now() - startedAt
  const usage = result.usage || {}
  const updated = await DailyPlan.findOneAndUpdate(
    { _id: planId },
    {
      $set: {
        status: "ready",
        // The attempt counter guards against a day that never completes, so a day that
        // just did completes the guard too.
        attempts: 0,
        source: result.source,
        session: result.session,
        model: result.model || null,
        promptVersion: result.promptVersion || PROMPT_VERSION,
        generatedAt: new Date(),
        durationMs,
        clamped: result.clamped || [],
        aiError: result.aiError || undefined,
        usage: {
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          cachedTokens: usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens,
        },
      },
    },
    { returnDocument: "after" },
  )

  console.log(
    `plan.generate user=${user.id} date=${date} source=${result.source} ms=${durationMs}` +
      ` in=${usage.prompt_tokens ?? "-"} out=${usage.completion_tokens ?? "-"}` +
      ` cached=${(usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ?? "-"}` +
      `${result.aiError ? ` error=${result.aiError.kind}` : ""}`,
  )
  return updated
}

/**
 * The one entry point. Returns `{ plan, status }` where `plan` always carries a session —
 * or `{ status: "none" }` when there is nothing to build from yet.
 *
 * @param {object} opts
 * @param {boolean} [opts.force] regenerate even if the cached plan is current
 * @param {boolean} [opts.wait]  block until generation finishes (capped by planWaitMs)
 */
async function getOrCreatePlan({ user, date = todayStr(), force = false, wait = false }) {
  const assessment = await assess(user, date)

  const existing = await DailyPlan.findOne({ user: user.id, date })
  if (existing && existing.status === "ready" && existing.inputHash === assessment.hash && !force) {
    return { status: "ready", plan: existing.toPublic(), cached: true }
  }

  // A red flag is written straight out: no model, no cost, nothing to override.
  if (assessment.redFlag) {
    const plan = await DailyPlan.findOneAndUpdate(
      { user: user.id, date },
      {
        $set: {
          status: "ready",
          source: "guardrail",
          inputHash: assessment.hash,
          ...snapshotOf(assessment),
          session: guardrailSession(assessment.redFlag, assessment.constraints),
          model: null,
          promptVersion: PROMPT_VERSION,
          generatedAt: new Date(),
          clamped: [],
          aiError: undefined,
        },
      },
      { returnDocument: "after", upsert: true, setDefaultsOnInsert: true },
    )
    return { status: "ready", plan: plan.toPublic() }
  }

  // Nothing to personalise from yet. Not a 404: the app shows "finish your check-in".
  if (!assessment.completed && !force) {
    return { status: "none", reason: "checkInIncomplete" }
  }

  const key = `${user.id}:${date}`
  if (!inFlight.has(key)) {
    const claimed = await claim(user.id, date, assessment, force)
    if (claimed) {
      // Give the app something real to render immediately, then upgrade in place.
      if (!claimed.session || !claimed.session.title) {
        claimed.session = templates.fallbackSession(assessment.constraints, assessment.recommendation)
        claimed.source = "fallback"
        await claimed.save()
      }
      if (claimed.attempts > 3) {
        const settled = await DailyPlan.findOneAndUpdate(
          { _id: claimed._id },
          { $set: { status: "ready", source: "fallback", generatedAt: new Date(), aiError: { kind: "too_many_attempts" } } },
          { returnDocument: "after" },
        )
        return { status: "ready", plan: settled.toPublic() }
      }
      const task = runGeneration(user, date, assessment, claimed._id).finally(() =>
        inFlight.delete(key),
      )
      inFlight.set(key, task)
    }
  }

  const task = inFlight.get(key)
  if (task && wait) {
    const raced = await Promise.race([
      task,
      new Promise((resolve) => setTimeout(() => resolve(null), config.planWaitMs)),
    ])
    if (raced) return { status: "ready", plan: raced.toPublic() }
  }

  const current = await DailyPlan.findOne({ user: user.id, date })
  if (!current) return { status: "none", reason: "notGenerated" }
  return {
    status: current.status,
    plan: current.toPublic(),
    pollAfterMs: 1500,
    pollMaxMs: 45000,
  }
}

/**
 * Fire-and-forget trigger for the moment a check-in is completed, so the plan is usually
 * ready before Home mounts. Never rejects, and never delays the caller's response.
 */
function triggerGeneration(user, date) {
  return getOrCreatePlan({ user, date })
    .then((r) => ({ date, status: r.status, ...(r.reason ? { reason: r.reason } : {}), pollAfterMs: 1500 }))
    .catch((err) => {
      console.error("plan.trigger failed:", err && err.message)
      return { date, status: "failed" }
    })
}

module.exports = { getOrCreatePlan, triggerGeneration, assess, inputHash, recentHistory }
