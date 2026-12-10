/**
 * Safety gate. Runs BEFORE anything else and decides two things:
 *
 *   redFlag     — today is not a day for generated training. A deterministic session is
 *                 returned and the model is never called, so a red-flagged day costs
 *                 nothing and cannot be talked round by a language model.
 *   constraints — hard limits the model may not exceed. They are enforced twice: once in
 *                 the prompt, and again by clamping whatever comes back.
 *
 * Self-reported and unverified, like everything a person types into an app. The rules are
 * deliberately conservative: a false "rest today" costs one session, the opposite can cost
 * much more.
 *
 * NOTE ON SEX: training itself never branches on it. Progressive overload, compound
 * movements and resistance work apply the same way to everyone, and "light weights and
 * cardio for women" is both unsupported and exactly what a language model will produce if
 * handed a demographic. So `sex` reaches the BMR equation in journey.js and nothing else;
 * the few genuinely sex-linked adjustments (non-contact ACL risk, post-menopausal bone
 * loading) are converted into named constraints here, the same way pain becomes an
 * avoid-list. Two profiles differing only in `sex` must come out with identical
 * `allowedModalities`, `maxIntensity` and `maxMinutes` — test/engine.js pins that.
 */

const { WEEKLY_GUIDELINE_MINUTES, weeklyMinutes } = require("./journey")
const { painOf } = require("./decision")

const CONSTRAINTS_VERSION = "constraints-1"

const INTENSITY_ORDER = ["easy", "moderate", "hard"]
/** Only ever tightens: returns whichever of the two is the gentler. */
const tighten = (current, candidate) =>
  INTENSITY_ORDER[Math.min(INTENSITY_ORDER.indexOf(current), INTENSITY_ORDER.indexOf(candidate))]

/**
 * Pain location -> what to keep away from. Static data on purpose: the exclusions are the
 * safety-critical part, so they are decided here and not by a model. Keyed by the app's
 * closed `PainLocationId` union (see src/constants.js).
 */
const AVOID_MAP = {
  head: { joints: [], patterns: ["inverted positions", "high-intensity intervals", "breath-holding"] },
  neck: { joints: ["neck"], patterns: ["overhead pressing", "bridging on the head", "sit-ups", "inverted positions"] },
  shoulders: { joints: ["shoulders"], patterns: ["overhead pressing", "behind-the-neck movements", "dips", "pressing"] },
  chest: { joints: ["chest"], patterns: ["pressing", "high-intensity intervals"] },
  abdomen: { joints: ["abdomen"], patterns: ["sit-ups", "spinal flexion", "twisting", "bracing under load"] },
  back: { joints: ["back"], patterns: ["spinal flexion under load", "deadlifts", "sit-ups", "twisting under load", "spinal flexion"] },
  hips: { joints: ["hips"], patterns: ["deep knee flexion", "lunges", "hip flexion", "high-impact jumping"] },
  rightArm: { joints: ["rightArm", "shoulders"], patterns: ["pressing", "pulling", "overhead pressing"] },
  leftArm: { joints: ["leftArm", "shoulders"], patterns: ["pressing", "pulling", "overhead pressing"] },
  rightThigh: { joints: ["rightThigh"], patterns: ["lunges", "running", "deep knee flexion"] },
  leftThigh: { joints: ["leftThigh"], patterns: ["lunges", "running", "deep knee flexion"] },
  rightKnee: { joints: ["rightKnee"], patterns: ["deep knee flexion", "jumping", "lunges", "running", "stairs", "loaded squats"] },
  leftKnee: { joints: ["leftKnee"], patterns: ["deep knee flexion", "jumping", "lunges", "running", "stairs", "loaded squats"] },
  ankleFoot: { joints: ["ankleFoot"], patterns: ["jumping", "running", "high-impact jumping", "stairs"] },
}

const GYM_EQUIPMENT = ["bodyweight", "mat", "dumbbells", "barbell", "machines", "bench"]
const HOME_EQUIPMENT = ["bodyweight", "mat", "resistance band"]

/** Things the model must never write about; the plan computes these itself. */
const DISALLOWED = [
  "diet", "recipes", "foods", "calories", "macros",
  "supplements", "medication", "fasting", "diagnosis",
]

const uniq = (list) => [...new Set(list)]

/**
 * @returns {{redFlag: object|null, constraints: object}}
 */
