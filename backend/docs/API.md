# Zaka — Backend API

**Zaka — Your Money. Your Opportunities.**

Zaka (operated by Zaka Company Limited) · Jurisdiction: Republic of Botswana · Official contact email: [zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke)

Money movement is manual-verification based and never reports a success
that did not happen:

- Deposits are `PENDING_VERIFICATION` requests; the wallet is credited
  only when an admin verifies receipt of real funds.
- Withdrawals are `PENDING_PROCESSING` requests (minimum P200); the
  wallet is deducted only when an admin processes the payout.
- The loan fee (default 20%, admin-configurable) is calculated and
  displayed only. Fee collection is disabled: pay-fee returns
  403 `FEE_COLLECTION_NOT_AUTHORISED` and deducts nothing.
- The P100 joining reward is credited only when the admin promo config
  is enabled **and** flagged funded (both default off).
- The default Orange Money receiving number `00000000` is a flagged
  **test destination**; config responses say so. External Orange Money
  sending is not configured and never succeeds.
- Identity/account `verificationStatus` defaults to `UNVERIFIED` and is
  never upgraded by this API.

Base URL (local): `http://localhost:4000` · API prefix: `/api`
Auth: `Authorization: Bearer <token>` from login. User and admin tokens
are separate; admin routes enforce role-based access (SUPER_ADMIN,
FINANCE_ADMIN, MODERATOR, SUPPORT_ADMIN). All request bodies are JSON
and validated with zod. Errors look like
`{ "error": "CODE", "message": "..." }` (validation errors add
`issues`). Auth endpoints are rate-limited (30 / 15 min / IP); a global
limit of 600 / 15 min / IP also applies.

If `DATABASE_URL` is not configured the server still boots: `GET /health`
returns 200 with `"database": "not_configured"`, `GET /api/config`
returns defaults (test destination flagged), and every data endpoint
returns an honest **503** `DATABASE_NOT_CONFIGURED`.

## Health & public config

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health`, `/api/health` | – | Brand/tagline, database status, payment-service description, `feeCollectionEnabled:false`, `licensingStatus:"not_verified"`. |
| GET | `/api/config` | – | Loan fee %, fee collection disabled, min withdrawal, joining-reward promo state, `orangeMoneyReceiving {number, isTestDestination, warning}`, licensing note. |

## Auth & profile

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/api/auth/register` | – | `{fullName, phone, email, password (≥8), pin (4–6 digits), referralCode?, orangeMoneyNumber?, orangeMoneyHolder?}`. Password and PIN are scrypt-hashed. Phone normalised to `+267XXXXXXXX` (accepts the eight digits alone, `267XXXXXXXX`, or `+267XXXXXXXX`). Creates UNVERIFIED profile + wallet at BWP 0 (P100 joining reward only if promo enabled+funded). 201. |
| POST | `/api/auth/login` | – | `{phone\|email\|identifier, password}` or `{phone, pin}` → `{token, user}`. |
| POST | `/api/auth/logout` | user | Revokes the session server-side. 204. |
| POST | `/api/auth/recovery/request` | – | `{email\|phone\|identifier}` → 202 `RECOVERY_DELIVERY_NOT_CONFIGURED`, `delivered:false`. A hashed 1-hour token is stored, but **no email/SMS is sent** — no delivery provider is configured, and the response says so. |
| POST | `/api/auth/recovery/reset` | – | `{token, newPassword, newPin?}`. Single-use; revokes all sessions. Works once a delivery channel exists to convey the token. |
| POST | `/api/auth/change-password` | user | `{currentPassword, newPassword}`. |
| GET | `/api/me` | user | User (incl. `verificationStatus`) + profile + wallet. |
| PUT | `/api/me/profile` | user | `{fullName?, email?, dateOfBirth?, address?, city?, employmentStatus?, monthlyIncomeBwp?, idNumber?}`. `verificationStatus` is not accepted. |
| PUT | `/api/me/orange-money` | user | `{number, holder, pin}` update registered payout number (PIN check). Saved UNVERIFIED. |

