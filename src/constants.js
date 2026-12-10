/**
 * Literal value sets shared by the Mongoose models (src/models) and the zod request
 * schemas (src/routes/schemas.js), so the two can never drift apart.
 *
 * These mirror the TypeScript unions in the app: `utils/profile.ts` and `utils/checkIn.ts`.
 * Change one of those and you change this file in the same commit.
 */

/** `PainLocationId` — utils/checkIn.ts */
const PAIN_LOCATIONS = [
  "head", "neck", "shoulders", "chest", "abdomen", "back", "hips",
  "rightArm", "leftArm", "rightThigh", "leftThigh", "rightKnee", "leftKnee", "ankleFoot",
]

/** `FocusId` — utils/checkIn.ts. Also the training-modality vocabulary. */
const FOCUS_IDS = ["strength", "cardio", "fatBurn", "mobility", "recovery", "plan"]

/** `ActivityId` — utils/profile.ts */
const ACTIVITIES = [
  "yoga", "gym", "running", "walking", "cycling", "swimming", "teamSports", "dance", "other",
]

/** `AgeRange` — utils/profile.ts */
const AGE_RANGES = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"]

/** `GoalId` — utils/profile.ts */
const GOALS = ["lose", "maintain", "strength", "feelBetter", "notSure"]

/** `HealthNote` — utils/profile.ts */
const HEALTH_NOTES = ["sleep", "energy", "stress", "joints", "condition", "none"]

/** `FocusAreaId` — utils/profile.ts */
const FOCUS_AREAS = ["sleep", "move", "water", "eat", "stress", "weight"]

/** `SleepGoal` — utils/profile.ts */
const SLEEP_GOALS = ["6-7", "7-8", "8-9"]

// --- added by the backend; the app will collect these in onboarding -------------------

/** Biological sex, for the BMR equation ONLY. Never used to vary training. */
const SEXES = ["female", "male", "other", "preferNotToSay"]

const DIETS = ["veg", "nonveg", "egg", "jain"]

/** Self-reported, unverified. Safety rules in services/guardrails.js key off these. */
const CONDITIONS = [
  "diabetes", "hypertension", "pcos", "thyroid",
  "asthma", "heartCondition", "pregnancy", "none",
]

/** Where a day's objective metrics came from. */
const DATA_SOURCES = ["manual", "healthConnect", "mixed"]

module.exports = {
  PAIN_LOCATIONS,
  FOCUS_IDS,
  ACTIVITIES,
  AGE_RANGES,
  GOALS,
  HEALTH_NOTES,
  FOCUS_AREAS,
  SLEEP_GOALS,
  SEXES,
  DIETS,
  CONDITIONS,
  DATA_SOURCES,
}
