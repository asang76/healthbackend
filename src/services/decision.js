/**
 * Recovery score and today's recommendation.
 *
 * ┌─────────────────────────────────────────────────────────────────────────────────────┐
 * │ THIS IS A PORT. The same rules live in the app at:                                  │
 * │   c:\Users\asang\Desktop\healthTrack\app\utils\decision.ts                          │
 * │ The numbers below must stay byte-identical to that file. Both sides are pinned by   │
 * │ the shared fixture test/fixtures/decision-cases.json — change the rules, the app     │
 * │ copy and the fixture in ONE commit, or the two will silently disagree on screen.     │
 * └─────────────────────────────────────────────────────────────────────────────────────┘
 *
 * IMPORTANT: these are plain, transparent rules chosen for this app, NOT a validated
 * medical or sports-science model. They use only what the person reported today plus last
 * night's sleep. The Home screen shows people how the score is worked out.
 *
 * Reasons are returned as i18n KEYS (`{tx, options}`), exactly as the app's `Reason` type,
 * so the app renders them through its existing `reasonText()` with no changes.
 */

const DECISION_VERSION = "decision-1"

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

const LEVEL_TX = {
  energy: [
    "energyScreen:low",
    "energyScreen:okay",
    "energyScreen:good",
    "energyScreen:excellent",
  ],
  soreness: [
    "energyScreen:none",
    "energyScreen:mild",
    "energyScreen:moderate",
    "energyScreen:high",
  ],
}

/** Mirrors `isSeverePain` in the app's utils/checkIn.ts. */
const isSeverePain = (pain) => !!(pain && pain.hasPain) && (pain.level ?? 0) >= 7

/**
 * In the app `answers.pain` is either absent or has `hasPain` set. Mongoose, though,
 * materialises the nested `pain` path as `{}` on any saved entry — and a bare `{}` would
 * score as "no pain today" (+4) even though the person was never asked. So an object with
 * no `hasPain` counts as unanswered, which is what the app's own data would mean.
 */
const painOf = (answers) => {
  const pain = answers && answers.pain
  if (!pain || typeof pain !== "object") return undefined
  return pain.hasPain === undefined ? undefined : pain
}

/**
 * Starts from a neutral 60 and moves with each thing the person reported.
 * Returns undefined when nothing relevant was answered.
 */
function computeRecovery(answers = {}, sleepHours) {
  const { energy, soreness } = answers
  const pain = painOf(answers)
  if (
    energy === undefined &&
    soreness === undefined &&
    !pain &&
    sleepHours === undefined
  ) {
    return undefined
  }

  let score = 60
  const reasons = []

  if (energy !== undefined) {
    score += (energy - 2.5) * 12
    reasons.push({ tx: "home:whyEnergy", options: { level: { tx: LEVEL_TX.energy[energy - 1] } } })
  }
  if (soreness !== undefined) {
    score -= soreness * 7
    reasons.push({
      tx: "home:whySoreness",
      options: { level: { tx: LEVEL_TX.soreness[soreness] } },
    })
  }
  if (pain) {
    if (pain.hasPain) {
      score -= (pain.level ?? 3) * 2
      reasons.push({ tx: "home:whyPain", options: { level: pain.level ?? 0 } })
    } else {
      score += 4
      reasons.push({ tx: "home:whyNoPain" })
    }
  }
  if (sleepHours !== undefined) {
    score += clamp((sleepHours - 7) * 5, -10, 7)
    reasons.push({ tx: "home:whySleep", options: { hours: sleepHours } })
  }

  const rounded = Math.round(clamp(score, 5, 100))
  const band = rounded >= 70 ? "good" : rounded >= 45 ? "fair" : "low"
  return { score: rounded, band, reasons }
}

/**
 * `modality` is an addition on top of the app's table: the guardrails need to know what
 * kind of training this is. Existing app consumers ignore the extra field.
 */
const FOCUS_PLAN = {
  strength: { titleTx: "home:recStrength", minutes: 45, modality: "strength" },
  cardio: { titleTx: "home:recCardio", minutes: 30, modality: "cardio" },
  fatBurn: { titleTx: "home:recFatBurn", minutes: 30, modality: "fatBurn" },
  mobility: { titleTx: "home:recMobility", minutes: 20, modality: "mobility" },
  recovery: { titleTx: "home:recRecovery", minutes: 20, modality: "recovery" },
  plan: { titleTx: "home:recPlan", minutes: 45, modality: "strength" },
}

/** Decides between a rest day, a light session and the focus the person picked. */
function recommendToday(answers = {}, recovery) {
  const { energy, soreness } = answers
  const pain = painOf(answers)

  if (isSeverePain(pain)) {
    return {
      kind: "rest",
      titleTx: "home:recRest",
      minutes: 0,
      modality: "recovery",
      summary: { tx: "home:summaryRest" },
      reasons: [{ tx: "home:whyPainRest", options: { level: (pain && pain.level) ?? 0 } }],
      decisionVersion: DECISION_VERSION,
    }
  }

  const tired = energy === 1
  const veryExhausted = soreness === 3
  if (tired || veryExhausted || (recovery && recovery.band === "low")) {
    const reasons = []
    if (tired) reasons.push({ tx: "home:whyLowEnergy" })
    if (veryExhausted) reasons.push({ tx: "home:whyHighSoreness" })
    if (!reasons.length) reasons.push({ tx: "home:whyLowRecovery" })
    return {
      kind: "light",
      titleTx: "home:recLight",
      minutes: 20,
      modality: "mobility",
      summary: { tx: "home:summaryLight" },
      reasons,
      decisionVersion: DECISION_VERSION,
    }
  }

  const focus = answers.focus ?? "strength"
  const plan = FOCUS_PLAN[focus]
  const reasons = [{ tx: "home:whyFocus" }]
  if (pain && pain.hasPain) reasons.push({ tx: "home:whyEasyOnPain" })
  if (recovery && recovery.band === "good") reasons.push({ tx: "home:whyReady" })

  return {
    kind: "focus",
    titleTx: plan.titleTx,
    minutes: plan.minutes,
    modality: plan.modality,
    summary: pain && pain.hasPain ? { tx: "home:summaryAdapted" } : { tx: "home:summaryFocus" },
    reasons,
    decisionVersion: DECISION_VERSION,
  }
}

/**
 * The sleep figure the score should use. Matches `sleepOf()` in routes/days.js: the synced
 * device reading wins, the typed answer is the fallback. Keeping this in one place is what
 * stops /api/days/week and /api/journey disagreeing.
 */
const sleepForRecovery = (entry, answers = {}) =>
  (entry && entry.sleepHours) ?? answers.sleepHours

module.exports = {
  DECISION_VERSION,
  FOCUS_PLAN,
  LEVEL_TX,
  computeRecovery,
  recommendToday,
  isSeverePain,
  painOf,
  sleepForRecovery,
}
