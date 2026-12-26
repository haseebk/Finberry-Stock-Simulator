# CLAUDE.md — Finberry Stock Simulator

Guidance for AI agents (and humans) working in this repo. Read this before making changes.

## What this is

Finberry is a beginner-friendly **stock-trading simulator / finance-education** web app: users get paper money, trade real-symbol stocks against live prices, and compete on leaderboards. It is undergoing a visual redesign ("Berry Bright", see `docs/redesign/`) plus a code-quality and security remediation.

**Monorepo layout** (single git repo):
- **Client** — Vite + React 18 + TypeScript at the repo root (`index.html`, `src/`, `public/`). MUI v5 (being replaced) + Tailwind + shadcn/ui + react-router v6 + Firebase Auth + axios. MUI and Tailwind coexist during the migration; new UI is Tailwind/shadcn (see redesign docs).
- **Server** — Express + Mongoose (MongoDB) in `server/`. Plain CommonJS JavaScript. Stock data from Twelve Data. Deployed as its own Vercel project (Root Directory `server`).

The redesign direction, tokens, and screen specs are captured in `docs/redesign/`.

## Running locally

```bash
npm install          # root: installs client deps
cd server && npm install && cd ..

npm start            # runs client (Vite, :3000) + server (node --watch, :5000) via concurrently
npm run dev          # client only (Vite dev server, :3000)
npm run build        # production client build (Vite → build/)
npm run preview      # serve the production build locally
npm run lint         # ESLint
npm run format       # Prettier --write over src/

cd server
npm run dev-server-development   # server only, restarts on changes
npm run dev-server               # server only, plain node
npm run populate                 # ⚠️ seeds the DB — DROPS it first; refuses anything but a local MongoDB
npm test                         # API tests against an in-memory MongoDB; no network or .env needed
```

**Environment**: copy `.env.example` to `.env` (gitignored) and fill in values from the maintainer. Required vars:
- Client (only names in `CLIENT_ENV_VARS` in `vite.config.ts` are inlined into the public bundle; never add secrets there): six `REACT_APP_FINBERRY_*` Firebase keys (`src/config.tsx`) and `REACT_APP_API_URL` (API server; defaults to `http://localhost:5000`, required on Vercel).
- Server: `REACT_APP_DB` (Mongo connection string; falls back to `mongodb://localhost/finberry`), `REACT_APP_FINBERRY_TWELVEDATA_API_KEY`, `FIREBASE_PROJECT_ID` (**required**: without it every signed-in request gets a 503), `ADMIN_FIREBASE_UIDS`, `ALLOWED_ORIGINS`, `CRON_SECRET` (optional), `PORT`. See `.env.example`.

## Architecture map

**Client** (`src/`):
- `containers/<Name>Page/index.tsx` — 18 route pages. Routes are declared in `App.jsx:81-106`.
- `components/<Name>/index.tsx` — 11 shared components (`Balance`, `Chart`, `Dropdown`, `Footer`, `Header`, `Holdings`, `LinkDropdown`, `Orders`, `Pricing`, `Spinner`, `Title`).
- `context/` (firebase, user), `hooks/use-auth.tsx`, `lib/firebase.tsx`, `config.tsx`, `constants/areas.tsx`, `images/`.
- Routes: `/`, `/Login`, `/Register`, `/PasswordReset`, `/Articles`, `/Article/:id`, `/Profile/:email`, `/SimulatorPortfolio`, `/GamePortfolio`, `/Leaderboards`, `/CoachPortal/:email`, `/CoachCatalogue`, `/CoachRegistration`, `/BuyPremium`, `/FAQ`, `/Contact`, `/About`, `*`.

