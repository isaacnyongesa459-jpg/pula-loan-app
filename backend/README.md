# Pula Finance — Backend

**Your Money. Your Opportunities.** Node/Express + Prisma/PostgreSQL API.

Money movement is manual-verification based: deposits are
`PENDING_VERIFICATION` until an admin verifies receipt (only then
credited, atomically/idempotently), withdrawals are
`PENDING_PROCESSING` (minimum P200) until an admin processes them (only
then deducted, atomically, never negative), the 20% loan fee is
calculated/displayed only with collection disabled
(403 `FEE_COLLECTION_NOT_AUTHORISED`), the P100 joining reward pays only
when the admin promo is enabled and funded (default off), and the
default Orange Money receiving number `00000000` is a flagged test
destination. Pula Finance is operated by Zaka Company Limited in the
Republic of Botswana (official contact email:
[zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke)). Licensing
status has not been independently verified — see the legal disclosure in
[docs/API.md](docs/API.md), which also has the full endpoint reference,
migration/Render instructions and first-run checklist.

## Quick start

```bash
npm install
cp .env.example .env   # DATABASE_URL, JWT_SECRET, optional admin bootstrap
npx prisma migrate dev --name init
npm run dev            # http://localhost:4000/health
npm test               # node:test pure-logic suite
npm run check          # syntax-check backend sources
```

Without `DATABASE_URL` (or before `npm install`) the server still boots:
`/health` and `/api/config` answer (test destination flagged) and data
endpoints return an honest 503 instead of pretending to work.

## Layout

- `src/server.js` — bootstrap, helmet/CORS/rate-limit, health, error handling
- `src/routes.js` — all `/api` routes (auth, wallet, deposits/withdrawals,
  loans, savings, rewards, notifications, support, admin RBAC + audit log)
- `src/lib.js` — pure logic, zero dependencies: scrypt password/PIN
  hashing, HMAC tokens, loan-fee calculation, promo gate, pending
  deposit/withdrawal validation, BW phone normalisation (unit-tested
  without a database)
- `src/services/paymentService.js` — manual-verification payment service;
  refuses a real provider without merchant credentials in server env vars
- `src/middleware/auth.js` — user session auth + admin RBAC
- `src/db.js` — lazy Prisma client (honest not-configured behaviour)
- `prisma/schema.prisma` — User, Profile, Session, RecoveryToken,
  FinancialAccount, Beneficiary, LoanApplication, Loan, Repayment,
  Wallet, Transaction, PaymentRequest, PromoConfig, Notification,
  SupportConversation, SupportMessage, Referral, Reward,
  SavingsAccount, SavingsGoal, AdminUser, AuditLog, AppConfig
- `tests/` — `node --test tests/*.test.js`
