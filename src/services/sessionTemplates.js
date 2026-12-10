/**
 * Deterministic sessions, in the exact shape the AI returns.
 *
 * This is the safety net that makes the feature honest: it is used for every red-flagged
 * day (so those never reach a model at all) and for every AI failure, refusal, bad parse
 * or over-long plan. The app therefore has ONE renderer and always has a real session to
 * show — there is no spinner-forever state and no empty plan.
 */

const DISCLAIMER =
  "General fitness guidance, not medical advice. Move only as far as feels comfortable, " +
  "stop if anything is sharp or sudden, and speak to a healthcare professional if pain " +
  "doesn't settle."

/** Keep exercise names and cues renderable verbatim in a mobile row. */
const reps = (sets, count, { perSide = false, rest = 45 } = {}) => ({
  kind: "reps",
  sets,
  reps: count,
  seconds: 0,
  perSide,
  restSeconds: rest,
  text: `${sets} × ${count}${perSide ? " each side" : ""}${rest ? `, ${rest} s rest` : ""}`,
})

const hold = (sets, seconds, { perSide = false, rest = 20 } = {}) => ({
  kind: "duration",
  sets,
  reps: 0,
  seconds,
  perSide,
  restSeconds: rest,
  text: `${sets} × ${seconds} s${perSide ? " each side" : ""}`,
})

/**
 * A small bodyweight bank. `targets` are the joints involved and `patterns` the movement
 * patterns, so both can be filtered against the guardrail avoid-lists before anything is
 * offered. Nothing here needs equipment beyond a mat.
 */