## Wallet, deposits, withdrawals, transfers

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| GET | `/api/wallet` | user | Balance, breakdown, pending deposit/withdrawal totals (explicitly not in the balance / not yet deducted), masked registered Orange Money, deposit instructions with test-destination flag, min withdrawal. |
| POST | `/api/wallet/deposit` | user | `{amount, senderPhone?, externalReference?, note?, idempotencyKey?}` → 201 `PENDING_VERIFICATION`, `credited:false`, balance unchanged. Response includes the receiving number and `isTestDestination`. |
| POST | `/api/wallet/topup` | user | Alias of deposit: same pending-verification request, never an instant credit. |
| GET | `/api/wallet/deposits` | user | Own deposit requests and their statuses. |
| POST | `/api/wallet/withdraw` | user | `{amount, pin?, idempotencyKey?}` → 201 `PENDING_PROCESSING`, `deducted:false`. Minimum P200 (422 `BELOW_MINIMUM_WITHDRAWAL`), registered payout number required, balance checked at request time but **not reserved**. |
| GET | `/api/wallet/withdrawals` | user | Own withdrawal requests and their statuses. |
| POST | `/api/wallet/transfer` | user | `{recipientPhone, amount, pin, narration?, idempotencyKey?}` internal Zaka-to-Zaka transfer. Atomic conditional debit + credit; success only after commit. 404 unknown recipient, 422 insufficient balance / over limit. |
| POST | `/api/wallet/orange-money/send` | user | Always 503 `PROVIDER_NOT_CONFIGURED` until a real provider with merchant credentials exists. `sent:false`, `deducted:false`. |

Idempotency: repeating a deposit/withdrawal/transfer/repayment with the
same `idempotencyKey` returns the original record with `duplicate:true`
and moves no additional money.

## Beneficiaries & financial accounts

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET / POST | `/api/beneficiaries` | user | POST `{name, phone}` (upserts by phone). |
| DELETE | `/api/beneficiaries/:id` | user | Own records only. |
| GET / POST | `/api/financial-accounts` | user | POST `{kind: ORANGE_MONEY\|BANK\|OTHER, label, accountReference}`. Always saved **UNVERIFIED**, never linked to a real account. |
| DELETE | `/api/financial-accounts/:id` | user | Own records only. |

## Loans (fee displayed, never collected)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/loans/quote?amount=&termMonths=` | user | Principal, fee %, fee, total repayable, monthly repayment, `feeCollectionStatus:"NOT_COLLECTED"`. |
| POST | `/api/loans/apply` | user | `{amount, termMonths (1–60), purpose}` → `PENDING_REVIEW` with fee snapshot. No fee collected, no funds disbursed. |
| GET | `/api/loans/applications` | user | Own applications (+ loan once disbursed). |
| POST | `/api/loans/applications/:id/pay-fee` | user | **403 `FEE_COLLECTION_NOT_AUTHORISED`**. Records `NOT_COLLECTED`, deducts nothing, returns current balance. |
| GET | `/api/loans`, `/api/loans/:id` | user | Own disbursed loans + repayments. |
| POST | `/api/loans/:id/repay` | user | `{amount, pin?, idempotencyKey?}` atomic conditional debit from wallet; loan becomes `PAID` at zero outstanding. |

