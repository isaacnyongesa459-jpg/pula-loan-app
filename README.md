# Pula Finance Botswana — Sandbox

A **test-mode / sandbox** finance app for Botswana: simulated wallet,
simulated transfers (including a simulated Orange Money send), simulated
loan applications, savings, rewards and support — built to demo and test
the product safely.

> ⚠️ **No real money moves.** This is not a real lender, bank, or Orange
> Money service. Balances, loans and transfers are simulated. The loan fee
> (default **20%**, admin-configurable) is a simulation included in the
> total repayable amount and is **never collected upfront**. Identities and
> linked accounts are **UNVERIFIED**; nothing here verifies a real person.
> Do not present this sandbox to users as a real financial service. See
> [backend/docs/API.md](backend/docs/API.md) for the Botswana licensing,
> KYC/AML, consumer-credit and data-protection requirements that real
> operation would need (NBFIRA, Bank of Botswana, Orange Botswana
> partnership, Data Protection Act 2018 — engage Botswana counsel).

## Project structure

```
pula-loan-app/
├── index.html, admin.html, assets/, icons/   # static frontend (GitHub Pages)
├── manifest.webmanifest, service-worker.js, offline.html
├── backend/                                  # Node/Express + Prisma/PostgreSQL API (Render)
│   ├── src/
│   │   ├── server.js          # bootstrap, helmet/CORS/rate-limit, /health
│   │   ├── routes.js          # all /api routes incl. admin RBAC + audit log
│   │   ├── lib.js             # pure logic: scrypt PINs, HMAC tokens, fee calc
│   │   ├── services/paymentService.js  # simulated payment provider abstraction
│   │   ├── middleware/auth.js
│   │   └── db.js              # lazy Prisma client (boots without DATABASE_URL)
│   ├── prisma/schema.prisma   # users, wallets, loans, savings, support, admin…
│   ├── tests/                 # node:test suite (no DB needed)
│   ├── docs/API.md            # full API + deployment + production warnings
│   └── .env.example
├── render.yaml                # Render Blueprint: web service + Postgres
└── README.md
```

## How it runs

- **Frontend:** static files served by **GitHub Pages**. It calls the
  backend API over HTTPS; the API base URL is configured in the frontend.
- **Backend:** **Render** web service (see `render.yaml`) with Render
  PostgreSQL. Build runs `prisma generate`; start runs
  `prisma migrate deploy` then the server. Health check: `GET /health`
  reports `mode: "sandbox"`.
- **First migration:** run once locally and commit the result —
  `cd backend && npx prisma migrate dev --name init`. Render then applies
  committed migrations with `prisma migrate deploy`.

## Environment variables (backend, set in Render — never in GitHub)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (Render provides it). Unset ⇒ `/health` works, data APIs return honest 503. |
| `JWT_SECRET` | Long random secret signing auth tokens (Render can generate it). |
| `CORS_ORIGIN` | Exact frontend origin(s), comma-separated, e.g. `https://<user>.github.io`. Unset allows any origin (sandbox demo only). |
| Welcome bonus | New accounts get a one-time **P100 DEMO BWP Welcome Bonus** (admin-configurable via `welcome_bonus_bwp` AppConfig / admin wallet config). Fictional, no cash value. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` | Bootstrap super-admin. Hash is scrypt — generate with `node -e "console.log(require('./src/lib').hashSecret('YOUR-PASSWORD'))"` from `backend/`. Never a plain-text password. |
| `PORT` | Set by Render automatically (local default 4000). |

## Local development & tests

```bash
cd backend
npm install
cp .env.example .env        # fill in DATABASE_URL + JWT_SECRET
npx prisma migrate dev --name init
npm run dev                 # http://localhost:4000/health
npm test                    # fee calc, PIN hash/verify, tokens, simulated payments
```

The test suite covers pure logic only and passes without a database.
Full API reference: [backend/docs/API.md](backend/docs/API.md).

## Demo wallet (DEMO BWP — no cash value)

- **Welcome Bonus:** every new registration is credited **P100.00 DEMO BWP**
  once, with a notification and a `Welcome Bonus` transaction. Admin can
  change the amount for future registrations.
- **Demo deposits:** Add Money shows the fictional recipient `00000000`
  with a unique DEMO reference; confirming only credits simulated DEMO BWP.
  No Orange Money transaction occurs — never send real money.
- **Loan fee simulation:** the admin-configurable fee (default 20%) can be
  simulated as paid from the DEMO wallet balance; insufficient balance
  prompts a demo deposit. It is not a real payment or an approval condition.
- **Demo withdrawals:** minimum **P200**, registered Orange Money number
  only (masked, PIN required to change it), status
  `Demo Withdrawal Completed`. Not redeemable for cash; no money is sent.
- **Accounting:** the backend is the authority when deployed — atomic
  conditional debits (no negative balances), immutable transaction ledger,
  idempotency keys, and a once-only welcome-bonus guard. The static
  GitHub Pages frontend mirrors this in `localStorage` for the sandbox;
  **localStorage can be edited by the device owner and is not secure
  storage or proof of balance** — never treat it as real-money accounting.
- Transaction categories: Welcome Bonus, Demo Deposits, Demo Withdrawals,
  Loan Fee Simulations, Loan Disbursement Simulations, Transfers, Rewards.
