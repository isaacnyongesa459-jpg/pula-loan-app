# Pula Finance Botswana — Frontend (TEST MODE / SANDBOX)

Static PWA, relative paths, works on GitHub Pages. **Simulated money only**:
no real lending, Orange Money, banking licence or payments; the 20% loan fee
(admin-configurable) is a transparent simulation/display only and no upfront
fee is ever collected. Dummy data only; profiles are unverified.

- `index.html` — customer app (welcome/register/login PIN, dashboard, transfer,
  loans, investments/savings, rewards, accounts/favourites, transactions +
  statement download, notifications, profile, help/support, settings)
- `admin.html` — separate demo admin (no password/hardcoded secret; labelled
  sandbox entry), stats, user suspend, loan review, support inbox, config,
  broadcast, deletion requests. Shares `localStorage` (`pula_sandbox_v1`) with
  the customer app on the same origin/browser.
- `assets/js/logic.js` — pure helpers (fee, mask, reference, PIN format,
  transfer outcome) shared by browser + Node tests.
- PINs are SHA-256+salt hashed locally for demo only — not production auth.
- First run: Get Started, or "Load demo data" (demo PIN `1234`).
- Run tests: `node --test tests/` · syntax: `node --check assets/js/app.js`

Limitations: localStorage only (no backend sync), no real SMS/email/payments,
language preference saved without full translation, support replies are
simulated + demo-admin (same browser).
