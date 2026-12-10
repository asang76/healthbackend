const { z } = require("zod")

const PROMPT_VERSION = "session-v1"

/**
 * Frozen, byte-stable and sent first, so OpenAI's automatic prompt caching can reuse it.
 * Nothing interpolated — a date or a name in here would silently destroy the cache hit.
 */
const SYSTEM_PROMPT = `You write one day's exercise session for Ayu, a general wellbeing app. You are not a clinician.

THE CONSTRAINTS BLOCK IS LAW. It is computed from what the person reported today and you may not loosen any part of it:
- Never exceed maxMinutes. The minutes across your blocks must sum to totalMinutes, and totalMinutes must not exceed maxMinutes.
- Never exceed maxIntensity (easy < moderate < hard).
- Never include an exercise matching anything in avoidPatterns, or that loads a joint listed in avoidJoints.
- Use only the modalities in allowedModalities, and only equipment listed in equipment.
- Honour every entry in mustInclude.
- Repeat each stopRules entry in coachNotes, in the person's own terms.

NEVER:
- Diagnose, give a prognosis, interpret symptoms, or name a treatment for any condition.
- Mention diet, foods, recipes, menus, calories, macros, supplements, fasting or medication. Those are computed elsewhere and are out of scope for you.
- Promise weight loss, give a timeline, or state any number that is not in the brief.
- Vary the exercise selection, intensity, equipment or progression by the person's sex or gender, or infer either. The brief does not tell you, because it does not matter here: the same training principles apply to everyone, and any sex-linked adjustment that does matter has already been turned into a named constraint above.

IF NOTHING IS SAFE: return a breathing and gentle-mobility session, set safetyFlag to true, and put the reason in coachNotes[0]. Never pad a session to fill maxMinutes.

OUTPUT:
- Every field must be present. Use 0 for a number that does not apply, and "" only for note, cue or regression when there is genuinely nothing to say.
- name and prescription.text must never be empty. prescription.text must read naturally in a single mobile row, e.g. "3 × 8 each side, 60 s rest" or "4 × 40 s".
- Exercise names should be ones a beginner recognises. Give each one a cue of at most two sentences and an easier regression.
- targets lists the joints or body parts the exercise loads.
- avoidToday explains, in plain words, what you deliberately left out and why.

VOICE: second person, warm, plain, no hype, no emoji, metric units, no brand or gym names. Ayu is not a diet or medical programme and does not diagnose or treat conditions, so never imply otherwise.`

/**
 * OpenAI Structured Outputs in strict mode requires: additionalProperties false on every
 * object, EVERY property listed in required, and no numeric or length keywords. So there
 * are no optional fields — "no value" is 0 or "" — and the real bounds are enforced by the
 * zod schema below after parsing, plus the clamp in generateSession.js.
 */
const PLAN_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "title", "summary", "intensity", "totalMinutes",
    "blocks", "avoidToday", "coachNotes", "disclaimer", "safetyFlag",
  ],
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    intensity: { type: "string", enum: ["easy", "moderate", "hard"] },
    totalMinutes: { type: "integer" },
    blocks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["phase", "minutes", "note", "exercises"],
        properties: {
          phase: { type: "string", enum: ["warmup", "main", "cooldown"] },
          minutes: { type: "integer" },
          note: { type: "string" },
          exercises: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "prescription", "cue", "regression", "targets"],
              properties: {
                name: { type: "string" },
                prescription: {
                  type: "object",
                  additionalProperties: false,
                  required: ["kind", "sets", "reps", "seconds", "perSide", "restSeconds", "text"],
                  properties: {
                    kind: { type: "string", enum: ["reps", "duration", "rounds", "distance"] },
                    sets: { type: "integer" },
                    reps: { type: "integer" },
                    seconds: { type: "integer" },
                    perSide: { type: "boolean" },
                    restSeconds: { type: "integer" },
                    text: { type: "string" },
                  },
                },
                cue: { type: "string" },
                regression: { type: "string" },
                targets: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
    },
    avoidToday: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "reason"],
        properties: { item: { type: "string" }, reason: { type: "string" } },
      },
    },
    coachNotes: { type: "array", items: { type: "string" } },
    disclaimer: { type: "string" },
    safetyFlag: { type: "boolean" },
  },
}

