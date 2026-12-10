/**
 * The deterministic health-journey engine: every number the app shows about where the
 * person is heading. Pure functions, no I/O, no AI — so it is fully unit-testable and can
 * never fail at runtime because a model was slow or refused.
 *
 * Mirrors the helpers in the app's utils/profile.ts (`weeklyMinutes`, `weeksToTarget`,
 * `minHealthyWeightKg`, `PACE_KG_PER_WEEK`, `hoursInBed`). Change one, change both.
 *
 * NOT medical advice and not a clinical model: it is the standard Mifflin-St Jeor estimate
 * with conventional activity multipliers, clamped by conservative safety floors. Every
 * assumption it has to make is reported back in `safety.assumptions` so the UI can say so.
 */

const { addDays } = require("../utils/http")

const ENGINE_VERSION = "journey-1"

/** Midpoints of the app's `AgeRange` buckets. `65+` is open-ended; 70 is an assumption. */
const AGE_MIDPOINT = {
  "18-24": 21,
  "25-34": 29.5,
  "35-44": 39.5,
  "45-54": 49.5,
  "55-64": 59.5,
  "65+": 70,
}
const DEFAULT_AGE = 35

const KCAL_PER_KG = 7700
const PACE_KG_PER_WEEK = { gentle: 0.25, steady: 0.5 }
const WEEKLY_GUIDELINE_MINUTES = 150

/** Never take more than a quarter of maintenance off, however impatient the pace. */
const MAX_DEFICIT_FRACTION = 0.25
/** A surplus beyond this is a fat-gain plan, not a strength plan. */
const MAX_SURPLUS_KCAL = 350

const KCAL_FLOOR = {
  female: 1200,
  male: 1500,
  other: 1200,
  preferNotToSay: 1200,
  unknown: 1200,
}

const SLEEP_GOAL_MIDPOINT = { "6-7": 6.5, "7-8": 7.5, "8-9": 8.5 }
const DEFAULT_SLEEP_HOURS = 7.5

const WATER_ML_PER_KG = 35
const WATER_MIN_ML = 2000
const WATER_MAX_ML = 4000

/** Conventional Harris-Benedict style multipliers, bucketed on weekly exercise minutes. */
const ACTIVITY_LEVELS = [
  { maxMinutes: 0, factor: 1.2, label: "sedentary" },
  { maxMinutes: WEEKLY_GUIDELINE_MINUTES - 1, factor: 1.375, label: "light" },
  { maxMinutes: 299, factor: 1.55, label: "moderate" },
  { maxMinutes: 449, factor: 1.725, label: "high" },
  { maxMinutes: Infinity, factor: 1.9, label: "veryHigh" },
]

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const round5 = (n) => Math.round(n / 5) * 5
const round10 = (n) => Math.round(n / 10) * 10
const round100 = (n) => Math.round(n / 100) * 100

/** `activityTime` is a Mongoose Map on a hydrated doc and a plain object once converted. */
const asPlain = (value) => (value instanceof Map ? Object.fromEntries(value) : value || {})

// ---------------------------------------------------------------- building blocks

const ageOf = (ageRange) => AGE_MIDPOINT[ageRange] ?? DEFAULT_AGE

/** Mirrors `weeklyMinutes` in the app: reduce over `activities`, looking up each one's time. */
function weeklyMinutes(activityTime, activities = []) {
  const times = asPlain(activityTime)
  return activities.reduce((sum, id) => {
    const t = times[id]
    return t ? sum + (t.perWeek || 0) * (t.minutes || 0) : sum
  }, 0)
}

function activityLevel(minutes) {
  return ACTIVITY_LEVELS.find((level) => minutes <= level.maxMinutes) ?? ACTIVITY_LEVELS[0]
}

/**
 * Mifflin-St Jeor. The sex term is +5 male / -161 female; with no `sex` we use -78, the
 * arithmetic midpoint of the two. That is a documented compromise, NOT a clinical constant,
 * and it can be off by roughly ±80 kcal/day — which is why it is reported as an assumption.
 */
