const config = require("../../config")
const templates = require("../sessionTemplates")
const { createCompletion, errorClasses } = require("./client")
const {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  PLAN_JSON_SCHEMA,
  planResponseSchema,
  buildBrief,
} = require("./sessionPrompt")

/**
 * Turns a pre-computed brief into today's session content.
 *
 * Every failure path — disabled, refused, truncated, unparseable, schema-invalid, or
 * clamped to nothing — returns the deterministic session instead. The caller always gets
 * something renderable, so the app can never be left with an empty plan.
 */

const INTENSITY_ORDER = ["easy", "moderate", "hard"]

/**
 * Builds the one-line prescription text from the numbers.
 *
 * The strict schema requires every field to be present and tells the model to use "" for
 * text that doesn't apply, so it sometimes leaves this empty — and it is purely a display
 * string we can derive ourselves. Rejecting a whole generation over it would be absurd.
 */
function prescriptionText(p) {
  const side = p.perSide ? " each side" : ""
  const rest = p.restSeconds ? `, ${p.restSeconds} s rest` : ""
  if (p.kind === "duration" && p.seconds) return `${p.sets || 1} × ${p.seconds} s${side}`
  if (p.kind === "rounds" && p.sets) return `${p.sets} rounds${rest}`
  if (p.reps) return `${p.sets || 1} × ${p.reps}${side}${rest}`
  if (p.seconds) return `${p.sets || 1} × ${p.seconds} s${side}`
  return `${p.sets || 1} set${(p.sets || 1) === 1 ? "" : "s"}`
}

/**
 * Repairs the cosmetic gaps a model legitimately leaves, before validation: a missing
 * display string is filled in, and an exercise with no name is dropped rather than
 * failing the whole plan.
 */
function normalizeSession(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.blocks)) return raw
  return {
    ...raw,
    blocks: raw.blocks.map((block) => ({
      ...block,
      exercises: (Array.isArray(block.exercises) ? block.exercises : [])
        .filter((ex) => ex && typeof ex.name === "string" && ex.name.trim())
        .map((ex) => {
          const p = ex.prescription || {}
          return {
            ...ex,
            prescription: {
              kind: p.kind || "reps",
              sets: p.sets || 0,
              reps: p.reps || 0,
              seconds: p.seconds || 0,
              perSide: !!p.perSide,
              restSeconds: p.restSeconds || 0,
              text: (p.text && p.text.trim()) || prescriptionText(p),
            },
          }
        }),
    })),
  }
}

/**
 * The second enforcement of the constraints. The prompt is a request; this is the part
 * that actually holds, whatever the model wrote.
 */
function clampToConstraints(session, constraints) {
  const clamped = []
  const blocks = []

  for (const block of session.blocks) {
    const kept = block.exercises.filter((ex) => {
      const blockedBy = templates.isBlocked(
        { name: ex.name, targets: ex.targets || [], patterns: [] },
        constraints,
      )
      if (blockedBy) clamped.push(`dropped "${ex.name}" (ruled out today)`)
      return !blockedBy
    })
    if (kept.length || block.phase === "cooldown") blocks.push({ ...block, exercises: kept })
  }

  const main = blocks.find((b) => b.phase === "main")
  if (!main || !main.exercises.length) return { ok: false, clamped }

  // Trim from the end until the session fits the time the person actually has.
  const max = constraints.maxMinutes
  let total = blocks.reduce((sum, b) => sum + (b.minutes || 0), 0)
  while (total > max && blocks.length > 1) {
    const victim = blocks[blocks.length - 1]
    if (victim.phase === "main" && blocks.length <= 2) break
    blocks.pop()
    clamped.push(`removed the ${victim.phase} block to fit ${max} minutes`)
    total = blocks.reduce((sum, b) => sum + (b.minutes || 0), 0)
  }
  if (total > max) {
    // Still over: scale the remaining blocks down proportionally.
    const factor = max / total
    for (const b of blocks) b.minutes = Math.max(1, Math.floor(b.minutes * factor))
    total = blocks.reduce((sum, b) => sum + b.minutes, 0)
    clamped.push(`shortened the session to ${total} minutes`)
  }

  let intensity = session.intensity
  if (INTENSITY_ORDER.indexOf(intensity) > INTENSITY_ORDER.indexOf(constraints.maxIntensity)) {
    intensity = constraints.maxIntensity
    clamped.push(`eased the intensity to ${intensity}`)
  }

  return {
    ok: true,
    clamped,
    session: {
      ...session,
      intensity,
      totalMinutes: total,
      blocks,
      disclaimer: templates.DISCLAIMER,
    },
  }
}

