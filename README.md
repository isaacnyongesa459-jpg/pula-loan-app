# Pula Finance — Your Money. Your Opportunities.

**Pula Finance (operated by Zaka Company Limited)** · Jurisdiction: Republic of Botswana · Official contact email: [zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke)

Pula Finance is a Botswana-inspired wallet and lending application (BWP), with dark/light themes and genuine Botswana photography (see IMAGE-CREDITS.md): accounts with password + PIN,
Orange Money deposits verified by an admin, withdrawals processed by an
admin, internal Pula Finance-to-Pula Finance transfers, loan applications, savings,
rewards points and support.

## How money actually moves (no fake success)

- **Deposits** — the user pays the admin-configured Orange Money receiving
  number and submits a deposit request. It is recorded as
  **`PENDING_VERIFICATION`** and credits **nothing**. An admin checks that
  real funds were received and verifies it; only then is the wallet
  credited, atomically and idempotently (verifying twice credits once).
  Rejection credits nothing. The default receiving number is **`00000000`,
  a flagged test destination — never send real money to it.** An admin
  must configure the real receiving number first
  (`PUT /api/admin/config/orange-money-receiving`); `GET /api/config`
  always reports `isTestDestination` truthfully.
- **Withdrawals** — requests are **`PENDING_PROCESSING`**, minimum
  **P200**, to the user's registered Orange Money number. Nothing is
  deducted at request time. An admin pays out externally and processes
  the request; deduction happens then, atomically with a conditional
  debit that can never take the balance negative. Rejection deducts
  nothing. Pending withdrawals are not reserved against the balance, so
  processing can still fail with `INSUFFICIENT_BALANCE` if funds moved
  meanwhile — the request then stays pending and nothing is deducted.
- **Loan fee** — default **20%** (admin-configurable), calculated and
  displayed in the total repayable amount. **Fee collection is disabled
  and not authorised:** `POST /api/loans/applications/:id/pay-fee` returns
  **403 `FEE_COLLECTION_NOT_AUTHORISED`**, records the fee as
  `NOT_COLLECTED`, and deducts nothing. The fee is never an approval
  condition.
- **Joining reward** — **P100** is credited on registration **only** if an
  admin has both enabled the promotion and flagged it as funded
  (`PUT /api/admin/config/promo`). Both default to **off**, so new
  accounts start at BWP 0.00.
- **Transfers** — internal Pula Finance-to-Pula Finance transfers debit/credit ledger
  balances atomically (PIN required, idempotency keys supported) and
  report success only after the transaction commits. External Orange
  Money sending is **not configured**: it returns 503
  `PROVIDER_NOT_CONFIGURED`, sends nothing and deducts nothing. The
  payment service refuses any real provider without merchant credentials
  in server environment variables.
- **Loans** — approval is a decision only (`PENDING_DISBURSEMENT`, no
  credit). Funds are credited only when an admin confirms actual
  disbursement with an external payment reference. Repayments debit the
  wallet atomically.
- **Identity** — registration takes name, phone, email, password (scrypt)
  and PIN. Verification status defaults to **UNVERIFIED** for users and
  linked accounts and is never upgraded by the API. Account recovery
  creates a hashed, expiring token, but with no email/SMS provider
  configured the API honestly returns
  `RECOVERY_DELIVERY_NOT_CONFIGURED` and sends nothing.

The backend is the accounting authority: atomic conditional debits (no
negative balances), an immutable transaction ledger written only for
movements that actually happened, idempotency keys, admin RBAC
(SUPER_ADMIN / FINANCE_ADMIN / MODERATOR / SUPPORT_ADMIN) and an audit
log. Any frontend-local storage is a cache, never proof of balance.

## Legal / licensing disclosure

