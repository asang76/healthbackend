# HealthTrack (Ayu) backend

Express + MongoDB (Mongoose) + JWT. Data shapes mirror the app in `../healthTrack`.

## Run
1. Start MongoDB (MongoDB Compass/local service, or `docker run -d -p 27017:27017 mongo`).
2. `copy .env.example .env` (already created) and set `JWT_SECRET`.
3. `npm run dev` → http://localhost:4000 · `npm test` runs an in-memory smoke test.

## Auth (send `Authorization: Bearer <token>` on everything else)
| | |
|---|---|
| POST `/api/auth/signup` | `{name,email,password(8+),character?,profile?}` → `{token,user}` — send the onboarding answers as `profile` |
| POST `/api/auth/login` | `{email,password}` → `{token,user}` |
| GET `/api/auth/me` | current user |
| POST `/api/auth/forgot-password` / `reset-password` | `{email}` / `{token,newPassword}` (dev returns `devResetToken`; wire email for prod) |
| POST `/api/auth/change-password` · DELETE `/api/auth/me` | |

## Profile (`utils/profile.ts` + name + character)
- GET `/api/profile`
- PATCH `/api/profile` `{name?, character?, profile?: {…only keys to change}}`

## Days (all accept `date` = phone-local `yyyy-MM-dd`; default = server day)
| | |
|---|---|
| GET `/api/days/today?date=` | water, meals, health data, check-in, goals |
| POST `/api/days/water` | `{ml}` (e.g. 250) |
| POST `/api/days/meals` | `{count?:1}` |
| POST `/api/days/meditation` | `{done?:true}` |
| PATCH `/api/days/checkin` | `{answers:{focus,minutes,sleepHours,rested,mood,energy,soreness,pain}}` merged per step |
| POST `/api/days/checkin/complete` | marks check-in done |
| PUT `/api/days/health` | `{steps,sleepHours,weightKg,restingHeartRate}` from Health Connect |
| GET `/api/days?from=&to=` | history |
| GET `/api/days/week?date=` | last 7 days: goal states (`met`/`notMet`/`today`), met counts, averages — replaces the `SAMPLE` data in Goals/Insights |

## Connecting the app
- `healthTrack/app/config/config.dev.ts` has `API_URL` pointing at an rss demo. Set it to your backend:
  Android emulator `http://10.0.2.2:4000/api/`, real phone `http://<PC-LAN-IP>:4000/api/`
  (or `adb reverse tcp:4000 tcp:4000` then `http://localhost:4000/api/`).
- Replace the mock `signIn`/`signUp` in `context/AuthContext.tsx` with calls to `/auth/login` and `/auth/signup`
  and store the returned token as `authToken`; add it as a Bearer header on the apisauce instance.
- Swap the local `utils/profile.ts`, `checkIn.ts`, `logs.ts` writes for the endpoints above (keep local as cache if wanted).
