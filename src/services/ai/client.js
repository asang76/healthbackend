const config = require("../../config")

/**
 * The only file that touches the OpenAI SDK.
 *
 * The require is lazy and happens after the `aiFake` check, so the test suite never loads
 * the SDK, never needs a key and never reaches the network — and a missing key can never
 * stop the server booting.
 */

let client
let sdk

function getSdk() {
  if (!sdk) sdk = require("openai")
  return sdk
}

function getClient() {
  if (!client) {
    const OpenAI = getSdk()
    client = new OpenAI({ apiKey: config.openaiApiKey, timeout: config.aiTimeoutMs, maxRetries: 0 })
  }
  return client
}

/** The SDK's typed error classes, for a most-specific-first catch chain. */
function errorClasses() {
  const OpenAI = getSdk()
  return {
    AuthenticationError: OpenAI.AuthenticationError,
    NotFoundError: OpenAI.NotFoundError,
    BadRequestError: OpenAI.BadRequestError,
    RateLimitError: OpenAI.RateLimitError,
    PermissionDeniedError: OpenAI.PermissionDeniedError,
    APIConnectionTimeoutError: OpenAI.APIConnectionTimeoutError,
    APIConnectionError: OpenAI.APIConnectionError,
    APIError: OpenAI.APIError,
  }
}

// ---------------------------------------------------------------- test doubles

/** A plan that satisfies the schema, used by AI_FAKE=1. */
const CANNED_PLAN = {
  title: "Knee-friendly full-body strength",
  summary: "Twenty focused minutes that keep the sore knee out of it.",
  intensity: "easy",
  totalMinutes: 20,
  blocks: [
    {
      phase: "warmup",
      minutes: 5,
      note: "",
      exercises: [
        {
          name: "Seated ankle circles",
          prescription: { kind: "reps", sets: 2, reps: 10, seconds: 0, perSide: true, restSeconds: 0, text: "2 × 10 each side" },
          cue: "Move slowly and keep the knee still.",
          regression: "One set is plenty if it feels like enough.",
          targets: ["ankleFoot"],
        },
      ],
    },
    {
      phase: "main",
      minutes: 12,
      note: "Nothing here loads the knee.",
      exercises: [
        {
          name: "Glute bridge",
          prescription: { kind: "reps", sets: 3, reps: 12, seconds: 0, perSide: false, restSeconds: 45, text: "3 × 12, 45 s rest" },
          cue: "Press through your heels and squeeze at the top.",
          regression: "Hold the top for two seconds instead.",
          targets: ["hips", "back"],
        },
        {
          name: "Incline push-up",
          prescription: { kind: "reps", sets: 3, reps: 8, seconds: 0, perSide: false, restSeconds: 60, text: "3 × 8, 60 s rest" },
          cue: "Keep a straight line from head to heels.",
          regression: "Raise the surface higher.",
          targets: ["shoulders", "chest"],
        },
      ],
    },
    {
      phase: "cooldown",
      minutes: 3,
      note: "",
      exercises: [
        {
          name: "Box breathing",
          prescription: { kind: "duration", sets: 4, reps: 0, seconds: 40, perSide: false, restSeconds: 0, text: "4 × 40 s" },
          cue: "In for four, hold four, out for four, hold four.",
          regression: "Shorten each count to three.",
          targets: [],
        },
      ],
    },
  ],
  avoidToday: [
    { item: "Lunges, squats and anything that bends the knee deeply", reason: "You reported left knee pain at 5 out of 10." },
  ],
  coachNotes: ["Stop if the knee pain rises above 6 out of 10 or turns sharp."],
  disclaimer: "General fitness guidance, not medical advice.",
  safetyFlag: false,
}

/** A plan that breaks the rules on purpose, so the post-parse clamp is exercised. */
const OVERLONG_PLAN = {
  ...CANNED_PLAN,
  intensity: "hard",
  totalMinutes: 90,
  blocks: [
    CANNED_PLAN.blocks[0],
    {
      phase: "main",
      minutes: 80,
      note: "",
      exercises: [
        {
          name: "Jumping split squat lunges",
          prescription: { kind: "reps", sets: 5, reps: 20, seconds: 0, perSide: true, restSeconds: 30, text: "5 × 20 each side" },
          cue: "Explode up.",
          regression: "Step instead of jumping.",
          targets: ["leftKnee", "rightKnee"],
        },
        CANNED_PLAN.blocks[1].exercises[0],
      ],
    },
    CANNED_PLAN.blocks[2],
  ],
}

const completion = (content) => ({
  id: "fake",
  model: `${config.aiModel}-fake`,
  choices: [{ finish_reason: "stop", message: { role: "assistant", content, refusal: null } }],
  usage: { prompt_tokens: 420, completion_tokens: 380, prompt_tokens_details: { cached_tokens: 0 } },
})

function fakeCompletion(mode) {
  if (mode === "refusal") {
    return {
      id: "fake",
      model: `${config.aiModel}-fake`,
      choices: [
        { finish_reason: "stop", message: { role: "assistant", content: null, refusal: "I can't help with that." } },
      ],
      usage: { prompt_tokens: 420, completion_tokens: 0 },
    }
  }
  if (mode === "garbage") return completion("not json at all")
  if (mode === "overlong") return completion(JSON.stringify(OVERLONG_PLAN))
  if (mode === "truncated") {
    const c = completion(JSON.stringify(CANNED_PLAN).slice(0, 80))
    c.choices[0].finish_reason = "length"
    return c
  }
  return completion(JSON.stringify(CANNED_PLAN))
}

/**
 * One chat completion. Reads `config.aiFake` at call time, not at require time, so a test
 * can switch modes between calls.
 */
async function createCompletion(params) {
  const mode = config.aiFake
  if (mode) {
    if (mode === "error") {
      const err = new Error("Rate limit exceeded")
      err.status = 429
      err.fakeKind = "rate_limit"
      throw err
    }
    return fakeCompletion(mode)
  }
  return getClient().chat.completions.create(params)
}

module.exports = { createCompletion, errorClasses, CANNED_PLAN, OVERLONG_PLAN }