> **Brand:** Pula Finance
> **Operator:** Pula Finance (operated by Zaka Company Limited)
> **Jurisdiction:** Republic of Botswana
> **Official contact email:** [zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke)
> **Licensing status: NOT INDEPENDENTLY VERIFIED.** No licensing
> documents were supplied for verification in this update, and no licence
> number, licensing authority or approval date is stated. Company
> operation by Zaka Company Limited must not be confused with a financial
> services licence. Pula Finance does **not** claim to be a licensed bank,
> lender, e-money issuer or payment service provider, and balances are
> **not** claimed to be insured or deposit-protected. No licence,
> authorisation or partnership (including with Orange Money) should be
> represented to users unless independently verified through the relevant
> official authority and recorded here with the confirmed details.
>
> Before operating with real customer funds, the operator must confirm
> with qualified local counsel and the relevant regulators what
> authorisations are required — for Botswana this is expected to include
> microlending / non-bank financial institution regulation (NBFIRA),
> payment-services / e-money rules (Bank of Botswana), a signed Orange
> Money merchant agreement, KYC/AML obligations (Financial Intelligence
> Act), consumer-credit disclosure, and data-protection compliance
> (Data Protection Act 2018). This list is not legal advice and its
> accuracy is not verified.

## Project structure

```
├── index.html, admin.html, assets/, icons/   # static frontend (GitHub Pages)
├── manifest.webmanifest, service-worker.js, offline.html
├── backend/                                  # Node/Express + Prisma/PostgreSQL API (Render)
│   ├── src/
│   │   ├── server.js          # bootstrap, helmet/CORS/rate-limit, /health
│   │   ├── routes.js          # all /api routes incl. admin RBAC + audit log
│   │   ├── lib.js             # pure logic: scrypt password/PIN, HMAC tokens, fee calc
│   │   ├── services/paymentService.js  # manual-verification payments; refuses real provider without merchant credentials
│   │   ├── middleware/auth.js
│   │   └── db.js              # lazy Prisma client (boots without DATABASE_URL)
│   ├── prisma/schema.prisma   # users, wallets, payment requests, promo config, loans…
│   ├── tests/                 # node:test suite (no DB needed)
│   ├── docs/API.md            # full API + deployment + legal/licensing notes
│   └── .env.example
├── render.yaml                # Render Blueprint: web service + Postgres
└── README.md
```

## How it runs

- **Frontend:** static files served by **GitHub Pages**, calling the
  backend API over HTTPS. See [README-FRONTEND.md](README-FRONTEND.md).
- **Backend:** **Render** web service (see `render.yaml`) with Render
  PostgreSQL. Build runs `prisma generate`; start runs
  `prisma migrate deploy` then the server. Health check: `GET /health`.
- **First migration:** run once locally and commit the result —
  `cd backend && npx prisma migrate dev --name init`. Render then applies
  committed migrations with `prisma migrate deploy`. Never run
  `migrate dev` or `db push` in production.

## Environment variables (backend, set in Render — never in GitHub)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (Render provides it). Unset ⇒ `/health` + `/api/config` work, data APIs return honest 503. |
| `JWT_SECRET` | Long random secret signing auth tokens (Render can generate it). |
| `CORS_ORIGIN` | Exact frontend origin(s), comma-separated, e.g. `https://<user>.github.io`. Always set outside local development. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` | Bootstrap super-admin. Hash is scrypt — generate with `node -e "console.log(require('./src/lib').hashSecret('YOUR-PASSWORD'))"` from `backend/`. Never a plain-text password. |
| `ORANGE_MONEY_MERCHANT_ID`, `ORANGE_MONEY_API_KEY` | Future real-provider merchant credentials. Leave empty until a signed merchant agreement exists; without them external payments stay unconfigured. Server-side only. |
| `PORT` | Set by Render automatically (local default 4000). |

Admin-configurable in the database (not env vars): loan fee percent
(default 20, display only), minimum withdrawal (default/floor P200),
Orange Money receiving number (default `00000000` test destination), and
the joining-reward promotion (enabled + funded flags, default off).

## Local development & tests

```bash
cd backend
npm install
cp .env.example .env        # fill in DATABASE_URL + JWT_SECRET
npx prisma migrate dev --name init
npm run dev                 # http://localhost:4000/health
npm test                    # fee calc, promo gate, pending deposit/withdrawal rules, payment-service refusal
```

Full API reference: [backend/docs/API.md](backend/docs/API.md).
