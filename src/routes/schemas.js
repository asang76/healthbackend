const { z } = require("zod")

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm")
const activity = z.enum([
  "yoga", "gym", "running", "walking", "cycling", "swimming", "teamSports", "dance", "other",
])

/** Matches `Profile` in the app's utils/profile.ts. All fields optional. */
const profileSchema = z
  .object({
    ageRange: z.enum(["18-24", "25-34", "35-44", "45-54", "55-64", "65+"]),
    heightCm: z.number().min(50).max(272),
    weightKg: z.number().min(20).max(500),
    heightUnit: z.enum(["cm", "ftin"]),
    weightUnit: z.enum(["kg", "lb"]),
    goal: z.enum(["lose", "maintain", "strength", "feelBetter", "notSure"]),
    targetKg: z.number().min(20).max(500),
    pace: z.enum(["gentle", "steady"]),
    healthNotes: z.array(z.enum(["sleep", "energy", "stress", "joints", "condition", "none"])),
    bedtime: hhmm,
    wakeTime: hhmm,
    sleepGoal: z.enum(["6-7", "7-8", "8-9"]),
    rested: z.enum(["rested", "okay", "tired"]),
    activities: z.array(activity),
    activityTime: z.partialRecord(activity, z.object({ perWeek: z.number().min(0).max(14), minutes: z.number().min(0).max(600) })),
    timeVaries: z.boolean(),
    focusAreas: z.array(z.enum(["sleep", "move", "water", "eat", "stress", "weight"])),
    healthAccess: z.object({
      steps: z.boolean(), sleep: z.boolean(), heartRate: z.boolean(), weight: z.boolean(),
    }),
  })
  .partial()
  .strict()

/** Matches `CheckInAnswers` in utils/checkIn.ts. */
const checkInAnswersSchema = z
  .object({
    focus: z.enum(["strength", "cardio", "fatBurn", "mobility", "recovery", "plan"]),
    minutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]),
    sleepHours: z.number().min(0).max(24),
    rested: z.number().int().min(1).max(4),
    mood: z.number().int().min(1).max(4),
    energy: z.number().int().min(1).max(4),
    soreness: z.number().int().min(0).max(3),
    pain: z.object({
      hasPain: z.boolean(),
      location: z.string().optional(),
      level: z.number().int().min(1).max(10).optional(),
    }),
  })
  .partial()
  .strict()

module.exports = { profileSchema, checkInAnswersSchema }