/** The real bounds, checked after JSON.parse since strict mode cannot express them. */
const planResponseSchema = z.object({
  title: z.string().min(1).max(80),
  summary: z.string().max(240),
  intensity: z.enum(["easy", "moderate", "hard"]),
  totalMinutes: z.number().int().min(0).max(180),
  blocks: z
    .array(
      z.object({
        phase: z.enum(["warmup", "main", "cooldown"]),
        minutes: z.number().int().min(0).max(180),
        note: z.string().max(240),
        exercises: z
          .array(
            z.object({
              name: z.string().min(1).max(80),
              prescription: z.object({
                kind: z.enum(["reps", "duration", "rounds", "distance"]),
                sets: z.number().int().min(0).max(20),
                reps: z.number().int().min(0).max(200),
                seconds: z.number().int().min(0).max(3600),
                perSide: z.boolean(),
                restSeconds: z.number().int().min(0).max(600),
                // No min: generateSession.js fills this from the numbers when the model
                // leaves it empty, so a missing display string never fails a plan.
                text: z.string().max(80),
              }),
              cue: z.string().max(300),
              regression: z.string().max(300),
              targets: z.array(z.string().max(40)).max(8),
            }),
          )
          .max(12),
      }),
    )
    .min(1)
    .max(5),
  avoidToday: z
    .array(z.object({ item: z.string().min(1).max(120), reason: z.string().min(1).max(240) }))
    .max(8),
  coachNotes: z.array(z.string().max(300)).max(8),
  disclaimer: z.string().max(400),
  safetyFlag: z.boolean(),
})

const line = (label, value) => (value ? `${label} ${value}\n` : "")

/**
 * The per-user half of the request: compact, fixed key order, absent fields omitted.
 *
 * Deliberately carries NO name, email, user id — and no `sex`. Sex is used only for the
 * BMR equation in journey.js; it has no legitimate bearing on which exercises belong in
 * today's session, and including it is how a model ends up writing "light toning" for one
 * person and heavy lifting for another. The adjustments that genuinely are sex-linked
 * arrive as named constraints from guardrails.js instead.
 */
function buildBrief({ date, journey, recovery, recommendation, constraints, history }) {
  const c = constraints
  const inputs = (journey && journey.inputs) || {}
  const training = (journey && journey.training) || {}

  const person = [
    inputs.age ? `age ~${Math.round(inputs.age)}` : null,
    inputs.heightCm ? `${inputs.heightCm} cm` : null,
    inputs.weightKg ? `${inputs.weightKg} kg` : null,
    inputs.goal ? `goal ${inputs.goal}` : null,
    inputs.effectiveTargetKg ? `target ${inputs.effectiveTargetKg} kg (${inputs.pace})` : null,
    inputs.conditions && inputs.conditions.length ? `conditions ${inputs.conditions.join(", ")}` : null,
  ].filter(Boolean).join(" | ")

  const today = [
    recommendation.modality ? `focus ${recommendation.modality}` : null,
    `recommendation ${recommendation.kind}`,
    recovery ? `recovery ${recovery.score} (${recovery.band})` : "recovery unknown",
  ].filter(Boolean).join(" | ")

  const hist = history && history.sessions
    ? `last 7 days: ${history.sessions} sessions, ${history.minutes} min total` +
      (history.avgEffort ? `, average effort ${history.avgEffort}/10` : "")
    : "last 7 days: nothing logged"

  return (
    `DATE ${date}\n` +
    line("PERSON", person) +
    line("TRAINING", `${training.sessionsPerWeek || "?"} sessions/week, ~${training.avgSessionMinutes || "?"} min each`) +
    line("HISTORY", hist) +
    line("TODAY", today) +
    "CONSTRAINTS\n" +
    `  maxMinutes ${c.maxMinutes}\n` +
    `  maxIntensity ${c.maxIntensity}\n` +
    `  allowedModalities ${c.allowedModalities.join(", ") || "(none)"}\n` +
    line("  avoidJoints", c.avoidJoints.join(", ")) +
    line("  avoidPatterns", c.avoidPatterns.join(", ")) +
    line("  equipment", c.equipment.join(", ")) +
    line("  mustInclude", c.mustInclude.join("; ")) +
    line("  conditionNotes", c.conditionNotes.join("; ")) +
    line("  stopRules", c.stopRules.join("; ")) +
    `  never mention ${c.disallowed.join(", ")}\n` +
    "TASK Write today's session as JSON matching the schema."
  )
}

module.exports = { PROMPT_VERSION, SYSTEM_PROMPT, PLAN_JSON_SCHEMA, planResponseSchema, buildBrief }
