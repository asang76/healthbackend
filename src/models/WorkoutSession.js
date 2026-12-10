const mongoose = require("mongoose")

const C = require("../constants")

/**
 * A workout the person actually did. This is what closes the loop: the last 7 days of
 * sessions feed the next day's plan, so it can progress or back off, and it is what fills
 * Home's "Recent workouts" card and its `{done}` of `{goal}` count.
 *
 * Not unique per day — more than one session a day is allowed.
 */
const workoutSessionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: "DailyPlan" },

    startedAt: Date,
    completedAt: Date,
    durationMin: { type: Number, min: 0, max: 600 },

    status: {
      type: String,
      enum: ["completed", "partial", "skipped"],
      default: "completed",
    },
    blocksCompleted: [
      {
        _id: false,
        phase: { type: String, enum: ["warmup", "main", "cooldown"] },
        done: Boolean,
      },
    ],

    /** How hard it felt, 1-10. The honest counterweight to the planned intensity. */
    perceivedEffort: { type: Number, min: 1, max: 10 },
    painAfter: {
      hasPain: Boolean,
      location: { type: String, enum: C.PAIN_LOCATIONS },
      level: { type: Number, min: 1, max: 10 },
    },

    metrics: {
      steps: Number,
      activeKcal: Number,
      avgHeartRate: Number,
      maxHeartRate: Number,
      activeMinutes: Number,
    },

    source: { type: String, enum: C.DATA_SOURCES, default: "manual" },
  },
  { timestamps: true },
)

workoutSessionSchema.index({ user: 1, date: 1 })

module.exports = mongoose.model("WorkoutSession", workoutSessionSchema)
