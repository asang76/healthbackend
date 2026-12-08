const mongoose = require("mongoose")

const activityTimeSchema = new mongoose.Schema(
  { perWeek: Number, minutes: Number },
  { _id: false },
)

/** Mirrors `Profile` in the app (utils/profile.ts). Every field is optional. */
const profileSchema = new mongoose.Schema(
  {
    ageRange: { type: String, enum: ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] },
    heightCm: Number,
    weightKg: Number,
    heightUnit: { type: String, enum: ["cm", "ftin"] },
    weightUnit: { type: String, enum: ["kg", "lb"] },
    goal: { type: String, enum: ["lose", "maintain", "strength", "feelBetter", "notSure"] },
    targetKg: Number,
    pace: { type: String, enum: ["gentle", "steady"] },
    healthNotes: [{ type: String, enum: ["sleep", "energy", "stress", "joints", "condition", "none"] }],
    bedtime: String, // "HH:mm"
    wakeTime: String,
    sleepGoal: { type: String, enum: ["6-7", "7-8", "8-9"] },
    rested: { type: String, enum: ["rested", "okay", "tired"] },
    activities: [String],
    activityTime: { type: Map, of: activityTimeSchema },
    timeVaries: Boolean,
    focusAreas: [String],
    healthAccess: {
      steps: Boolean,
      sleep: Boolean,
      heartRate: Boolean,
      weight: Boolean,
    },
  },
  { _id: false },
)

const userSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: "" },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    character: { type: String, enum: ["woman", "man"] },
    profile: { type: profileSchema, default: () => ({}) },
    resetTokenHash: { type: String, select: false },
    resetTokenExpires: { type: Date, select: false },
  },
  { timestamps: true },
)

userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    character: this.character,
    profile: this.profile,
    createdAt: this.createdAt,
  }
}

module.exports = mongoose.model("User", userSchema)
