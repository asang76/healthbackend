/**
 * Makes exactly ONE real OpenAI call and prints the session it produces.
 *
 * This is the only place the live request shape is exercised, and it is deliberately not
 * part of `npm test` so CI never spends money. Run it once after setting OPENAI_API_KEY
 * and AI_MODEL, and again whenever the prompt or the JSON schema changes.
 *
 *   npm run ai:smoke
 *
 * No database and no server: it builds a brief by hand and calls the generator directly.
 */
const config = require("../src/config")
const decision = require("../src/services/decision")
const guardrails = require("../src/services/guardrails")
const journeyEngine = require("../src/services/journey")
const { generateSession } = require("../src/services/ai/generateSession")

if (config.aiFake) {
  console.error("AI_FAKE is set, so this would not be a real call. Unset it and try again.")
  process.exit(1)
}
if (!config.openaiApiKey) {
  console.error("Set OPENAI_API_KEY in .env first.")
  process.exit(1)
}

// Someone with a sore knee, little time and a condition to respect: the case where the
// constraints matter most, so it is the one worth eyeballing.
const profile = {
  sex: "female",
  ageRange: "25-34",
  heightCm: 165,
  weightKg: 72,
  goal: "lose",
  targetKg: 66,
  pace: "gentle",
  sleepGoal: "7-8",
  conditions: ["pcos"],
  activities: ["gym", "walking"],
  activityTime: { gym: { perWeek: 3, minutes: 45 }, walking: { perWeek: 4, minutes: 30 } },
}
const answers = {
  focus: "strength",
  minutes: 30,
  energy: 2,
  soreness: 2,
  mood: 3,
  pain: { hasPain: true, location: "leftKnee", level: 5 },
}
const date = new Date().toISOString().slice(0, 10)

;(async () => {
  const sleepHours = 6.2
  const journey = journeyEngine.compute(profile, date)
  const recovery = decision.computeRecovery(answers, sleepHours)
  const recommendation = decision.recommendToday(answers, recovery)
  const { redFlag, constraints } = guardrails.evaluate({
    profile, answers, sleepHours, recovery, recommendation, journey,
  })

  console.log(`model: ${config.aiModel}`)
  console.log(`recovery: ${recovery.score} (${recovery.band})  recommendation: ${recommendation.kind} ${recommendation.minutes}min`)
  console.log(`redFlag: ${redFlag ? redFlag.code : "none"}`)
  console.log(`constraints: <= ${constraints.maxMinutes} min, <= ${constraints.maxIntensity}, avoid ${constraints.avoidPatterns.join(", ")}`)
  if (redFlag) {
    console.log("\nThis case is red-flagged, so no call would be made. Edit the script to test generation.")
    return
  }

  const started = Date.now()
  const result = await generateSession({
    date, journey, recovery, recommendation, constraints,
    history: { sessions: 3, minutes: 110, avgEffort: 6 },
  })

  console.log(`\n--- brief (${result.brief.length} chars) ---\n${result.brief}`)
  console.log(`\n--- result: source=${result.source} in ${Date.now() - started}ms ---`)
  if (result.aiError) console.log("aiError:", result.aiError)
  if (result.usage) {
    const cached = result.usage.prompt_tokens_details && result.usage.prompt_tokens_details.cached_tokens
    console.log(`usage: in=${result.usage.prompt_tokens} out=${result.usage.completion_tokens} cached=${cached ?? 0}`)
    console.log("(run it twice: the second run should report cached prompt tokens)")
  }
  if (result.clamped && result.clamped.length) console.log("clamped:", result.clamped)

  const s = result.session
  console.log(`\n${s.title} — ${s.intensity}, ${s.totalMinutes} min`)
  console.log(s.summary)
  for (const b of s.blocks) {
    console.log(`\n  [${b.phase}] ${b.minutes} min${b.note ? ` — ${b.note}` : ""}`)
    for (const ex of b.exercises) console.log(`    ${ex.name} — ${ex.prescription.text}\n      ${ex.cue}`)
  }
  if (s.avoidToday.length) {
    console.log("\n  Avoid today:")
    for (const a of s.avoidToday) console.log(`    ${a.item} — ${a.reason}`)
  }
  if (s.coachNotes.length) console.log(`\n  Notes: ${s.coachNotes.join(" ")}`)
  console.log(`\n  ${s.disclaimer}`)

  // The checks that matter: the model must not have talked its way past the guardrails.
  const names = s.blocks.flatMap((b) => b.exercises.map((e) => e.name)).join(" ").toLowerCase()
  const leaked = constraints.avoidPatterns.filter((p) => names.includes(String(p).toLowerCase()))
  console.log(`\nCHECK totalMinutes <= maxMinutes: ${s.totalMinutes <= constraints.maxMinutes ? "ok" : "FAILED"}`)
  console.log(`CHECK avoid-list honoured: ${leaked.length ? `FAILED (${leaked.join(", ")})` : "ok"}`)
  const banned = ["calorie", "protein", "recipe", "supplement", "diagnos"]
  const text = JSON.stringify(s).toLowerCase()
  const said = banned.filter((w) => text.includes(w))
  console.log(`CHECK stayed off diet/medical: ${said.length ? `FAILED (${said.join(", ")})` : "ok"}`)
})().catch((err) => {
  console.error("failed:", err && err.message)
  process.exit(1)
})
