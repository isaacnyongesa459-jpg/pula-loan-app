# Pula Finance Botswana — Backend API (Sandbox)

> **TEST MODE / SANDBOX.** All money is simulated. There is no real lending,
> no real Orange Money or banking integration, and no real balance anywhere.
> The loan fee (default **20%**, admin-configurable) is a simulation added to
> the total repayable amount; it is **never collected upfront**. Identity and
> financial accounts are **UNVERIFIED** and this API never marks them verified.

Base URL (local): `http://localhost:4000` · API prefix: `/api`
Auth: `Authorization: Bearer <token>` from login. User and admin tokens are
separate; admin routes enforce role-based access (SUPER_ADMIN, FINANCE_ADMIN,
MODERATOR, SUPPORT_ADMIN). All request bodies are JSON and validated with zod.
Errors look like `{ "error": "CODE", "message": "..." }` (validation errors
add `issues`). Auth endpoints are rate-limited (30 / 15 min / IP); a global
limit of 600 / 15 min / IP also applies.

If `DATABASE_URL` is not configured the server still boots: `GET /health`
returns 200 with `"database": "not_configured"` and every data endpoint
returns an honest **503** `DATABASE_NOT_CONFIGURED`.

## Health

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health`, `/api/health` | – | `{status, mode:"sandbox", simulatedMoney:true, realLending:false, realPayments:false, database, payments}` |

## Auth & profile

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/api/auth/register` | – | `{fullName, phone, pin (4–6 digits), email?, referralCode?}`. Phone normalised to `+2677XXXXXXX`. Creates profile (UNVERIFIED), sandbox wallet with simulated starting balance, savings account. 201. |
| POST | `/api/auth/login` | – | `{phone, pin}` → `{token, user}`. PIN checked against scrypt hash. |
| POST | `/api/auth/logout` | user | Revokes the session server-side. 204. |
| GET | `/api/me` | user | User + profile + simulated wallet. |
| PUT | `/api/me/profile` | user | `{fullName?, email?, dateOfBirth?, address?, city?, employmentStatus?, monthlyIncomeBwp?, idNumber?}`. `verificationStatus` is not accepted — unverified stays UNVERIFIED. |

## Wallet & simulated payments

All of these move **simulated** balances only, via the `PaymentService`
abstraction (`SimulatedOrangeMoneyProvider`; the service refuses any
non-simulated provider in this build).

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| GET | `/api/wallet` | user | DEMO BWP balance + breakdown (welcome bonus/deposits/withdrawals/loan fees/disbursements) + masked registered Orange Money. |
| POST | `/api/wallet/deposit` | user | `{amount, idempotencyKey?}` demo deposit to fictional `00000000`; simulated credit only. |
| POST | `/api/wallet/withdraw` | user | `{amount, idempotencyKey?}` demo withdrawal, min P200, registered number only, status `Demo Withdrawal Completed`, not redeemable. |
| PUT | `/api/me/orange-money` | user | `{number, holder, pin}` update registered demo Orange Money number (PIN check). |
| POST | `/api/loans/applications/:id/pay-fee` | user | Pay simulated loan fee from DEMO wallet (atomic debit, idempotent). |
| PUT | `/api/admin/config/wallet` | admin | `{welcomeBonusBwp?, minDemoWithdrawalBwp?}`. |
| GET | `/api/admin/transactions` | admin | All demo transactions with categories/references (`?type=` filter). |
| POST | `/api/wallet/topup` | user | `{amount}` simulated top-up. |
| POST | `/api/wallet/transfer` | user | `{recipientPhone, amount, narration?}` to another sandbox user. 404 if no sandbox account, 422 on insufficient simulated balance / limit. |
| POST | `/api/wallet/orange-money/send` | user | `{recipientPhone, amount, narration?}` **simulated** Orange Money send — never contacts Orange. Failures are recorded as `SIMULATED_FAILED` transactions. |

## Beneficiaries & financial accounts

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET / POST | `/api/beneficiaries` | user | POST `{name, phone}` (upserts by phone). |
| DELETE | `/api/beneficiaries/:id` | user | Own records only. |
| GET / POST | `/api/financial-accounts` | user | POST `{kind: ORANGE_MONEY\|BANK\|OTHER, label, accountReference}`. Labels only, always saved **UNVERIFIED**, never linked to a real account. |
| DELETE | `/api/financial-accounts/:id` | user | Own records only. |

## Loans (simulated)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/loans/quote?amount=&termMonths=` | user | Fee calculation at the current admin-configured percent. |
| POST | `/api/loans/apply` | user | `{amount, termMonths (1–60), purpose}` → `PENDING_REVIEW` application with fee snapshot. No upfront fee. |
| GET | `/api/loans/applications` | user | Own applications (+ loan if approved). |
| GET | `/api/loans`, `/api/loans/:id` | user | Own simulated loans + repayments. |
| POST | `/api/loans/:id/repay` | user | `{amount}` from simulated wallet; loan becomes `PAID` at zero outstanding. |

