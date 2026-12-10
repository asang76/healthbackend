const mongoose = require("mongoose")

const Mixed = mongoose.Schema.Types.Mixed

const prescriptionSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["reps", "duration", "rounds", "distance"] },
    sets: Number,
    reps: Number,
    seconds: Number,
    perSide: Boolean,
    restSeconds: Number,
    text: String,
  },
  { _id: false },
)

const exerciseSchema = new mongoose.Schema(
  {
    name: String,
    prescription: prescriptionSchema,
    cue: String,
    regression: String,
    targets: [String],
  },
  { _id: false },
)

const blockSchema = new mongoose.Schema(
  {
    phase: { type: String, enum: ["warmup", "main", "cooldown"] },
    minutes: Number,
    note: String,
    exercises: [exerciseSchema],
  },
  { _id: false },
)

/**
 * One plan per user per day. The unique {user, date} index doubles as the generation lock:
 * a duplicate-key error means another request claimed this day first.
 */
const dailyPlanSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },

    status: { type: String, enum: ["pending", "ready", "failed"], default: "pending", index: true },
    source: { type: String, enum: ["ai", "fallback", "guardrail"] },

    /** sha256 of the material inputs; the plan is reused while this is unchanged. */
    inputHash: { type: String, required: true },

    // Auditability: what produced this, and what it cost.
    engineVersion: String,
    decisionVersion: String,
    promptVersion: String,
    model: String,
    generatedAt: Date,
    /** When the current attempt claimed the day; used to reclaim an orphaned `pending`. */
    startedAt: Date,
    attempts: { type: Number, default: 0 },
    durationMs: Number,
    usage: {
      promptTokens: Number,
      completionTokens: Number,
      cachedTokens: Number,
    },
    aiError: { kind: String, status: Number, message: String },

    /**
     * The decision snapshot, so the app renders exactly what this plan was built from.
     * Mixed because these are opaque {tx, options} i18n payloads that must round-trip to
     * the app byte-for-byte — the server never renders them.
     */
    recovery: { score: Number, band: String, reasons: [Mixed] },
    recommendation: {
      kind: String,
      titleTx: String,
      minutes: Number,
      modality: String,
      summary: Mixed,
      reasons: [Mixed],
    },

    redFlag: Mixed,
    constraints: Mixed,
    clamped: [String],

    session: {
      title: String,
      summary: String,
      intensity: String,
      totalMinutes: Number,
      blocks: [blockSchema],
      avoidToday: [{ _id: false, item: String, reason: String }],
      coachNotes: [String],
      disclaimer: String,
      safetyFlag: Boolean,
    },
  },
  { timestamps: true },
)

dailyPlanSchema.index({ user: 1, date: 1 }, { unique: true })

/** What the API returns. Never leaks the brief or the raw model output. */
dailyPlanSchema.methods.toPublic = function toPublic() {
  return {
    date: this.date,
    status: this.status,
    source: this.source,
    engineVersion: this.engineVersion,
    decisionVersion: this.decisionVersion,
    promptVersion: this.promptVersion,
    model: this.model || null,
    generatedAt: this.generatedAt || null,
    redFlag: this.redFlag || null,
    recovery: this.recovery && this.recovery.score !== undefined ? this.recovery : null,
    recommendation: this.recommendation,
    session: this.session,
    clamped: this.clamped || [],
  }
}

module.exports = mongoose.model("DailyPlan", dailyPlanSchema)
