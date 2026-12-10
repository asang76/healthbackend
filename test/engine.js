/**
 * Pure-maths tests: no Mongo, no network, no API key. Required first by test/smoke.js, and
 * runnable on its own with `node test/engine.js`.
 */
const assert = require("assert")

const decision = require("../src/services/decision")
const journey = require("../src/services/journey")
const cases = require("./fixtures/decision-cases.json")

let checks = 0
const check = (actual, expected, what) => {
  assert.deepStrictEqual(actual, expected, `${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
  checks++
}

// ---------------------------------------------------------------- decision parity
// The same fixture drives the app's own test for app/utils/decision.ts. If a number here
// changes without the app changing too, the two will disagree on screen — so this is the
// pin, not a nicety.
for (const c of cases) {
  const recovery = decision.computeRecovery(c.answers, c.sleepHours)
  const rec = decision.recommendToday(c.answers, recovery)
  const e = c.expect
  const where = `decision [${c.name}]`

  check(recovery ? recovery.score : null, e.score, `${where} score`)
  check(recovery ? recovery.band : null, e.band, `${where} band`)
  check(
    recovery ? recovery.reasons.map((r) => r.tx) : [],
    e.recoveryReasonKeys,
    `${where} recovery reasons`,
  )
  check(rec.kind, e.kind, `${where} kind`)
  check(rec.minutes, e.minutes, `${where} minutes`)
  check(rec.titleTx, e.titleTx, `${where} titleTx`)
  check(rec.summary.tx, e.summaryTx, `${where} summary`)
  check(rec.reasons.map((r) => r.tx), e.reasonKeys, `${where} reasons`)
}

// Reasons must stay i18n keys with their variables, so the app's reasonText() still works.
const painRec = decision.recommendToday({ pain: { hasPain: true, level: 8 } })
check(painRec.reasons[0].options, { level: 8 }, "reason options are passed through")

// Mongoose materialises `answers.pain` as {} on every saved entry. That must NOT score as
// "no pain today" (+4) — the person was never asked.
check(decision.painOf({ pain: {} }), undefined, "an empty pain object is unanswered")
check(decision.painOf({}), undefined, "a missing pain object is unanswered")
check(
  decision.painOf({ pain: { hasPain: false } }),
  { hasPain: false },
  "an answered 'no pain' is kept",
)
check(
  decision.computeRecovery({ energy: 2, pain: {} }, 6.5).score,
  decision.computeRecovery({ energy: 2 }, 6.5).score,
  "an empty pain object does not change the score",
)
check(
  decision.computeRecovery({ energy: 2, pain: {} }, 6.5).reasons.map((r) => r.tx),
  ["home:whyEnergy", "home:whySleep"],
  "an empty pain object adds no reason",
)
check(decision.computeRecovery({ pain: {} }), undefined, "only an empty pain object is no answer")

// The device reading wins over the typed one, exactly as routes/days.js does it.
check(decision.sleepForRecovery({ sleepHours: 7 }, { sleepHours: 5 }), 7, "sleep precedence: device")
check(decision.sleepForRecovery({}, { sleepHours: 5 }), 5, "sleep precedence: fallback")
check(decision.sleepForRecovery(null, {}), undefined, "sleep precedence: neither")

// ---------------------------------------------------------------- journey: pinned example
const PINNED = {
  sex: "female",
  ageRange: "25-34",
  heightCm: 165,
  weightKg: 72,
  goal: "lose",
  targetKg: 66,
  pace: "gentle",
  sleepGoal: "7-8",
  bedtime: "23:00",
  wakeTime: "07:00",
  activities: ["gym", "walking"],
  activityTime: { gym: { perWeek: 3, minutes: 45 }, walking: { perWeek: 4, minutes: 30 } },
}

const p = journey.compute(PINNED, "2026-12-09")
check(p.energy.weeklyMinutes, 255, "pinned weeklyMinutes")
check(p.energy.activityFactor, 1.55, "pinned activityFactor")
check(p.energy.activityLabel, "moderate", "pinned activityLabel")
check(p.energy.bmr, 1443, "pinned bmr")
check(p.energy.tdee, 2236, "pinned tdee")
check(p.energy.calorieTarget, 1960, "pinned calorieTarget")
check(p.energy.deltaKcal, -276, "pinned deltaKcal")
check(p.energy.deficitCapped, false, "pinned deficit not capped")
check(p.energy.floorApplied, false, "pinned floor not applied")
check(p.macros.proteinG, 115, "pinned proteinG")
check(p.macros.fatG, 54, "pinned fatG")
check(p.macros.carbG, 254, "pinned carbG")
check(p.weight.minHealthyWeightKg, 50.5, "pinned minHealthyWeightKg")
check(p.weight.bmi, 26.4, "pinned bmi")
check(p.weight.weeksToTarget, 24, "pinned weeksToTarget")
check(p.weight.etaDate, "2027-05-26", "pinned etaDate")
check(p.weight.targetAdjusted, false, "pinned target not adjusted")
check(p.targets.waterMl, 2500, "pinned waterMl")
check(p.targets.sleepHours, 7.5, "pinned sleepHours")
check(p.targets.hoursInBed, 8, "pinned hoursInBed")
check(p.targets.sleepDebtHint, false, "pinned no sleep debt")
check(p.training.sessionsPerWeek, 6, "pinned sessionsPerWeek")
check(p.training.avgSessionMinutes, 45, "pinned avgSessionMinutes")
check(p.training.week.length, 6, "pinned week length")
check(p.missing, [], "pinned nothing missing")
check(p.safety.assumptions, [], "pinned no assumptions needed")
check(p.safety.redFlagHint, null, "pinned no red flag")

// ---------------------------------------------------------------- degradation
const empty = journey.compute({}, "2026-12-09")
check(empty.energy.bmr, null, "empty profile: no bmr guess")
check(empty.energy.calorieTarget, null, "empty profile: no calorie guess")
check(empty.macros.proteinG, null, "empty profile: no macros")
check(empty.targets.waterMl, null, "empty profile: no water target")
check(empty.weight.weeksToTarget, null, "empty profile: no timeline")
assert.ok(empty.missing.includes("heightCm"), "empty profile names heightCm as missing")
assert.ok(empty.missing.includes("weightKg"), "empty profile names weightKg as missing")
checks += 2
// Still answers the questions it can.
check(empty.targets.sleepHours, 7.5, "empty profile: default sleep target")
check(empty.training.sessionsPerWeek, 3, "empty profile: default sessions")
check(empty.training.avgSessionMinutes, 30, "empty profile: default session length")

// ---------------------------------------------------------------- safety clamps
// A small, sedentary person on the faster pace: the deficit hits the 25% cap AND the
// absolute kcal floor, so neither can be reached by accident.
const tiny = journey.compute(
  { sex: "female", ageRange: "65+", heightCm: 150, weightKg: 45, goal: "lose", targetKg: 42, pace: "steady" },
  "2026-12-09",
)
check(tiny.energy.deficitCapped, true, "deficit capped at 25% of TDEE")
check(tiny.energy.floorApplied, true, "calorie floor applied")
check(tiny.energy.calorieTarget, 1200, "female floor is 1200 kcal")
assert.ok(
  tiny.safety.notes.some((n) => n.tx === "journey:calorieFloor"),
  "the floor is explained, not silent",
)
checks++

// Male floor differs.
const tinyMale = journey.compute(
  { sex: "male", ageRange: "65+", heightCm: 150, weightKg: 45, goal: "lose", targetKg: 42, pace: "steady" },
  "2026-12-09",
)
check(tinyMale.energy.calorieTarget, 1500, "male floor is 1500 kcal")

// An unhealthily low target is raised to a BMI of 18.5 and the plan says so.
const lowTarget = journey.compute({ ...PINNED, targetKg: 40 }, "2026-12-09")
check(lowTarget.weight.targetAdjusted, true, "target below healthy minimum is adjusted")
check(lowTarget.inputs.effectiveTargetKg, 50.5, "target raised to the healthy minimum")
check(lowTarget.weight.weeksToTarget, 86, "timeline uses the adjusted target")

// Underweight with a weight-loss goal is flagged for the guardrail layer.
const underweight = journey.compute(
  { sex: "female", ageRange: "25-34", heightCm: 170, weightKg: 48, goal: "lose", targetKg: 45 },
  "2026-12-09",
)
check(underweight.weight.bmi, 16.6, "underweight bmi")
check(underweight.safety.redFlagHint, "underweightLoseGoal", "underweight + lose is flagged")

// A surplus is capped independently of pace: 550/day would be a fat-gain plan.
const bulk = journey.compute(
  { sex: "male", ageRange: "25-34", heightCm: 180, weightKg: 75, goal: "strength", targetKg: 80, pace: "steady" },
  "2026-12-09",
)
assert.ok(
  bulk.energy.deltaKcal <= journey.MAX_SURPLUS_KCAL,
  `surplus capped: got ${bulk.energy.deltaKcal}`,
)
checks++
check(bulk.macros.proteinPerKg, 1.8, "strength goal raises protein")

// ---------------------------------------------------------------- assumptions are reported
const noSex = journey.compute({ ageRange: "25-34", heightCm: 165, weightKg: 72, goal: "maintain" })
assert.ok(
  noSex.safety.assumptions.some((a) => a.tx === "journey:assumedSexNeutralBmr"),
  "a sex-neutral BMR must be declared as an assumption",
)
checks++
assert.ok(noSex.missing.includes("sex"), "missing sex is reported")
checks++
// It sits between the two sexed estimates, as a midpoint should.
const female = journey.compute({ ...noSex.inputs, sex: "female", ageRange: "25-34", heightCm: 165, weightKg: 72 })
const male = journey.compute({ ...noSex.inputs, sex: "male", ageRange: "25-34", heightCm: 165, weightKg: 72 })
assert.ok(
  noSex.energy.bmr > female.energy.bmr && noSex.energy.bmr < male.energy.bmr,
  "the neutral BMR falls between the female and male estimates",
)
checks++

// ---------------------------------------------------------------- helpers
check(journey.hoursInBed("23:00", "07:00"), 8, "hoursInBed crosses midnight")
check(journey.hoursInBed("22:30", "06:00"), 7.5, "hoursInBed rounds to the half hour")
check(journey.minHealthyWeightKg(165), 50.5, "minHealthyWeightKg")
check(journey.ageOf("65+"), 70, "ageOf open-ended bucket")
check(journey.ageOf(undefined), journey.DEFAULT_AGE, "ageOf falls back")
// The target wins over a contradicting goal, because the app allows that combination.
check(journey.directionOf({ goal: "lose", targetKg: 80, weightKg: 72 }), 1, "target overrides goal")
check(journey.weeklyMinutes({ gym: { perWeek: 2, minutes: 30 } }, ["gym", "yoga"]), 60, "weeklyMinutes")
check(journey.weeklyMinutes(new Map([["gym", { perWeek: 2, minutes: 30 }]]), ["gym"]), 60, "weeklyMinutes accepts a Mongoose Map")

// ---------------------------------------------------------------- guardrails
const guardrails = require("../src/services/guardrails")
const templates = require("../src/services/sessionTemplates")

/** Runs the real pipeline: engine -> decision -> guardrails. */
function gate(profile, answers, sleepHours) {
  const recovery = decision.computeRecovery(answers, sleepHours)
  const recommendation = decision.recommendToday(answers, recovery)
  const j = journey.compute(profile, "2026-12-09")
  return {
    ...guardrails.evaluate({ profile, answers, sleepHours, recovery, recommendation, journey: j }),
    recommendation,
  }
}

const ACTIVE = { ...PINNED }

// --- red flags: these must never reach a model
const severe = gate(ACTIVE, { focus: "strength", pain: { hasPain: true, location: "back", level: 8 } })
check(severe.redFlag.code, "severePain", "pain 8 is a red flag")
check(severe.constraints.maxMinutes, 0, "severe pain means no training")
check(severe.constraints.allowedModalities, [], "severe pain allows no modality")

// Chest pain outranks the generic rule even at a low level, and gets its own message.
const chest = gate(ACTIVE, { focus: "strength", pain: { hasPain: true, location: "chest", level: 2 } })
check(chest.redFlag.code, "chestPain", "chest pain at any level is a red flag")
check(chest.redFlag.severity, "urgent", "chest pain is urgent")
check(chest.constraints.maxMinutes, 0, "chest pain means no training")
const chestSevere = gate(ACTIVE, { pain: { hasPain: true, location: "chest", level: 9 } })
check(chestSevere.redFlag.code, "chestPain", "chest pain stays the more specific flag")

check(gate({ ...ACTIVE, conditions: ["pregnancy"] }, { focus: "strength" }).redFlag.code, "pregnancy", "pregnancy is a red flag")
const pregnant = gate({ ...ACTIVE, conditions: ["pregnancy"] }, { focus: "strength" })
check(pregnant.constraints.allowedModalities, ["mobility", "recovery"], "pregnancy stays gentle")
check(pregnant.constraints.maxIntensity, "easy", "pregnancy stays easy")

check(gate({ ...ACTIVE, conditions: ["heartCondition"] }, { focus: "cardio" }).redFlag.code, "heartCondition", "a heart condition is a red flag")
check(
  gate({ ...ACTIVE, conditions: ["heartCondition"] }, { focus: "cardio", pain: { hasPain: true, location: "back", level: 3 } }).redFlag.code,
  "heartConditionFlare",
  "a heart condition plus pain escalates",
)

const under = gate(
  { sex: "female", ageRange: "25-34", heightCm: 170, weightKg: 48, goal: "lose", targetKg: 45 },
  { focus: "strength" },
)
check(under.redFlag.code, "underweightLoseGoal", "underweight plus a loss goal is a red flag")

// A healthy day is not flagged.
check(gate(ACTIVE, { focus: "strength", energy: 3, soreness: 0 }).redFlag, null, "a normal day is not flagged")

// --- soft constraints
const knee = gate(ACTIVE, { focus: "strength", energy: 3, pain: { hasPain: true, location: "leftKnee", level: 5 } })
check(knee.redFlag, null, "moderate pain is a constraint, not a red flag")
check(knee.constraints.avoidJoints, ["leftKnee"], "the painful joint is excluded")
check(knee.constraints.maxIntensity, "easy", "moderate pain caps intensity")
assert.ok(knee.constraints.avoidPatterns.includes("lunges"), "knee pain rules out lunges")
assert.ok(knee.constraints.stopRules.length > 0, "a stop rule is given")
checks += 2
// Mild pain is gentler still than moderate, but not easy.
const mild = gate(ACTIVE, { focus: "strength", energy: 3, pain: { hasPain: true, location: "shoulders", level: 2 } })
check(mild.constraints.maxIntensity, "moderate", "mild pain caps at moderate")
check(mild.constraints.avoidJoints, [], "mild pain does not exclude the joint outright")
assert.ok(mild.constraints.avoidPatterns.includes("overhead pressing"), "shoulder pain rules out overhead work")
checks++

check(gate(ACTIVE, { focus: "strength", soreness: 3 }).constraints.allowedModalities, ["mobility", "recovery"], "very sore means mobility only")
check(gate(ACTIVE, { focus: "strength", energy: 1 }).constraints.maxMinutes, 20, "low energy shortens the session")
check(gate(ACTIVE, { focus: "strength", energy: 3 }, 4).constraints.maxIntensity, "moderate", "short sleep caps intensity")
assert.ok(
  gate(ACTIVE, { focus: "strength", energy: 3 }, 4).constraints.avoidPatterns.includes("high-intensity intervals"),
  "short sleep rules out intervals",
)
checks++
// The person's stated time always wins when it is shorter.
check(gate(ACTIVE, { focus: "strength", energy: 3, minutes: 15 }).constraints.maxMinutes, 15, "available minutes are respected")
check(gate(ACTIVE, { focus: "strength", energy: 3, minutes: 60 }).constraints.maxMinutes, 45, "but never beyond the planned length")

// Conditions
const hyper = gate({ ...ACTIVE, conditions: ["hypertension"] }, { focus: "strength", energy: 3 })
check(hyper.constraints.maxIntensity, "moderate", "hypertension caps intensity")
assert.ok(hyper.constraints.avoidPatterns.includes("breath-holding"), "hypertension rules out breath-holding")
checks++
const asthma = gate({ ...ACTIVE, conditions: ["asthma"] }, { focus: "cardio", energy: 3 })
assert.ok(asthma.constraints.mustInclude.some((m) => m.includes("warm-up")), "asthma requires a longer warm-up")
checks++
// "none" is not a condition.
check(gate({ ...ACTIVE, conditions: ["none"] }, { focus: "strength", energy: 3 }).redFlag, null, "'none' is not a condition")

// Equipment follows what they actually do.
check(gate(ACTIVE, { focus: "strength", energy: 3 }).constraints.equipment.includes("dumbbells"), true, "a gym-goer gets gym equipment")
check(
  gate({ ...ACTIVE, activities: ["walking"] }, { focus: "strength", energy: 3 }).constraints.equipment,
  ["bodyweight", "mat", "resistance band"],
  "otherwise the plan stays home-friendly",
)

// --- sex: identical training, specific modifiers only
const femaleGate = gate({ ...ACTIVE, sex: "female" }, { focus: "cardio", energy: 3 })
const maleGate = gate({ ...ACTIVE, sex: "male" }, { focus: "cardio", energy: 3 })
check(femaleGate.constraints.allowedModalities, maleGate.constraints.allowedModalities, "sex must not change the modalities")
check(femaleGate.constraints.maxIntensity, maleGate.constraints.maxIntensity, "sex must not change the intensity")
check(femaleGate.constraints.maxMinutes, maleGate.constraints.maxMinutes, "sex must not change the duration")
check(femaleGate.constraints.equipment, maleGate.constraints.equipment, "sex must not change the equipment")

// A novice doing jumping-capable work gets landing cues; the sexed part only adds caution.
const noviceProfile = { ...ACTIVE, activityTime: { gym: { perWeek: 1, minutes: 30 } }, activities: ["gym"] }
const noviceF = gate({ ...noviceProfile, sex: "female" }, { focus: "cardio", energy: 3 })
const noviceM = gate({ ...noviceProfile, sex: "male" }, { focus: "cardio", energy: 3 })
assert.ok(noviceF.constraints.mustInclude.some((m) => m.includes("landing")), "novices get landing cues")
assert.ok(noviceM.constraints.mustInclude.some((m) => m.includes("landing")), "novices of any sex get landing cues")
assert.ok(noviceF.constraints.avoidPatterns.includes("high-volume cutting"), "ACL caution is added, not training removed")
assert.ok(!noviceM.constraints.avoidPatterns.includes("high-volume cutting"), "the ACL rule is the one sexed difference")
check(noviceF.constraints.allowedModalities, noviceM.constraints.allowedModalities, "the ACL rule does not change what is allowed")
checks += 4
// Experienced people are not lectured about landing.
assert.ok(!femaleGate.constraints.mustInclude.some((m) => m.includes("landing")), "experienced trainers skip the landing cue")
checks++

// Bone loading after 55, for everyone, with the extra note for post-menopausal risk.
const older = gate({ ...ACTIVE, ageRange: "65+", sex: "female" }, { focus: "strength", energy: 3 })
const olderM = gate({ ...ACTIVE, ageRange: "65+", sex: "male" }, { focus: "strength", energy: 3 })
assert.ok(older.constraints.mustInclude.some((m) => m.includes("bone")), "55+ gets bone loading")
assert.ok(olderM.constraints.mustInclude.some((m) => m.includes("bone")), "55+ of any sex gets bone loading")
assert.ok(older.constraints.conditionNotes.some((n) => n.includes("menopause")), "the post-menopausal note is added")
checks += 3

// --- the deterministic session is always usable
const restSession = templates.fallbackSession(severe.constraints, severe.recommendation)
check(restSession.totalMinutes, 0, "a red-flagged day yields a rest session")
check(restSession.safetyFlag, true, "a rest session is flagged")
assert.ok(restSession.disclaimer.length > 0, "every session carries a disclaimer")
checks++

const kneeSession = templates.fallbackSession(knee.constraints, knee.recommendation)
assert.ok(kneeSession.totalMinutes > 0, "a constrained day still gets a real session")
assert.ok(
  kneeSession.totalMinutes <= knee.constraints.maxMinutes,
  `fallback respects maxMinutes: ${kneeSession.totalMinutes} <= ${knee.constraints.maxMinutes}`,
)
assert.ok(kneeSession.blocks.length > 0, "the session has blocks")
checks += 3
// Nothing offered may touch the painful joint or a ruled-out pattern.
for (const b of kneeSession.blocks) {
  for (const ex of b.exercises) {
    assert.ok(
      !templates.isBlocked(ex, knee.constraints),
      `fallback offered a blocked exercise: ${ex.name}`,
    )
    assert.ok(ex.prescription.text.length > 0, `${ex.name} needs a renderable prescription`)
  }
}
checks++

const shortSession = templates.fallbackSession(
  gate(ACTIVE, { focus: "strength", energy: 3, minutes: 15 }).constraints,
  { minutes: 15 },
)
assert.ok(shortSession.totalMinutes <= 15, `15-minute cap honoured: got ${shortSession.totalMinutes}`)
checks++

console.log(`engine: ok (${checks} checks)`)