/** Classifies a thrown SDK error, most specific first. Never string-matches a message. */
function classify(err) {
  if (err && err.fakeKind) return { kind: err.fakeKind, status: err.status, retry: true }
  let E
  try {
    E = errorClasses()
  } catch {
    return { kind: "unknown", retry: false }
  }
  if (E.AuthenticationError && err instanceof E.AuthenticationError) {
    return { kind: "auth", status: 401, retry: false, loud: "OPENAI_API_KEY is missing or invalid." }
  }
  if (E.NotFoundError && err instanceof E.NotFoundError) {
    return {
      kind: "model_not_found",
      status: 404,
      retry: false,
      loud: `AI_MODEL "${config.aiModel}" was not found for this account. Set AI_MODEL to a model you have access to that supports Structured Outputs.`,
    }
  }
  if (E.PermissionDeniedError && err instanceof E.PermissionDeniedError) {
    return { kind: "permission", status: 403, retry: false }
  }
  if (E.BadRequestError && err instanceof E.BadRequestError) {
    return { kind: "bad_request", status: 400, retry: false }
  }
  if (E.RateLimitError && err instanceof E.RateLimitError) {
    return { kind: "rate_limit", status: 429, retry: true }
  }
  if (E.APIConnectionTimeoutError && err instanceof E.APIConnectionTimeoutError) {
    return { kind: "timeout", retry: true }
  }
  if (E.APIConnectionError && err instanceof E.APIConnectionError) {
    return { kind: "connection", retry: true }
  }
  if (E.APIError && err instanceof E.APIError) {
    return { kind: `api_${err.status}`, status: err.status, retry: err.status >= 500 }
  }
  return { kind: "unknown", retry: false }
}

async function callOnce(brief) {
  return createCompletion({
    model: config.aiModel,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: brief },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "session", strict: true, schema: PLAN_JSON_SCHEMA },
    },
    max_completion_tokens: config.aiMaxTokens,
  })
}

/**
 * @returns {{session, source: "ai"|"fallback", brief, model, promptVersion, usage, clamped, aiError}}
 */
async function generateSession({ date, journey, recovery, recommendation, constraints, history }) {
  const brief = buildBrief({ date, journey, recovery, recommendation, constraints, history })
  const fallback = () => templates.fallbackSession(constraints, recommendation)

  if (!config.aiEnabled) {
    return { session: fallback(), source: "fallback", brief, clamped: [], aiError: { kind: "disabled" } }
  }

  let completion
  let failure
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      completion = await callOnce(brief)
      failure = undefined
      break
    } catch (err) {
      failure = classify(err)
      failure.message = err && err.message
      if (failure.loud) console.error(`plan.ai ${failure.kind}: ${failure.loud}`)
      if (!failure.retry) break
    }
  }

  if (!completion) {
    return { session: fallback(), source: "fallback", brief, clamped: [], aiError: failure }
  }

  const choice = completion.choices && completion.choices[0]
  const usage = completion.usage
  const model = completion.model
  const give = (kind, extra = {}) => ({
    session: fallback(),
    source: "fallback",
    brief,
    model,
    usage,
    clamped: [],
    aiError: { kind, ...extra },
  })

  if (!choice) return give("empty_response")
  // A safety refusal is a first-class, non-exceptional outcome here: pain and body-weight
  // content is exactly what trips classifiers.
  if (choice.message && choice.message.refusal) {
    return give("refusal", { message: choice.message.refusal })
  }
  if (choice.finish_reason === "length") return give("truncated")
  if (!choice.message || !choice.message.content) return give("no_content")

  let raw
  try {
    raw = JSON.parse(choice.message.content)
  } catch (err) {
    return give("unparseable", { message: err.message })
  }

  const parsed = planResponseSchema.safeParse(normalizeSession(raw))
  if (!parsed.success) {
    // Full paths, not just the top-level key: "blocks" alone says nothing useful when a
    // field four levels down is the problem.
    const where = parsed.error.issues
      .slice(0, 6)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ")
    return give("schema_invalid", { message: where.slice(0, 400) })
  }

  const result = clampToConstraints(parsed.data, constraints)
  if (!result.ok) return give("clamped_empty", { message: result.clamped.join("; ") })

  return {
    session: result.session,
    source: "ai",
    brief,
    model,
    promptVersion: PROMPT_VERSION,
    usage,
    clamped: result.clamped,
    aiError: null,
  }
}

module.exports = { generateSession, clampToConstraints, classify, PROMPT_VERSION }
