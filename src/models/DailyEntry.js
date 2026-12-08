const mongoose = require("mongoose")

/**
 * One document per user per day ("yyyy-MM-dd", the phone's local day).
 * Holds the check-in, quick logs (water/meals) and the health data synced from the phone.
 */
const dailyEntrySchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },

    // Track tab quick logs
    waterMl: { type: Number, default: 0, min: 0 },
    meals: { type: Number, default: 0, min: 0 },
    meditated: { type: Boolean, default: false },

    // Health Connect summary
    steps: Number,
    sleepHours: Number,
    weightKg: Number,
    restingHeartRate: Number,

    // Daily check-in (utils/checkIn.ts)
    checkIn: {
      answers: {
        focus: { type: String, enum: ["strength", "cardio", "fatBurn", "mobility", "recovery", "plan"] },
        minutes: { type: Number, enum: [15, 30, 45, 60] },
        sleepHours: Number,
        rested: { type: Number, min: 1, max: 4 },
        mood: { type: Number, min: 1, max: 4 },
        energy: { type: Number, min: 1, max: 4 },
        soreness: { type: Number, min: 0, max: 3 },
        pain: {
          hasPain: Boolean,
          location: String,
          level: { type: Number, min: 1, max: 10 },
        },
      },
      completed: { type: Boolean, default: false },
      completedAt: Date,
    },
  },
  { timestamps: true },
)

dailyEntrySchema.index({ user: 1, date: 1 }, { unique: true })

module.exports = mongoose.model("DailyEntry", dailyEntrySchema)