function basalMetabolicRate({ weightKg, heightCm, ageRange, sex }) {
  if (!weightKg || !heightCm) return undefined
  const base = 10 * weightKg + 6.25 * heightCm - 5 * ageOf(ageRange)
  if (sex === "female") return base - 161
  if (sex === "male") return base + 5
  return base - 78
}

/** Byte-identical to `minHealthyWeightKg` in the app: a BMI of 18.5 for this height. */
function minHealthyWeightKg(heightCm) {
  if (!heightCm) return undefined
  const m = heightCm / 100
  return Math.ceil(18.5 * m * m * 2) / 2
}

/** Mirrors `hoursInBed` in the app, crossing midnight if needed. */
function hoursInBed(bedtime, wakeTime) {
  if (!bedtime || !wakeTime) return undefined
  const minutesOf = (t) => {
    const [h, m] = t.split(":").map(Number)
    return h * 60 + m
  }
  const diff = (minutesOf(wakeTime) - minutesOf(bedtime) + 1440) % 1440
  return Math.round((diff / 60) * 2) / 2
}

/**
 * Which way the plan is going. `targetKg` wins over `goal`, because the app lets someone
 * pick a target that contradicts the goal they chose.
 */
function directionOf({ goal, targetKg, weightKg }) {
  if (targetKg && weightKg) return Math.sign(targetKg - weightKg)
  if (goal === "lose") return -1
  if (goal === "strength") return 1
  return 0
}

const WEEK_SPLITS = {
  strength: ["strength", "strength", "strength", "mobility"],
  cut: ["strength", "cardio", "strength", "fatBurn"],
  gentle: ["mobility", "cardio", "mobility", "recovery"],
  balanced: ["strength", "cardio", "mobility", "cardio"],
}

function weekSplit({ goal, focusAreas = [] }) {
  if (goal === "strength") return WEEK_SPLITS.strength
  if (goal === "lose" || focusAreas.includes("weight")) return WEEK_SPLITS.cut
  if (
    (goal === "feelBetter" || goal === "notSure") &&
    (focusAreas.includes("stress") || focusAreas.includes("sleep"))
  ) {
    return WEEK_SPLITS.gentle
  }
  return WEEK_SPLITS.balanced
}

// ---------------------------------------------------------------- the engine

/**
 * Everything derivable from the profile alone. Anything the profile can't support comes
 * back as `null` and is named in `missing`, so the app can prompt for it instead of the
 * engine inventing a weight.
 */