function evaluate({ profile = {}, answers = {}, sleepHours, recovery, recommendation = {}, journey } = {}) {
  const pain = painOf(answers)
  const conditions = new Set((profile.conditions || []).filter((c) => c !== "none"))
  const healthNotes = profile.healthNotes || []
  const band = recovery && recovery.band
  const painLevel = (pain && pain.level) ?? 0
  const hasPain = !!(pain && pain.hasPain)

  // ---------------------------------------------------------------- red flags
  // Checked most-specific first: chest pain outranks "pain >= 7" because it needs its own
  // message, not a generic one about resting.
  const redFlag = (() => {
    if (hasPain && pain.location === "chest") {
      return {
        code: "chestPain",
        severity: "urgent",
        tx: "plan:flagChestPain",
        message:
          "You reported chest pain. Don't train today, and please get this checked by a " +
          "healthcare professional — urgently if it is severe, spreading, or comes with " +
          "breathlessness, sweating or nausea.",
      }
    }
    if (hasPain && painLevel >= 7) {
      return {
        code: "severePain",
        severity: "rest",
        tx: "home:whyPainRest",
        options: { level: painLevel },
        message:
          `Pain at ${painLevel} out of 10 is a sign to stop and rest. If it's sharp, ` +
          "sudden or doesn't settle, talk to a healthcare professional.",
      }
    }
    if (conditions.has("heartCondition") && (hasPain || band === "low")) {
      return {
        code: "heartConditionFlare",
        severity: "rest",
        tx: "plan:flagHeartFlare",
        message:
          "With a heart condition, a day when you're sore, in pain or poorly recovered is " +
          "a day to rest. Please check with your doctor before training again.",
      }
    }
    if (conditions.has("heartCondition")) {
      return {
        code: "heartCondition",
        severity: "light",
        tx: "plan:flagHeartCondition",
        message:
          "You've told us about a heart condition, so this stays gentle. Please make sure " +
          "your doctor has cleared you for exercise, and stop if you feel chest " +
          "discomfort, unusual breathlessness or dizziness.",
      }
    }
    if (conditions.has("pregnancy")) {
      return {
        code: "pregnancy",
        severity: "light",
        tx: "plan:flagPregnancy",
        message:
          "During pregnancy your plan stays with gentle walking and mobility, and should " +
          "be guided by your midwife or doctor rather than an app.",
      }
    }
    if (journey && journey.safety && journey.safety.redFlagHint === "underweightLoseGoal") {
      return {
        code: "underweightLoseGoal",
        severity: "light",
        tx: "plan:flagUnderweight",
        message:
          "Your weight is already below the healthy range for your height, so there's no " +
          "calorie deficit in this plan and today stays gentle. Please talk to a doctor or " +
          "dietitian before trying to lose more.",
      }
    }
    return null
  })()

  // ---------------------------------------------------------------- soft constraints
  const kind = recommendation.kind || "focus"
  let maxMinutes = recommendation.minutes ?? 20
  let maxIntensity = "hard"
  let allowedModalities =
    kind === "rest"
      ? []
      : kind === "light"
        ? ["mobility", "recovery"]
        : uniq([recommendation.modality || "strength", "mobility"])

  if (kind === "light") {
    maxMinutes = Math.min(maxMinutes, 20)
    maxIntensity = tighten(maxIntensity, "easy")
  }

  const avoidJoints = []
  const avoidPatterns = []
  const avoidEquipment = []
  const mustInclude = []
  const conditionNotes = []
  const stopRules = []

  // The person told us how long they actually have. The app's own decision.ts ignores
  // this; we don't, so a 45-minute session is never offered to someone with 15 minutes.
  if (answers.minutes) maxMinutes = Math.min(maxMinutes, answers.minutes)

  // --- what hurts
  if (hasPain && pain.location && AVOID_MAP[pain.location]) {
    const { joints, patterns } = AVOID_MAP[pain.location]
    avoidPatterns.push(...patterns)
    if (painLevel >= 4) {
      avoidJoints.push(...joints)
      maxIntensity = tighten(maxIntensity, "easy")
    } else {
      maxIntensity = tighten(maxIntensity, "moderate")
    }
    stopRules.push(
      `Stop if the pain rises above ${Math.min(painLevel + 1, 10)} out of 10 or turns sharp.`,
    )
  }

  // --- how recovered
  if (answers.soreness === 3) {
    allowedModalities = ["mobility", "recovery"]
    maxIntensity = tighten(maxIntensity, "easy")
  }
  if (answers.energy === 1) {
    maxMinutes = Math.min(maxMinutes, 20)
    maxIntensity = tighten(maxIntensity, "easy")
  }
  if (band === "low") maxIntensity = tighten(maxIntensity, "easy")

  if (sleepHours !== undefined && sleepHours < 5) {
    maxIntensity = tighten(maxIntensity, "moderate")
    avoidPatterns.push("high-intensity intervals", "heavy max-effort lifting")
    conditionNotes.push("You slept little, so today is about turning up, not pushing hard.")
  }
  if (sleepHours !== undefined && sleepHours < 3) {
    maxIntensity = tighten(maxIntensity, "easy")
    maxMinutes = Math.min(maxMinutes, 20)
  }

  // --- declared conditions. Self-reported, so advice stays general and defers to a clinician.
  if (conditions.has("diabetes")) {
    avoidPatterns.push("fasted high-intensity intervals")
    conditionNotes.push(
      "Have something to eat if you haven't in the last 2-3 hours, and keep fast-acting " +
        "carbohydrate within reach.",
    )
  }
  if (conditions.has("hypertension")) {
    maxIntensity = tighten(maxIntensity, "moderate")
    avoidPatterns.push("breath-holding", "Valsalva straining", "inverted positions", "isometric holds over 30 s")
    conditionNotes.push("Breathe out through the effort rather than holding your breath.")
  }
  if (conditions.has("asthma")) {
    mustInclude.push("a gradual warm-up of at least 8 minutes")
    avoidPatterns.push("sustained maximal intervals")
    conditionNotes.push("Keep your inhaler to hand.")
  }
  if (conditions.has("pcos")) {
    conditionNotes.push("Resistance training is particularly helpful with PCOS; no restrictions.")
  }
  if (conditions.has("thyroid")) {
    conditionNotes.push("Energy can swing day to day with a thyroid condition; go by how today feels.")
  }
  if (healthNotes.includes("joints")) avoidPatterns.push("high-impact jumping")

  // --- equipment
  const activities = profile.activities || []
  const equipment = activities.includes("gym") ? GYM_EQUIPMENT : HOME_EQUIPMENT

  // --- training history, and the two genuinely sex-linked adjustments
  const trainedMinutes = weeklyMinutes(profile.activityTime, activities)
  const novice = trainedMinutes < WEEKLY_GUIDELINE_MINUTES
  const jumpingPossible = allowedModalities.some((m) => m === "cardio" || m === "fatBurn")
  const older = profile.ageRange === "55-64" || profile.ageRange === "65+"

  if (novice && jumpingPossible) {
    mustInclude.push("landing mechanics cues before any jumping or hopping")
    avoidPatterns.push("repeated max-height jumping")
    // Non-contact ACL injury rates are markedly higher in women, and the mechanism is
    // landing and cutting. This adds caution; it never removes training.
    if (profile.sex === "female") {
      avoidPatterns.push("high-volume cutting", "high-volume jumping")
    }
  }
  if (older) {
    mustInclude.push("weight-bearing or resistance work for bone strength")
    if (profile.sex === "female") {
      conditionNotes.push(
        "Bone loading matters more after menopause, so the resistance work in this plan is " +
          "the part worth protecting.",
      )
    }
  }

  // A red flag overrides the lot.
  if (redFlag) {
    if (redFlag.severity === "rest" || redFlag.severity === "urgent") {
      maxMinutes = 0
      allowedModalities = []
      maxIntensity = "easy"
    } else if (redFlag.severity === "light") {
      maxMinutes = Math.min(maxMinutes || 20, 20)
      allowedModalities = ["mobility", "recovery"]
      maxIntensity = "easy"
    }
    conditionNotes.unshift(redFlag.message)
  }

  return {
    redFlag,
    constraints: {
      version: CONSTRAINTS_VERSION,
      maxMinutes,
      maxIntensity,
      allowedModalities,
      avoidJoints: uniq(avoidJoints),
      avoidPatterns: uniq(avoidPatterns),
      avoidEquipment: uniq(avoidEquipment),
      equipment,
      mustInclude: uniq(mustInclude),
      conditionNotes: uniq(conditionNotes),
      stopRules: uniq(stopRules),
      disallowed: DISALLOWED,
    },
  }
}

module.exports = { CONSTRAINTS_VERSION, AVOID_MAP, DISALLOWED, evaluate, tighten }
