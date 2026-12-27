# Pula Finance — Frontend integration notes

**Your Money. Your Opportunities.** Static PWA with relative paths,
hosted on GitHub Pages, calling the Pula Finance backend API over HTTPS
(see [backend/docs/API.md](backend/docs/API.md)).

The frontend must present money movement exactly as the backend reports
it — never as instant or guaranteed:

- **Deposits** are `PENDING_VERIFICATION` until an admin verifies
  receipt. Show the admin-configured Orange Money receiving number from
  `GET /api/config`; while `isTestDestination` is true (`00000000`),
  warn clearly: **test destination — do not send real money.** Never
  show a deposit as credited before the backend status is `VERIFIED`.
- **Withdrawals** are `PENDING_PROCESSING` (minimum P200) and deduct
  nothing until an admin processes them. Never show one as paid before
  the backend status is `COMPLETED`.
- **Loan fee** (default 20%) is calculated and displayed in the total
  repayable amount only. Fee collection is disabled; do not offer a
  pay-fee action that implies payment — the backend returns
  403 `FEE_COLLECTION_NOT_AUTHORISED`.
- **Joining reward** (P100) exists only when `GET /api/config` reports
  the promo enabled and funded; otherwise do not advertise it.
- **External Orange Money sending** is not configured; surface the
  backend's `PROVIDER_NOT_CONFIGURED` response honestly.
- **Auth** is name + phone + email + password + PIN; verification status
  is UNVERIFIED and must be shown as such. Account recovery delivery is
  not configured — say so; never claim an email/SMS was sent.
- **Company:** Pula Finance (operated by Zaka Company Limited), Republic
  of Botswana, [zakapulacompany2345@go.ke](mailto:zakapulacompany2345@go.ke).
- **Licensing:** status has not been independently verified and no licence
  details are stated. Never present Pula Finance as licensed, insured, or
  affiliated/in partnership with Orange Money.
  See the legal disclosure in [README.md](README.md).

The backend ledger is the accounting authority. Anything cached in
`localStorage` is a display cache only — it can be edited by the device
owner and is not proof of balance. PINs/passwords must only ever be sent
to the backend over HTTPS and never stored in the frontend.

- `index.html` — customer app; `admin.html` — admin app (separate admin
  login with role-based access enforced by the backend; no admin secret
  in frontend code).
- Run frontend tests: `node --test tests/` ·
  syntax: `node --check assets/js/app.js`