**Server** (`server/`):
- `index.js` — entry; requires all models, connects Mongo, applies security middleware, mounts 5 routers, `app.listen`. Vercel finds the server by looking for a file that requires `express`, so do not add `app.js`, `server.js` or `src/index.js`.
- `src/routes/` — `Account.js`, `Game.js`, `Admin.js`, `Stock.js`, `Educational.js`. Mounted at `/account`, `/game`, `/admin`, `/stock`, `/educational`.
- `src/middleware/` — `auth.js` (who is calling), `security.js` (CORS, rate limits), `errors.js`. `src/lib/input.js` validates request values. `src/services/` holds shared logic (Twelve Data, trading, valuation, leaderboards, badges).
- `src/models/` — 16 Mongoose schemas (User, Badge, UserBadge, Article, Simulator, SimulatorEnrollment, Holding, TradeTransaction, MarketMovers, CoachingProfile/Coach/Client/Session, ChatMessage, Review, PaymentHistory).
- `src/scheduleTasks.js` — croner jobs (hourly leaderboard/achievements; daily 22:00 market movers). **These do not fire on Vercel serverless** — see Pitfalls.
- Buy/sell trade endpoint: `POST /game/simulator/:simulatorID/:email`.

For a full assessment of current state, read the audits in `docs/audit/` before large changes.

## Conventions (target state)

The codebase is inconsistent today; **new and modified code should follow these**, and prefer bringing touched code up to standard.

**TypeScript / React (client):**
- Real prop types — **no `any`**. Define interfaces for props and API responses.
- Function components: `const X = () => { ... }; export default X`. Import hooks by name (`useState`, not `React.useState`) — don't mix both in one file.
- **No module-level mutable state.** All render state lives in `useState`/`useReducer`/refs. (Past bugs came from module-scope `var`s shared across component instances.)
- Handlers named semantically: `handleSubmit`, `handleBuy` — not `handleClose2`/`handleClose3`. (Also: the correct spelling is `handleSubmit`, not the legacy `handleSumbit`.)
- All HTTP goes through a **central API client** (`src/api/client.ts`, `axios.create` with an env-driven `baseURL`) — do **not** re-declare the base-URL ternary per file. Attach the Firebase ID token via an interceptor.
- Guard authenticated routes with `<ProtectedRoute>`; null-check `user` before dereferencing `user.email`.
- `===`/`!==` only; no `var`. Formatting is Prettier (`.prettierrc.json`: single quotes, semicolons, 100 cols) — run `npm run format` on touched files.

