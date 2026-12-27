# Pula Finance Botswana — Backend (Sandbox)

Node/Express + Prisma/PostgreSQL API. **Test mode only: simulated money, no
real lending, no real Orange Money/banking.** Full endpoint reference,
migration/Render/testing instructions and Botswana production warnings:
[docs/API.md](docs/API.md).

## Quick start

```bash
npm install
cp .env.example .env   # DATABASE_URL, JWT_SECRET, optional admin bootstrap
npx prisma migrate dev --name init
npm run dev            # http://localhost:4000/health
npm test               # node:test pure-logic suite (fee, PIN, token, simulated payments)
```

Without `DATABASE_URL` (or before `npm install`) the server still boots:
`/health` answers with `mode:"sandbox"` and data endpoints return an honest
503 instead of pretending to work.

## Layout

- `src/server.js` — bootstrap, helmet/CORS/rate-limit, health, error handling
- `src/routes.js` — all `/api` routes (auth, wallet, loans, savings, rewards,
  notifications, support, admin RBAC + audit log)
- `src/lib.js` — pure logic, zero dependencies: scrypt PIN hashing,
  HMAC-signed tokens, loan-fee calculation, BW phone normalisation,
  simulated-payment decisions (unit-tested without a database)
- `src/services/paymentService.js` — `PaymentService` abstraction with the
  only provider, `SimulatedOrangeMoneyProvider`; refuses non-simulated
  providers in this sandbox build
- `src/middleware/auth.js` — user session auth + admin RBAC
- `src/db.js` — lazy Prisma client (honest not-configured behaviour)
- `prisma/schema.prisma` — User, Profile, Session, FinancialAccount,
  Beneficiary, LoanApplication, Loan, Repayment, Wallet, Transaction,
  Notification, SupportConversation, SupportMessage, Referral, Reward,
  SavingsAccount, SavingsGoal, AdminUser, AuditLog, AppConfig
- `tests/` — `node --test tests/*.test.js`