## Transactions, savings, rewards, notifications, support

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/transactions?limit=` | user | Newest first, max 200. Signed amounts, `simulated:true`. |
| GET | `/api/transactions/statement` | user | Balance, total in/out, count (simulated). |
| GET | `/api/savings` | user | Savings accounts + goals. |
| POST | `/api/savings/accounts` | user | `{label}` |
| POST | `/api/savings/accounts/:id/deposit` · `/withdraw` | user | `{amount}` wallet ⇄ savings (simulated). |
| POST | `/api/savings/goals` | user | `{title, targetBwp, targetDate?}` |
| POST | `/api/savings/goals/:id/contribute` | user | `{amount}` from simulated wallet. |
| GET | `/api/rewards` | user | Points + referrals + own referral code. Points are not cash. |
| GET | `/api/notifications` | user | Latest 100 + unread count. |
| POST | `/api/notifications/:id/read` · `/api/notifications/read-all` | user | |
| GET / POST | `/api/support/conversations` | user | POST `{subject, message}`. |
| POST | `/api/support/conversations/:id/messages` | user | `{message}`; 422 if closed. |

## Admin

Bootstrap: set `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH` (scrypt hash, see
`.env.example`) for the first SUPER_ADMIN login, or create `AdminUser` rows.
Admin actions are written to the audit log.

| Method | Path | Roles | Notes |
|---|---|---|---|
| POST | `/api/admin/auth/login` | – | `{email, password}` → admin token. 503 if no admin configured. |
| GET | `/api/admin/stats` | any admin | Counts + simulated totals from the database only. |
| GET | `/api/admin/users?q=` | any admin | Search name/phone/email; shows verification + simulated balance. |
| POST | `/api/admin/users/:id/suspend` · `/activate` | SUPER_ADMIN, MODERATOR | Suspend also revokes sessions. |
| GET | `/api/admin/loan-applications?status=` | any admin | With applicant summary. |
| POST | `/api/admin/loan-applications/:id/review` | SUPER_ADMIN, FINANCE_ADMIN | `{decision: APPROVED\|REJECTED, note?}`. Approval creates the simulated loan and credits the sandbox wallet; fee stays in total repayable, nothing collected upfront. |
| GET | `/api/admin/config` | any admin | Current simulated loan fee percent. |
| PUT | `/api/admin/config/loan-fee` | SUPER_ADMIN, FINANCE_ADMIN | `{loanFeePercent: 0–100}`. New applications only; existing keep their snapshot. |
| POST | `/api/admin/admins` | SUPER_ADMIN | `{email, fullName, password (≥10), role}`. |
| GET | `/api/admin/support/conversations` | any admin | |
| POST | `/api/admin/support/conversations/:id/messages` · `/close` | any admin | |
| GET | `/api/admin/audit-logs` | SUPER_ADMIN | Latest 200. |

## Local development, migrations, testing

```bash
cd backend
npm install
cp .env.example .env        # set DATABASE_URL + JWT_SECRET (+ admin bootstrap)
npx prisma migrate dev --name init   # first migration, local only
npm run dev                  # http://localhost:4000/health
npm test                     # pure-logic tests, no DB / node_modules needed for the logic itself
```

Production/Render migration step (never `migrate dev` in production):

```bash
npx prisma migrate deploy
```

`render.yaml` at the repo root provisions the web service + Postgres and runs
`prisma generate` at build and `prisma migrate deploy` before start. Set
`CORS_ORIGIN` to the exact GitHub Pages origin and `ADMIN_EMAIL` /
`ADMIN_PASSWORD_HASH` in Render environment variables (never in GitHub).

## Production warnings (Botswana) — read before any real use

This sandbox must **not** be presented as a real lender or payment service.
Going live with real money in Botswana would require, at minimum (not legal
advice — engage Botswana counsel and the regulators):

- **Licensing:** microlending is regulated by **NBFIRA** (Non-Bank Financial
  Institutions Regulatory Authority); deposit-taking / e-money / payment
  services fall under the **Bank of Botswana** (Banking Act, National
  Clearance and Settlement Systems Act and e-money/payment-services rules).
  Lending or holding customer funds without the right licence is unlawful.
- **Orange Money / banks:** real integration needs a signed merchant/API
  agreement with Orange Botswana (or the relevant bank), their KYC, limits,
  reconciliation and dispute processes. Never collect Orange Money PINs.
- **KYC/AML:** Financial Intelligence Act obligations — verified identity
  (Omang), customer due diligence, transaction monitoring, suspicious
  transaction reporting. This sandbox verifies nobody.
- **Consumer credit:** clear disclosure of total cost of credit, fees and
  repayment terms; no upfront-fee practices that mislead borrowers.
- **Data protection:** Botswana Data Protection Act 2018 — lawful basis,
  consent, security safeguards, breach notification; encrypt sensitive
  identifiers at rest, minimise collection, never store card/PIN data.
- **Security:** strong unique secrets in server env vars only, HTTPS
  everywhere, exact CORS origins, dependency patching, backups, audit logs,
  penetration testing, and a real incident-response plan.