## Transactions, savings, rewards, notifications, support

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/transactions?limit=&category=&q=` | user | Completed ledger entries only, newest first, max 200. Categories: Joining Reward, Deposits, Withdrawals, Transfers, Loans, Savings, Rewards. |
| GET | `/api/transactions/statement` | user | Balance, total in/out, count — completed entries only; pending requests excluded. |
| GET | `/api/savings` | user | Savings accounts + goals. |
| POST | `/api/savings/accounts` | user | `{label}` |
| POST | `/api/savings/accounts/:id/deposit` · `/withdraw` | user | `{amount}` wallet ⇄ savings, atomic conditional debit of the source. |
| POST | `/api/savings/goals` | user | `{title, targetBwp, targetDate?}` |
| POST | `/api/savings/goals/:id/contribute` | user | `{amount}` from wallet, atomic conditional debit. |
| GET | `/api/rewards` | user | Points + referrals + own referral code. Points are not cash and not convertible. |
| GET | `/api/notifications` | user | Latest 100 + unread count. |
| POST | `/api/notifications/:id/read` · `/api/notifications/read-all` | user | |
| GET / POST | `/api/support/conversations` | user | POST `{subject, message}`. |
| POST | `/api/support/conversations/:id/messages` | user | `{message}`; 422 if closed. |

## Admin (RBAC + audit log)

Bootstrap: set `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH` (scrypt hash, see
`.env.example`) for the first SUPER_ADMIN login, or create `AdminUser`
rows. Every money-affecting admin action is audit-logged.

| Method | Path | Roles | Notes |
|---|---|---|---|
| POST | `/api/admin/auth/login` | – | `{email, password}` → admin token. 503 if no admin configured. |
| GET | `/api/admin/stats` | any admin | Real database counts/totals incl. pending deposits/withdrawals and full config. |
| GET | `/api/admin/users?q=` | any admin | Search name/phone/email; verification status + balance. |
| POST | `/api/admin/users/:id/suspend` · `/activate` | SUPER_ADMIN, MODERATOR | Suspend also revokes sessions. |
| GET | `/api/admin/deposits?status=` | any admin | Deposit requests with user, claimed external reference, destination/test flag. |
| POST | `/api/admin/deposits/:id/verify` | SUPER_ADMIN, FINANCE_ADMIN | `{confirmReceived:true, externalReference?, note?}`. Credits atomically + idempotently (repeat verify returns `duplicate:true`, no second credit). Only from `PENDING_VERIFICATION`. |
| POST | `/api/admin/deposits/:id/reject` | SUPER_ADMIN, FINANCE_ADMIN | `{reason}`. No credit. |
| GET | `/api/admin/withdrawals?status=` | any admin | Withdrawal requests with payout number. |
| POST | `/api/admin/withdrawals/:id/process` | SUPER_ADMIN, FINANCE_ADMIN | `{confirmPaid:true, externalReference}`. Atomic conditional deduction (422 + still pending if balance no longer covers it); repeat process returns `duplicate:true`, no second deduction. |
| POST | `/api/admin/withdrawals/:id/reject` | SUPER_ADMIN, FINANCE_ADMIN | `{reason}`. No deduction. |
| GET | `/api/admin/loan-applications?status=` | any admin | With applicant summary. |
| POST | `/api/admin/loan-applications/:id/review` | SUPER_ADMIN, FINANCE_ADMIN | `{decision: APPROVED\|REJECTED, note?}`. Approval sets `PENDING_DISBURSEMENT` and credits **nothing**; fee stays `NOT_COLLECTED`. |
| POST | `/api/admin/loan-applications/:id/disburse` | SUPER_ADMIN, FINANCE_ADMIN | `{confirmDisbursed:true, externalPaymentReference}`. Creates the loan and credits the principal atomically/idempotently. |
| GET | `/api/admin/config` | any admin | Fee %, min withdrawal, promo state, receiving number + test flag, licensing status. |
| PUT | `/api/admin/config/loan-fee` | SUPER_ADMIN, FINANCE_ADMIN | `{loanFeePercent: 0–100}`. New applications only; display/calculation only, collection stays disabled. |
| PUT | `/api/admin/config/wallet` | SUPER_ADMIN, FINANCE_ADMIN | `{minWithdrawalBwp}` (≥ P200; the floor cannot be lowered). |
| PUT | `/api/admin/config/promo` | SUPER_ADMIN, FINANCE_ADMIN | `{enabled?, funded?, amountBwp?}`. Joining reward pays new registrations only when enabled **and** funded. |
| PUT | `/api/admin/config/orange-money-receiving` | SUPER_ADMIN, FINANCE_ADMIN | `{number}` real receiving number, or `00000000` to restore the flagged test destination. |
| GET | `/api/admin/transactions?type=` | any admin | Completed ledger entries with categories/references. |
| POST | `/api/admin/admins` | SUPER_ADMIN | `{email, fullName, password (≥10), role}`. |
| GET | `/api/admin/support/conversations` | any admin | |
| POST | `/api/admin/support/conversations/:id/messages` · `/close` | any admin | |
| GET | `/api/admin/audit-logs` | SUPER_ADMIN | Latest 200. |

## Local development, migrations, testing

```bash
cd backend
npm install
cp .env.example .env        # set DATABASE_URL + JWT_SECRET (+ admin bootstrap)
npx prisma migrate dev --name init   # first migration, local only; commit it
npm run dev                  # http://localhost:4000/health
npm test                     # pure-logic tests, no DB needed
npm run check                # syntax-check all backend source files
```

Production/Render migration step (never `migrate dev` or `db push` in
production):

```bash
npx prisma migrate deploy
```

`render.yaml` at the repo root provisions the `zaka-backend` web service
+ `zaka-db` Postgres, runs `prisma generate` at build and
`prisma migrate deploy` before start. In Render set `CORS_ORIGIN` to the
exact frontend origin and `ADMIN_EMAIL` / `ADMIN_PASSWORD_HASH`
(scrypt hash) in environment variables — never in GitHub. Leave
`ORANGE_MONEY_MERCHANT_ID` / `ORANGE_MONEY_API_KEY` empty until a signed
merchant agreement exists.

First-run checklist after deploy:

1. `GET /health` → `database:"configured"`.
2. Sign in as bootstrap admin; `GET /api/admin/config` shows the
   receiving number as the flagged test destination.
3. Set the real Orange Money receiving number via
   `PUT /api/admin/config/orange-money-receiving` before accepting
   deposits, and confirm `GET /api/config` then reports
   `isTestDestination:false`.
4. Decide on the joining-reward promo; leave it disabled/unfunded unless
   it is genuinely funded.
5. Register a test user, submit a deposit, verify it as admin, and
   confirm the balance changes only at verification. Request a
   withdrawal of at least P200 and confirm the balance changes only at
   processing.

## Legal / licensing disclosure

> **Brand:** Zaka
> **Operator:** Zaka (operated by Zaka Company Limited)
> **Jurisdiction:** Republic of Botswana
> **Official contact email:** [zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke)
> **Licensing status: NOT INDEPENDENTLY VERIFIED.** No licensing
> documents were supplied for verification in this update, and no licence
> number, licensing authority or approval date is stated. Company
> operation by Zaka Company Limited must not be confused with a financial
> services licence. Zaka does not claim to be a licensed bank,
> lender, e-money issuer or payment service provider, and wallet balances
> are not claimed to be insured or deposit-protected. No licence,
> authorisation or Orange Money partnership may be represented to users
> unless independently verified through the relevant official authority
> and recorded here with the confirmed details.

Before operating with real customer funds the operator must confirm with
qualified local counsel and the relevant regulators what authorisations
are required. For Botswana that is expected to include, at minimum (not
legal advice; accuracy not verified):

- **Licensing:** microlending / non-bank financial institutions (NBFIRA);
  deposit-taking, e-money and payment services (Bank of Botswana).
  Lending or holding customer funds without the right licence is unlawful.
- **Orange Money / banks:** a signed merchant/API agreement, their KYC,
  limits, reconciliation and dispute processes. Never collect Orange
  Money PINs. Merchant credentials belong in server env vars only.
- **KYC/AML:** Financial Intelligence Act obligations — verified
  identity, customer due diligence, transaction monitoring, suspicious
  transaction reporting. This API verifies nobody by default.
- **Consumer credit:** clear disclosure of total cost of credit, fees
  and repayment terms. Fee collection is disabled in this codebase and
  must not be enabled without authorisation and legal review.
- **Data protection:** Botswana Data Protection Act 2018 — lawful basis,
  consent, safeguards, breach notification; encrypt sensitive
  identifiers at rest, minimise collection, never store card/PIN data.
- **Security:** strong unique secrets in server env vars only, HTTPS
  everywhere, exact CORS origins, dependency patching, backups, audit
  logs, penetration testing, incident-response plan.
