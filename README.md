# Rizz Voice

Rizz Voice runs a Vite frontend and an Express API on Vercel. Supabase Auth and Postgres handle accounts and data. Gemini 3.8 Live handles real-time talk. Gemini 3.1 Flash-Lite generates text for coaching, practice, feedback, and recaps. Recorded practice clips use the existing transcription and optional speech synthesis providers within Gemini.

## Local development

Install with `bun install --frozen-lockfile`, then run `bun run dev`. Copy `.env.example` to `.env.local` and use development credentials. The local server serves the frontend and API on port 3000. Run `bun run lint`, `bun run test`, and `bun run build` before pushing.

## Vercel and Supabase

1. Use the existing Voice Supabase project (`frozpbiqdwpphcbiesjh`) and apply the full `supabase/migrations` history to a fresh Voice project in order. The live Voice project already has the migrations applied. Account data is created by signup and normal app use.
2. In Supabase Authentication, enable email/password and turn off **Confirm email**. Set the Site URL to `https://rizzvoice.vercel.app` and allow `https://rizzvoice.vercel.app/auth/reset-password`. Add the localhost equivalent for development. Configure SMTP for password reset emails and use `{{ .ConfirmationURL }}` in the recovery template. Android recovery links open the website.
3. Use the same Voice project URL in `VITE_SUPABASE_URL` and `SUPABASE_URL`. Configure the publishable key in `VITE_SUPABASE_PUBLISHABLE_KEY`, the private key in `SUPABASE_SECRET_KEY`, and the Gemini API key in `GEMINI_API_KEY`. Only the first key belongs in the client build.
4. Set `AI_TESTER_USER_ID` to the tester’s UUID from Supabase Authentication Users. Leave `AI_TESTER_EXPIRES_AT` unset for access without an expiry, or set a UTC timestamp for temporary access. Redeploy. The tester has 30 AI requests per UTC day, including one per Live session started. Regular accounts still see the paywall. Purchase and restore remain unavailable.
5. Check `/api/health` after deployment. `databaseReachable` checks that the API can read the migrated Supabase schema. `geminiKeyPresent` only reports that a key is configured. Sign in as the tester and try one typed reply and one Live microphone exchange to verify provider access.

## Account data

Private notes live under Privacy & data. Account export includes notes. Users can delete an account in the app or at https://rizzvoice.vercel.app/delete-account. Deletion verifies the password and removes the Auth user and its associated Voice data. The Vercel API is the only client path to the Voice tables.