const BANK = {
  warmup: [
    { name: "Slow shoulder rolls", targets: ["shoulders", "neck"], patterns: [], prescription: reps(1, 10), cue: "Keep the movement smooth and unhurried.", regression: "Do half as many." },
    { name: "Standing marches", targets: ["hips"], patterns: ["hip flexion"], prescription: hold(1, 45), cue: "Lift each knee to a comfortable height.", regression: "Hold a wall for balance." },
    { name: "Gentle cat-cow", targets: ["back"], patterns: ["spinal flexion"], prescription: reps(1, 8), cue: "Let your breath lead the movement.", regression: "Reduce how far you move." },
    { name: "Ankle circles", targets: ["ankleFoot"], patterns: [], prescription: reps(1, 10, { perSide: true }), cue: "Draw slow circles with your toes.", regression: "Sit down to do them." },
  ],
  mobility: [
    { name: "Seated hamstring reach", targets: ["rightThigh", "leftThigh", "back"], patterns: ["spinal flexion"], prescription: hold(2, 30, { perSide: true }), cue: "Reach only to a mild stretch, never pain.", regression: "Bend the knee slightly." },
    { name: "Hip flexor lunge stretch", targets: ["hips", "rightThigh", "leftThigh"], patterns: ["lunges", "deep knee flexion"], prescription: hold(2, 30, { perSide: true }), cue: "Stand tall and tuck your tailbone under.", regression: "Kneel on a cushion." },
    { name: "Thoracic twist", targets: ["back", "shoulders"], patterns: ["twisting"], prescription: reps(2, 8, { perSide: true, rest: 0 }), cue: "Turn from the ribs, not the neck.", regression: "Make the turn smaller." },
    { name: "Doorway chest stretch", targets: ["chest", "shoulders"], patterns: [], prescription: hold(2, 30, { perSide: true }), cue: "Keep your ribs down as you lean.", regression: "Lower your arm height." },
    { name: "Calf stretch at a wall", targets: ["ankleFoot"], patterns: [], prescription: hold(2, 30, { perSide: true }), cue: "Keep the back heel on the floor.", regression: "Step in closer." },
  ],
  recovery: [
    { name: "Box breathing", targets: [], patterns: [], prescription: hold(4, 40), cue: "In for four, hold four, out for four, hold four.", regression: "Shorten each count to three." },
    { name: "Legs-up-the-wall rest", targets: ["hips"], patterns: [], prescription: hold(1, 120), cue: "Let your legs be completely heavy.", regression: "Rest your calves on a chair." },
    { name: "Slow neck release", targets: ["neck"], patterns: [], prescription: hold(2, 30, { perSide: true }), cue: "Let the weight of your head do the work.", regression: "Support your head with a hand." },
  ],
  strength: [
    { name: "Bodyweight squat to a chair", targets: ["rightKnee", "leftKnee", "hips"], patterns: ["deep knee flexion", "loaded squats"], prescription: reps(3, 10, { rest: 60 }), cue: "Sit back as if reaching for the seat.", regression: "Touch the seat and stand straight back up." },
    { name: "Incline push-up", targets: ["shoulders", "chest"], patterns: ["pressing"], prescription: reps(3, 8, { rest: 60 }), cue: "Keep a straight line from head to heels.", regression: "Raise the surface higher." },
    { name: "Glute bridge", targets: ["hips", "back"], patterns: ["hip extension"], prescription: reps(3, 12, { rest: 45 }), cue: "Press through your heels and squeeze at the top.", regression: "Hold the top for two seconds instead." },
    { name: "Split squat", targets: ["rightKnee", "leftKnee", "hips"], patterns: ["lunges", "deep knee flexion"], prescription: reps(3, 8, { perSide: true, rest: 60 }), cue: "Drop straight down, front knee over the laces.", regression: "Hold a wall and shorten the range." },
    { name: "Bird dog", targets: ["back"], patterns: [], prescription: reps(3, 8, { perSide: true, rest: 30 }), cue: "Move slowly and keep your hips level.", regression: "Extend only the arm." },
    { name: "Wall sit", targets: ["rightKnee", "leftKnee"], patterns: ["deep knee flexion", "isometric holds"], prescription: hold(3, 30, { rest: 45 }), cue: "Slide down only as far as stays comfortable.", regression: "Sit higher up the wall." },
  ],
  cardio: [
    { name: "Brisk walk", targets: ["ankleFoot", "hips"], patterns: [], prescription: hold(1, 900, { rest: 0 }), cue: "A pace where you can talk but not sing.", regression: "Walk slower and stop whenever you need." },
    { name: "Marching on the spot", targets: ["hips"], patterns: ["hip flexion"], prescription: hold(3, 120, { rest: 30 }), cue: "Keep your chest tall and arms swinging.", regression: "Reduce the knee height." },
    { name: "Step-ups on a low step", targets: ["rightKnee", "leftKnee", "hips"], patterns: ["deep knee flexion", "stairs"], prescription: hold(3, 90, { rest: 45 }), cue: "Place your whole foot on the step.", regression: "Use a lower step." },
    { name: "Shadow boxing", targets: ["shoulders"], patterns: ["pressing"], prescription: hold(3, 60, { rest: 45 }), cue: "Stay light on your feet and breathe out on each punch.", regression: "Drop your hands between rounds." },
  ],
  fatBurn: [
    { name: "Walk-jog intervals", targets: ["ankleFoot", "rightKnee", "leftKnee"], patterns: ["running", "high-intensity intervals"], prescription: hold(6, 60, { rest: 60 }), cue: "Pick up the pace, then walk until your breath settles.", regression: "Make every interval a brisk walk." },
    { name: "Squat to stand pulses", targets: ["rightKnee", "leftKnee", "hips"], patterns: ["deep knee flexion", "loaded squats"], prescription: hold(4, 40, { rest: 40 }), cue: "Keep moving at a pace you can sustain.", regression: "Slow the tempo right down." },
    { name: "Step-back lunges", targets: ["rightKnee", "leftKnee", "hips"], patterns: ["lunges", "deep knee flexion"], prescription: reps(3, 10, { perSide: true, rest: 45 }), cue: "Step back softly and stand tall between reps.", regression: "Shorten the step." },
    { name: "Fast feet on the spot", targets: ["ankleFoot"], patterns: ["jumping", "high-impact jumping", "high-intensity intervals"], prescription: hold(4, 30, { rest: 45 }), cue: "Small, quick steps, staying light.", regression: "March quickly instead." },
  ],
}

/** True when an exercise clashes with anything the guardrails ruled out. */
function isBlocked(exercise, constraints = {}) {
  const joints = constraints.avoidJoints || []
  const patterns = constraints.avoidPatterns || []
  if (exercise.targets.some((t) => joints.includes(t))) return true
  const haystack = `${exercise.name} ${exercise.patterns.join(" ")}`.toLowerCase()
  return patterns.some((p) => {
    const needle = String(p).toLowerCase()
    return exercise.patterns.some((ep) => ep.toLowerCase() === needle) || haystack.includes(needle)
  })
}

const pick = (group, constraints, limit) =>
  BANK[group].filter((e) => !isBlocked(e, constraints)).slice(0, limit)