function compute(rawProfile = {}, date) {
  const profile = rawProfile && rawProfile.toObject
    ? rawProfile.toObject({ flattenMaps: true })
    : rawProfile

  const { heightCm, weightKg, goal, pace, sleepGoal, bedtime, wakeTime } = profile
  const sex = profile.sex
  const conditions = (profile.conditions || []).filter((c) => c !== "none")

  const missing = []
  const notes = []
  const assumptions = []

  if (!heightCm) missing.push("heightCm")
  if (!weightKg) missing.push("weightKg")
  if (!profile.ageRange) missing.push("ageRange")
  if (!sex) missing.push("sex")
  if (!goal) missing.push("goal")
  if (!bedtime) missing.push("bedtime")
  if (!wakeTime) missing.push("wakeTime")

  if (!profile.ageRange) assumptions.push({ tx: "journey:assumedAge", options: { age: DEFAULT_AGE } })
  if (!sex && heightCm && weightKg) assumptions.push({ tx: "journey:assumedSexNeutralBmr" })
  if (profile.ageRange === "65+") assumptions.push({ tx: "journey:assumedOpenEndedAge" })

  // --- activity and energy
  const activities = profile.activities || []
  const minutes = weeklyMinutes(profile.activityTime, activities)
  const level = activityLevel(minutes)
  const bmrRaw = basalMetabolicRate({ weightKg, heightCm, ageRange: profile.ageRange, sex })
  const tdeeRaw = bmrRaw === undefined ? undefined : bmrRaw * level.factor

  const direction = directionOf({ goal, targetKg: profile.targetKg, weightKg })
  const paceKey = pace || "gentle"
  const paceDelta = (PACE_KG_PER_WEEK[paceKey] * KCAL_PER_KG) / 7

  let calorieTarget = null
  let deltaKcal = null
  let deficitCapped = false
  let floorApplied = false

  if (tdeeRaw !== undefined) {
    const cap = MAX_DEFICIT_FRACTION * tdeeRaw
    const applied = Math.min(paceDelta, cap)
    if (applied < paceDelta) deficitCapped = true

    let raw = tdeeRaw
    if (direction < 0) raw = tdeeRaw - applied
    else if (direction > 0) raw = tdeeRaw + Math.min(applied, MAX_SURPLUS_KCAL)

    const tdeeRounded = Math.round(tdeeRaw)
    calorieTarget = round10(raw)
    // Rounding the target to a tidy multiple of 10 must never push the change past the
    // caps above, so nudge it back toward maintenance if it just did.
    if (direction > 0) {
      const ceiling = Math.floor((tdeeRounded + MAX_SURPLUS_KCAL) / 10) * 10
      calorieTarget = Math.min(calorieTarget, ceiling)
    } else if (direction < 0) {
      const lowest = Math.ceil((tdeeRounded - cap) / 10) * 10
      calorieTarget = Math.max(calorieTarget, lowest)
    }

    const floor = KCAL_FLOOR[sex || "unknown"] ?? KCAL_FLOOR.unknown
    if (calorieTarget < floor) {
      calorieTarget = floor
      floorApplied = true
    }
    deltaKcal = calorieTarget - Math.round(tdeeRaw)

    if (deficitCapped) notes.push({ tx: "journey:deficitCapped" })
    if (floorApplied) notes.push({ tx: "journey:calorieFloor", options: { kcal: floor } })
  }

  // --- weight and timeline
  const minHealthy = minHealthyWeightKg(heightCm)
  const bmi = heightCm && weightKg
    ? Math.round((weightKg / Math.pow(heightCm / 100, 2)) * 10) / 10
    : null

  let effectiveTargetKg = profile.targetKg ?? null
  let targetAdjusted = false
  if (effectiveTargetKg !== null && minHealthy !== undefined && effectiveTargetKg < minHealthy) {
    effectiveTargetKg = minHealthy
    targetAdjusted = true
    notes.push({ tx: "journey:targetRaisedToHealthyMin", options: { kg: minHealthy } })
  }

  /** The guardrail layer acts on this; the engine only reports it. */
  const redFlagHint = bmi !== null && bmi < 18.5 && goal === "lose" ? "underweightLoseGoal" : null

  let weeksToTarget = null
  let etaDate = null
  if (weightKg && effectiveTargetKg !== null && effectiveTargetKg !== weightKg) {
    weeksToTarget = Math.max(
      1,
      Math.ceil(Math.abs(weightKg - effectiveTargetKg) / PACE_KG_PER_WEEK[paceKey]),
    )
    if (date) etaDate = addDays(date, weeksToTarget * 7)
  }

  // --- macros, off the calorie target; protein scaled to current bodyweight
  let macros = { proteinG: null, fatG: null, carbG: null, proteinPerKg: null, fatPct: null, macrosTight: false }
  if (calorieTarget !== null && weightKg) {
    const proteinPerKg = goal === "lose" ? 1.6 : goal === "strength" ? 1.8 : 1.4
    const proteinCapG = Math.round((0.35 * calorieTarget) / 4)
    const proteinG = Math.min(Math.round(proteinPerKg * weightKg), proteinCapG)

    const fatPct = direction < 0 ? 0.25 : 0.3
    const fatFloorG = Math.round(0.6 * weightKg)
    let fatG = Math.max(Math.round((calorieTarget * fatPct) / 9), fatFloorG)

    let carbG = Math.round((calorieTarget - proteinG * 4 - fatG * 9) / 4)
    if (carbG < 50) {
      // Shave fat before protein, but never below the essential-fat floor.
      const needed = (50 - carbG) * 4
      const shaveG = Math.min(Math.floor(needed / 9), Math.max(0, fatG - fatFloorG))
      fatG -= shaveG
      carbG = Math.round((calorieTarget - proteinG * 4 - fatG * 9) / 4)
    }
    const macrosTight = carbG < 50
    if (macrosTight) notes.push({ tx: "journey:macrosTight" })

    macros = { proteinG, fatG, carbG, proteinPerKg, fatPct, macrosTight }
  }

  // --- daily targets
  const waterMl = weightKg
    ? clamp(round100(WATER_ML_PER_KG * weightKg), WATER_MIN_ML, WATER_MAX_ML)
    : null
  const sleepTargetHours = SLEEP_GOAL_MIDPOINT[sleepGoal] ?? DEFAULT_SLEEP_HOURS
  const inBed = hoursInBed(bedtime, wakeTime)
  const sleepDebtHint = inBed !== undefined && inBed < sleepTargetHours - 0.5

  // --- weekly training shape
  const plannedPerWeek = activities.reduce((sum, id) => {
    const t = asPlain(profile.activityTime)[id]
    return t ? sum + (t.perWeek || 0) : sum
  }, 0)
  const sessionsPerWeek = plannedPerWeek ? clamp(plannedPerWeek, 2, 6) : 3
  const avgSessionMinutes = minutes
    ? clamp(round5(minutes / sessionsPerWeek), 20, 75)
    : 30
  const split = weekSplit({ goal, focusAreas: profile.focusAreas })
  const week = Array.from({ length: sessionsPerWeek }, (_, i) => ({
    slot: i + 1,
    kind: split[i % split.length],
    minutes: avgSessionMinutes,
  }))

  return {
    engineVersion: ENGINE_VERSION,
    date: date ?? null,
    inputs: {
      age: profile.ageRange ? ageOf(profile.ageRange) : null,
      ageRange: profile.ageRange ?? null,
      sex: sex ?? null,
      heightCm: heightCm ?? null,
      weightKg: weightKg ?? null,
      goal: goal ?? null,
      targetKg: profile.targetKg ?? null,
      effectiveTargetKg,
      pace: paceKey,
      conditions,
      diet: profile.diet ?? null,
      allergies: profile.allergies || [],
    },
    energy: {
      bmr: bmrRaw === undefined ? null : Math.round(bmrRaw),
      activityFactor: level.factor,
      activityLabel: level.label,
      weeklyMinutes: minutes,
      tdee: tdeeRaw === undefined ? null : Math.round(tdeeRaw),
      calorieTarget,
      deltaKcal,
      deficitCapped,
      floorApplied,
    },
    macros,
    targets: {
      waterMl,
      sleepHours: sleepTargetHours,
      hoursInBed: inBed ?? null,
      sleepDebtHint,
    },
    weight: {
      bmi,
      minHealthyWeightKg: minHealthy ?? null,
      targetAdjusted,
      weeksToTarget,
      etaDate,
      kgPerWeek: PACE_KG_PER_WEEK[paceKey],
    },
    training: { sessionsPerWeek, avgSessionMinutes, week },
    safety: { redFlagHint, notes, assumptions },
    missing,
  }
}

module.exports = {
  ENGINE_VERSION,
  AGE_MIDPOINT,
  DEFAULT_AGE,
  KCAL_PER_KG,
  PACE_KG_PER_WEEK,
  WEEKLY_GUIDELINE_MINUTES,
  MAX_DEFICIT_FRACTION,
  MAX_SURPLUS_KCAL,
  KCAL_FLOOR,
  SLEEP_GOAL_MIDPOINT,
  WATER_ML_PER_KG,
  ACTIVITY_LEVELS,
  compute,
  weeklyMinutes,
  basalMetabolicRate,
  minHealthyWeightKg,
  hoursInBed,
  ageOf,
  directionOf,
}
