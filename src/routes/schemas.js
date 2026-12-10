const { z } = require("zod")

const C = require("../constants")

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm")
const activity = z.enum(C.ACTIVITIES)

/** Matches `PainLocationId` in the app's utils/checkIn.ts. Closed, so the guardrail
 *  avoid-map can key off it. */
const painLocation = z.enum(C.PAIN_LOCATIONS)

/** Matches `Profile` in the app's utils/profile.ts. All fields optional. */
const profileSchema = z
  .object({
    ageRange: z.enum(C.AGE_RANGES),
    heightCm: z.number().min(50).max(272),
    weightKg: z.number().min(20).max(500),
    heightUnit: z.enum(["cm", "ftin"]),
    weightUnit: z.enum(["kg", "lb"]),
    goal: z.enum(C.GOALS),
    targetKg: z.number().min(20).max(500),
    pace: z.enum(["gentle", "steady"]),
    healthNotes: z.array(z.enum(C.HEALTH_NOTES)),
    bedtime: hhmm,
    wakeTime: hhmm,
    sleepGoal: z.enum(C.SLEEP_GOALS),
    rested: z.enum(["rested", "okay", "tired"]),
    activities: z.array(activity),
    activityTime: z.partialRecord(activity, z.object({ perWeek: z.number().min(0).max(14), minutes: z.number().min(0).max(600) })),
    timeVaries: z.boolean(),
    focusAreas: z.array(z.enum(C.FOCUS_AREAS)),
    healthAccess: z.object({
      steps: z.boolean(), sleep: z.boolean(), heartRate: z.boolean(), weight: z.boolean(),
    }),

    // Biological sex, used ONLY for the BMR equation in services/journey.js.
    // NOT `character`, which is the avatar the person picked. Never used to vary training.
    sex: z.enum(C.SEXES),
    diet: z.enum(C.DIETS),
    allergies: z.array(z.string().trim().min(1).max(40)).max(20),
    conditions: z.array(z.enum(C.CONDITIONS)).max(8),
  })
  .partial()
  .strict()

/** Matches `CheckInAnswers` in utils/checkIn.ts. */
const checkInAnswersSchema = z
  .object({
    focus: z.enum(C.FOCUS_IDS),
    minutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]),
    sleepHours: z.number().min(0).max(24),
    rested: z.number().int().min(1).max(4),
    mood: z.number().int().min(1).max(4),
    energy: z.number().int().min(1).max(4),
    soreness: z.number().int().min(0).max(3),
    pain: z.object({
      hasPain: z.boolean(),
      location: painLocation.optional(),
      level: z.number().int().min(1).max(10).optional(),
    }),
  })
  .partial()
  .strict()

/**
 * The key allowlists the flat-body lifters in routes/compat.js use. Derived from the
 * schemas themselves, so adding a field above never means editing compat.js.
 */
const profileKeys = Object.keys(profileSchema.shape)
const checkInAnswerKeys = Object.keys(checkInAnswersSchema.shape)

module.exports = {
  profileSchema,
  checkInAnswersSchema,
  painLocation,
  profileKeys,
  checkInAnswerKeys,
}