const block = (phase, minutes, exercises, note = "") => ({ phase, minutes, note, exercises })

const base = (over = {}) => ({
  title: "Today's session",
  summary: "",
  intensity: "easy",
  totalMinutes: 0,
  blocks: [],
  avoidToday: [],
  coachNotes: [],
  disclaimer: DISCLAIMER,
  safetyFlag: false,
  ...over,
})

// ---------------------------------------------------------------- red-flag templates

/** No training at all. Used for severe pain, chest pain and a heart-condition flare. */
const fullRest = (reason) =>
  base({
    title: "Rest and recover",
    summary: "No training today. Let your body settle.",
    intensity: "easy",
    totalMinutes: 0,
    blocks: [],
    avoidToday: [{ item: "All training, including light cardio", reason }],
    coachNotes: [reason],
    safetyFlag: true,
  })

const gentleWalkAndBreathing = (note) =>
  base({
    title: "Gentle walk and breathing",
    summary: "Something easy and short, nothing that raises your effort.",
    totalMinutes: 15,
    blocks: [
      block("warmup", 3, pick("warmup", {}, 2)),
      block("main", 9, [BANK.cardio[0]], "Keep it conversational the whole way."),
      block("cooldown", 3, [BANK.recovery[0]]),
    ],
    avoidToday: [
      { item: "Anything strenuous, and any held strain", reason: note },
    ],
    coachNotes: [note],
    safetyFlag: true,
  })

const lightMobility = (minutes, note, constraints = {}) =>
  base({
    title: "Gentle mobility and recovery",
    summary: "A lighter day to help you bounce back.",
    totalMinutes: minutes,
    blocks: [
      block("warmup", Math.max(3, Math.round(minutes * 0.2)), pick("warmup", constraints, 2)),
      block("main", Math.round(minutes * 0.55), pick("mobility", constraints, 3)),
      block("cooldown", Math.max(3, Math.round(minutes * 0.25)), pick("recovery", constraints, 2)),
    ],
    avoidToday: (constraints.avoidPatterns || []).slice(0, 4).map((item) => ({
      item,
      reason: note || "Ruled out by what you reported today.",
    })),
    coachNotes: note ? [note] : [],
    safetyFlag: !!note,
  })

// ---------------------------------------------------------------- the general fallback

/**
 * A real, usable session built from the bank inside the guardrail constraints. This is
 * what the app gets whenever the model could not be used, so it has to stand on its own.
 */
function fallbackSession(constraints = {}, recommendation = {}) {
  const minutes = constraints.maxMinutes ?? recommendation.minutes ?? 20
  if (minutes <= 0) {
    return fullRest("You reported something today that means rest is the safer choice.")
  }

  const allowed = constraints.allowedModalities || ["mobility"]
  const modality = ["strength", "cardio", "fatBurn"].find((m) => allowed.includes(m))
  if (!modality) return lightMobility(minutes, "", constraints)

  const warmMin = Math.max(4, Math.round(minutes * 0.2))
  const coolMin = Math.max(3, Math.round(minutes * 0.15))
  const mainMin = Math.max(5, minutes - warmMin - coolMin)

  const main = pick(modality, constraints, 4)
  // Everything in this modality was ruled out, so drop to mobility rather than invent.
  if (!main.length) return lightMobility(minutes, "", constraints)

  const TITLES = {
    strength: "Full-body strength",
    cardio: "Steady cardio",
    fatBurn: "Fat-burn intervals",
  }

  return base({
    title: TITLES[modality],
    summary: "Built from your check-in, keeping clear of anything that hurts.",
    intensity: constraints.maxIntensity || "moderate",
    totalMinutes: warmMin + mainMin + coolMin,
    blocks: [
      block("warmup", warmMin, pick("warmup", constraints, 3)),
      block("main", mainMin, main, (constraints.mustInclude || []).join("; ")),
      block("cooldown", coolMin, pick("recovery", constraints, 2)),
    ],
    avoidToday: (constraints.avoidPatterns || []).slice(0, 5).map((item) => ({
      item,
      reason: "Ruled out by what you reported in today's check-in.",
    })),
    coachNotes: [...(constraints.stopRules || []), ...(constraints.conditionNotes || [])],
  })
}

module.exports = {
  DISCLAIMER,
  BANK,
  isBlocked,
  fullRest,
  gentleWalkAndBreathing,
  lightMobility,
  fallbackSession,
}