**Styling / redesign:** (progress + full guidance in `docs/redesign/implementation-roadmap.md`)
- The **Berry Bright** design tokens are the source of truth — documented in `docs/redesign/design-system.md`.
- New UI is **Tailwind + shadcn/ui**. **Do not add new MUI usage** — MUI is removed page-by-page.
- Reusable pieces exist: **brand primitives** in `src/components/brand/` (`Logo`, `Avatar`, `Pill`, `Caret`, `StatCard`, `TopNav`, `BrandFooter`, `Field`, `AreaChart`, `Sparkline`, `Skeleton`/`SkeletonText`/`LoadedAnnouncement`; barrel `index.ts`) and **shadcn UI** in `src/components/ui/` (`Button`, `Card`). Import via the `@/` alias. Add shadcn components with `npx shadcn@latest add <name>`.
- **Charts**: use the brand `AreaChart`/`Sparkline` (SVG, take a real `number[]` series). dither-kit is still blocked (CLI 404s on shadcn's registry) — same data interface when it's swapped in.
- **Loading states**: a region that awaits a network call ships with a **layout-matching** skeleton in the same commit — reuse the real component's own grid/height constants so nothing moves when data lands. **Never render a value that is about to be known as `0`, `—` or an empty state**: give each secondary/backfill fetch its own loading flag rather than letting it silently populate (`watching: false` and `followers: 0` are not neutral defaults, they are wrong answers). Use `SkeletonText` — not a bare `Skeleton` — anywhere the bar stands in for a line of text; a bare bar is short by the difference between the bar height and the text's line box, which compounds down a list. Add `aria-busy` while loading and a `LoadedAnnouncement` on resolution. Don't skeleton data you already have locally.
- Brand tokens are Tailwind utilities (`bg-violet`, `text-ink`, `shadow-card`, `font-display`, `rounded-card`); shadcn semantic colors are CSS-variable-driven (`src/index.css`). Tailwind **Preflight is off** while MUI coexists — don't rely on its global reset.
- **When redesigning a page**: rebuild it with brand components, wire real data through `src/api/client.ts`, and add its route to `REDESIGNED_ROUTES` in `src/App.jsx` so the legacy MUI `Header`/`Footer` are suppressed (the page renders its own `TopNav`/`BrandFooter`). Verify in-browser vs `design_handoff_finberry_redesign/screenshots/` before committing.
- Fonts: **Bricolage Grotesque** (display), **Hanken Grotesk** (body), **JetBrains Mono** (numbers). Not Fredoka.

**Server (Node/Express):**
- **Every route that writes, or reads private data, needs a guard** from `middleware/auth.js`: `requireUser` (acts as `req.user`), `requireUserOrAdmin`, `requireAdmin` or `requireJobRunner`. Never take the acting user from the request; check a client-sent email or ID with `assertOwnEmail`/`assertOwnId`.
- **Never return another person's email** or other contact details. Other users are identified by `_id`.
- **Never trust client-supplied prices** — trades are priced in `services/trading.js`. Change balances and holdings with atomic updates, not read-then-save.
- Read request values through `lib/input.js`, and list the fields a request may set. Use `== null` checks so legitimate `0` values aren't rejected.
- Throw `HttpError(status, message)` for anything the caller should see. Other errors are logged and returned as a generic 500, so never send `e.message`.
- `async/await` only (no `.then()` pyramids, no `new Promise(async …)`). Express 5 passes rejected handlers to the error middleware, so `try/catch` is only for real recovery.
- **No self-HTTP-calls** — call the functions in `src/services/`.

## Pitfalls (things that will bite you)

- `npm run populate` deletes everything in the database first. It only accepts a MongoDB on this machine.
- The leaderboard route path is misspelled **`learderboard`** (both server and the frontend copy). If you fix it, keep a deprecated alias so the client keeps working.
- Admins are the Firebase UIDs in `ADMIN_FIREBASE_UIDS`. `User.permissionLevel` is **not** trusted: anyone could write it before the API had authentication.
- Emails are not verified at sign-up. Existing user records are linked to the first Firebase account that signs in with their email (`firebaseUid`).
- The client still sends `price` and `transactionTime` with trades; the server ignores both.
- Cron jobs (`scheduleTasks.js`) rely on a long-lived process and **won't run on Vercel serverless**; a scheduler can call `POST /admin/leaderboard`, `/game/achievement` and `/admin/marketmover` with `CRON_SECRET`. Caches and rate limits are per instance.
- `GamePortfolioPage` is a live route serving a placeholder ("sus"); `ContactPage`'s submit is commented out; `BuyPremiumPage` links a Stripe **test** URL. Don't treat these as working features.
- Route paths are declared capitalized (`/Login`) but linked lowercase (`/login`) — works only because react-router v6 is case-insensitive.
- No `.env` in the working tree → Firebase auth is **disabled** (handled gracefully, logs a warning) and `src/api/client.ts` uses `http://localhost:5000`. Set `REACT_APP_API_URL` to use another server.
- The live `game/marketmovers` feed can repeat a symbol — key list rows by index, not by symbol.
- `TopNav`'s `balance` prop has **no default** and hides the cash chip when omitted. Don't reintroduce a `'$0.00'` fallback — it made Markets and Learn show a permanently wrong balance.

## Where to look

- `docs/audit/frontend-audit.md` — full frontend findings (bugs, duplication, dead code) with file:line refs.
- `docs/audit/backend-audit.md` — full backend findings (security, bugs, serverless issues).
- `docs/redesign/design-system.md` — Berry Bright tokens, primitives, Tailwind mapping, dither-kit notes.
- `docs/redesign/implementation-roadmap.md` — phased plan for executing the redesign + remediation.
