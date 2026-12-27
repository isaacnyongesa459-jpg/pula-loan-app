import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const L = createRequire(import.meta.url)('../assets/js/logic.js');
const FRONTEND = ['index.html', 'admin.html', 'offline.html', 'manifest.webmanifest',
  'service-worker.js', 'icons/icon.svg', 'assets/css/app.css',
  'assets/js/app.js', 'assets/js/admin.js', 'assets/js/logic.js'];

test('required frontend files exist', () => {
  for (const f of [...FRONTEND, 'icons/icon-192.png', 'icons/icon-512.png'])
    assert.ok(fs.existsSync(path.join(root, f)), f);
});

test('Zaka branding and company details everywhere', () => {
  for (const f of FRONTEND) {
    assert.doesNotMatch(read(f), /demo mode|simulated financial/i, f);
  }
  assert.match(read('index.html'), /Zaka/);
  const app = read('assets/js/app.js');
  for (const s of ['Zaka (operated by Zaka Company Limited)',
    'Republic of Botswana', 'zakapulacompany2345@go.ke',
    'mailto:${COMPANY.email}', 'Your Money. Your Opportunities.'])
    assert.ok(app.includes(s), s);
  assert.match(read('assets/js/app.js'), /Your Money\. Your Opportunities\./);
  assert.match(read('assets/js/logic.js'), /root\.ZakaLogic/);
  assert.match(read('icons/icon.svg'), />Z</);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.short_name, 'Zaka');
  assert.equal(manifest.start_url, './index.html');
  assert.match(read('service-worker.js'), /zaka-v9/);
});

test('no demo labels, safeguards retained', () => {
  for (const f of FRONTEND) {
    // The one-time migration must name the old localStorage key to read it.
    assert.doesNotMatch(read(f), /demo mode|simulated financial/i, f);
  }
  // Truthful exceptions that must stay: test destination + licensing disclosure.
  assert.match(read('assets/js/app.js'), /test destination/i);
  assert.match(read('assets/js/app.js'), /Do not send real money to this test number/);
  assert.match(read('assets/js/app.js'), /licensing status[^\n]*not been independently verified/i);
});

test('storage migration legacy keys -> zaka_v1, references ZK', () => {
  for (const f of ['assets/js/app.js', 'assets/js/admin.js']) {
    assert.match(read(f), /'zaka_v1'/, f);
    assert.match(read(f), /pula_sandbox_v1/, f); // legacy read once
    assert.match(read(f), /pula_sandbox_v1/, f); // read once for continuity
    assert.match(read(f), /LEGACY_KEYS\.forEach/, f);
  }
  assert.match(L.reference('ZK', 'abc123'), /^ZK-ABC123$/);
  assert.match(L.reference(undefined, 'abc123'), /^ZK-ABC123$/);
  assert.match(read('assets/js/app.js'), /reference\('ZK'/);
});

test('design: Botswana blue, dark+light, fixed bottom nav, photos', () => {
  const css = read('assets/css/app.css');
  for (const c of ['#062A5E', '#0072CE', '#6EC1E8', '#FFFFFF'])
    assert.ok(css.includes(c), c);
  assert.match(css, /\.bottom-nav\{position:fixed/);
  assert.match(css, /linear-gradient/);
  assert.doesNotMatch(read('index.html'), /(?:src|href)="\//); // relative for GitHub Pages
});

test('homepage: hero, CTAs, how it works, services, security, FAQ, footer', () => {
  const app = read('assets/js/app.js');
  for (const s of ['Financial Opportunities Made Simple.', 'Apply for a Loan',
    'Create an Account', 'How Zaka Works', 'Services', 'Security & privacy',
    'Frequently asked questions', 'Your Money. Your Opportunities.'])
    assert.ok(app.includes(s), s);
  // No invented stats/testimonials
  assert.doesNotMatch(app, /testimonial|trusted by|[\d,]+\+ (users|customers|members)/i);
  // Important-disclosure notice is not on the first/welcome page, but
  // remains on legal/help pages.
  const welcome = app.slice(app.indexOf('function vWelcome()'), app.indexOf('function vHome()'));
  assert.ok(!welcome.includes('licensingDisclosure()'), 'welcome has no disclosure notice');
  assert.ok(!welcome.includes('Important disclosure'), 'welcome has no disclosure text');
  assert.ok((app.match(/\$\{licensingDisclosure\(\)\}/g) || []).length >= 2,
    'disclosure retained on legal/help pages');
});

test('legal pages present with company details, no placeholders or licensed/insured claims', () => {
  const app = read('assets/js/app.js');
  for (const s of ['Terms and Conditions', 'Privacy Policy', 'Loan Agreement',
    'Fees and Charges', 'Withdrawal Policy', 'Deposit Policy',
    'Customer Support Policy', 'Zaka Company Limited', 'Republic of Botswana',
    'zakapulacompany2345@go.ke', 'not been independently verified',
    'no official partnership or affiliation'])
    assert.ok(app.includes(s), s);
  assert.doesNotMatch(app, /\[TO BE COMPLETED/);
  assert.doesNotMatch(app, /fully licensed|licensed (bank|lender)|insured deposits|FSCS|FDIC/i);
});

test('config defaults: promo off, P100 amount, P200 min, 20% fee, test destination', () => {
  assert.deepEqual({ ...L.DEFAULT_CONFIG }, {
    feePercent: 20, promoEnabled: false, promoAmount: 100,
    withdrawalMin: 200, orangeReceivingNumber: '00000000', rewardAmount: 50,
  });
  assert.ok(L.isTestDestination('00000000'));
  assert.ok(!L.isTestDestination('71234567'));
  assert.deepEqual(L.feeBreakdown(1000), { amount: 1000, feePercent: 20, fee: 200, net: 800, totalRepayable: 1000 });
  assert.equal(L.feeBreakdown(500, 10).fee, 50);
});

test('new account journey: P0, no reward unless promo enabled', () => {
  const w = L.createWallet();
  assert.equal(w.balance, 0);
  const off = L.grantJoiningReward(w, 100, false);
  assert.equal(off.granted, false);
  assert.equal(w.balance, 0);
  assert.equal(w.transactions.length, 0);
  const on = L.grantJoiningReward(w, 100, true);
  assert.equal(on.granted, true);
  assert.equal(w.balance, 100);
  assert.equal(L.grantJoiningReward(w, 100, true).duplicate, true); // once only
  assert.equal(w.balance, 100);
});

test('deposit never credits until admin verifies; verify credits once', () => {
  const w = L.createWallet();
  const dep = L.requestDeposit(w, 500, 'dep-1');
  assert.equal(dep.ok, true);
  assert.equal(dep.transaction.status, 'Pending Verification');
  assert.equal(w.balance, 0); // NOT credited on submission
  assert.equal(L.requestDeposit(w, 500, 'dep-1').duplicate, true);
  const v = L.verifyTransaction(w, dep.transaction.id);
  assert.equal(v.ok, true);
  assert.equal(w.balance, 500);
  assert.equal(L.verifyTransaction(w, dep.transaction.id).ok, false); // no double credit
  assert.equal(w.balance, 500);
  // Rejected deposit never credits
  const dep2 = L.requestDeposit(w, 300, 'dep-2');
  assert.equal(L.rejectTransaction(w, dep2.transaction.id).ok, true);
  assert.equal(w.balance, 500);
});

test('withdrawal: min P200, pending, no deduction until processed', () => {
  const w = L.createWallet();
  L.requestDeposit(w, 600, 'd1');
  L.verifyTransaction(w, w.transactions[0].id);
  assert.equal(w.balance, 600);
  assert.equal(L.requestWithdrawal(w, 199, 'w0').ok, false); // below P200 minimum
  assert.equal(L.requestWithdrawal(w, 601, 'w0b').ok, false); // exceeds balance
  const wd = L.requestWithdrawal(w, 200, 'w1');
  assert.equal(wd.ok, true);
  assert.equal(wd.transaction.status, 'Pending Processing');
  assert.equal(w.balance, 600); // NOT deducted at request time
  const p = L.processWithdrawal(w, wd.transaction.id);
  assert.equal(p.ok, true);
  assert.equal(w.balance, 400); // deducted only on processing
  assert.equal(L.processWithdrawal(w, wd.transaction.id).ok, false); // once only
  // Processing fails honestly if balance no longer covers it
  const wd2 = L.requestWithdrawal(w, 400, 'w2');
  const spend = L.requestPayment(w, 'Transfer', 'Transfers', -400, 't1');
  L.verifyTransaction(w, spend.transaction.id);
  assert.equal(w.balance, 0);
  assert.equal(L.processWithdrawal(w, wd2.transaction.id).ok, false);
  assert.equal(w.balance, 0);
});

test('transfers/bills/airtime/savings/rewards stay pending, no fake success', () => {
  const w = L.createWallet();
  L.grantJoiningReward(w, 1000, true);
  for (const [type, cat] of [['Transfer', 'Transfers'], ['Bill payment', 'Bills'],
                             ['Buy Airtime', 'Airtime'], ['Savings deposit', 'Savings']]) {
    const r = L.requestPayment(w, type, cat, -100, type);
    assert.equal(r.transaction.status, 'Pending Verification', type);
    assert.equal(w.balance, 1000, type); // unchanged
  }
  assert.equal(L.requestPayment(w, 'Transfer', 'Transfers', -99999, 'big').ok, false);
  assert.equal(L.paymentOutcome(100, 1000), 'pending'); // never instant success
  assert.equal(L.paymentOutcome(100, 50), 'failed');
  const b = L.walletBreakdown(w.transactions);
  assert.equal(b.pendingVerification, 400);
  assert.equal(b.transfers, 0); // pending not counted as moved money
});

test('loan statuses, masking, PIN, phone, money format', () => {
  assert.deepEqual(L.LOAN_STATUSES, ['Submitted', 'Under Review', 'Approved', 'Rejected']);
  assert.equal(L.mask('123456789'), '••••••789');
  assert.ok(L.isValidPin('1234') && !L.isValidPin('123'));
  assert.deepEqual(L.parsePinHash(L.pinHashFormat('deadbeef', 'salt1')),
    { algo: 'sha256', salt: 'salt1', hash: 'deadbeef' });
  // +267 is the default prefix: the eight remaining digits alone,
  // 267XXXXXXXX and +267XXXXXXXX all normalise the same way, with no
  // restriction on the first of the eight digits.
  for (const input of ['71092161', '26771092161', '+26771092161',
    '+267 71 092 161', '71 092 161'])
    assert.equal(L.normalisePhone(input), '+26771092161', input);
  assert.ok(L.isBotswanaPhone('+26771092161'));
  assert.ok(L.isBotswanaPhone('01234567'));
  assert.equal(L.normalisePhone('01234567'), '+26701234567');
  assert.equal(L.phoneLocalDigits('+26771092161'), '71092161');
  assert.equal(L.phoneLocalDigits('26771092161'), '71092161');
  assert.equal(L.phoneLocalDigits('71092161'), '71092161');
  for (const input of ['', '7109216', '710921611', '+2677109216',
    '+267710921611', '2677109216', '267710921611', '71O92161', '+267'])
    assert.equal(L.isBotswanaPhone(input), false, input);
  assert.equal(L.formatBWP(0), 'P0.00');
  assert.equal(L.formatBWP(1234.5), 'P1,234.50');
  assert.equal(L.savingsProjection(1000, 0, 12, 0).projected, 1000);
  assert.deepEqual(L.TX_CATEGORIES, ['Joining Reward', 'Deposits', 'Withdrawals',
    'Loan Fees', 'Transfers', 'Bills', 'Airtime', 'Savings', 'Rewards', 'Loans']);
});

test('app safeguards copy: pending states, fee not collected, unverified', () => {
  const app = read('assets/js/app.js');
  for (const s of ['Pending Verification', 'Pending Processing',
    'fee is not collected', 'Fee collection is disabled pending authorisation',
    'Identity Unverified', 'no SMS code is sent', 'P0.00',
    'not credited', 'not deducted', 'No guaranteed returns',
    '00000000', 'test destination'])
    assert.ok(app.toLowerCase().includes(s.toLowerCase()), s);
  // registration fields
  for (const s of ['Full name', 'Email', 'Password', 'Orange Money number',
    'Orange Money account holder name', '4-digit PIN'])
    assert.ok(app.includes(s), s);
});

test('admin: verify/process/config/support present', () => {
  const admin = read('assets/js/admin.js');
  for (const s of ['Users', 'Loan review', 'Approve', 'Reject',
    'Payments to verify', 'Withdrawals to process', 'Process withdrawal',
    'orangeReceivingNumber', 'promoEnabled', 'promoAmount', 'withdrawalMin',
    'feePercent', 'Support inbox', 'test destination'])
    assert.ok(admin.toLowerCase().includes(s.toLowerCase()), s);
});

test('redesign: nav, theme toggle, education, about, photos', () => {
  const app = read('assets/js/app.js'), css = read('assets/css/app.css');
  for (const s of ["'home','⌂','Home'", "'loans','▣','Loans'", "'wallet','◉','Wallet'",
    "'transactions','🧾','Transactions'", "'profile','👤','Profile'",
    'Financial education', 'About Zaka', 'data-action="theme"',
    'assets/images/gaborone.webp', 'loading="lazy"', 'IMAGE-CREDITS.md'])
    assert.ok(app.includes(s), s);
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.doesNotMatch(app, /demo-banner|DEMO MODE/);
  assert.ok(fs.existsSync(path.join(root, 'IMAGE-CREDITS.md')));
  // Live-host resilience: Commons fallback for photos, no binary precache,
  // overflow guard, accessible current-page nav.
  assert.ok(app.includes('Special:FilePath'), 'Wikimedia fallback');
  assert.ok(app.includes('aria-current'), 'nav aria-current');
  assert.match(css, /overflow-x:hidden/);
  assert.doesNotMatch(read('service-worker.js'), /\.webp|icon-192\.png/);
  // Stale-cache fix: network-first HTML/JS/CSS, precache bypasses HTTP
  // cache, registration update check + one-time controllerchange reload,
  // versioned asset URLs in every HTML entry point.
  const sw = read('service-worker.js');
  assert.match(sw, /networkFirst/);
  assert.match(sw, /cache: "no-cache"/);
  assert.match(sw, /cache: "reload"/);
  assert.match(sw, /skipWaiting/);
  for (const f of ['assets/js/app.js', 'assets/js/admin.js']) {
    const js = read(f);
    assert.ok(js.includes("register('service-worker.js?v=9',{updateViaCache:'none'})"), f);
    assert.ok(js.includes('reg.update()'), f);
    assert.ok(js.includes("'controllerchange'"), f);
    assert.ok(js.includes('swReloaded'), f);
  }
  for (const f of ['index.html', 'admin.html', 'offline.html'])
    assert.ok(read(f).includes('assets/css/app.css?v=9'), f);
  assert.ok(read('index.html').includes('assets/js/app.js?v=9'));
  assert.ok(read('index.html').includes('assets/js/logic.js?v=9'));
  assert.ok(read('admin.html').includes('assets/js/admin.js?v=9'));
  assert.ok(read('admin.html').includes('assets/js/logic.js?v=9'));
});

test('multi-account: separate people, isolation, logout clears session, no default', () => {
  const store = L.createAccountStore();
  assert.deepEqual(store.accounts, []); // no seeded/default account
  assert.equal(store.session, null);    // nobody logged in by default
  const mk = (id, name, phone, email) => ({ id, user: { id, name, phone, email },
    wallet: 0, transactions: [], loans: [] });
  const a = mk('ZK-ACC-A', 'Person A', '+26771234567', 'a@example.com');
  const b = mk('ZK-ACC-B', 'Person B', '+26772345678', 'b@example.com');
  assert.equal(L.addAccount(store, a).ok, true);
  // Same phone/email cannot register twice; login instead.
  assert.equal(L.addAccount(store, mk('X', 'Copy', '71234567', 'other@example.com')).ok, false);
  assert.equal(L.addAccount(store, mk('Y', 'Copy', '+26779999999', 'A@EXAMPLE.COM')).ok, false);
  // Person A logs in, uses the app; Person B is unaffected.
  L.startSession(store, a.id);
  assert.equal(L.sessionAccount(store).user.name, 'Person A');
  a.wallet = 500; a.transactions.push({ id: 'ZK-1', amount: 500 });
  // Logout fully clears the session -> welcome with Login + Create Account.
  L.clearSession(store);
  assert.equal(store.session, null);
  assert.equal(L.sessionAccount(store), null);
  // A different person creates their own account on the same device.
  assert.equal(L.addAccount(store, b).ok, true);
  L.startSession(store, b.id);
  assert.equal(L.sessionAccount(store).user.name, 'Person B');
  assert.equal(b.wallet, 0);                 // isolated balance
  assert.deepEqual(b.transactions, []);      // isolated history
  assert.equal(a.wallet, 500);               // A's data untouched
  // Login lookup by phone (any format) or email, case-insensitive.
  assert.equal(L.findAccount(store.accounts, '71234567').id, a.id);
  assert.equal(L.findAccount(store.accounts, '+267 71 234 567').id, a.id);
  assert.equal(L.findAccount(store.accounts, 'B@Example.com').id, b.id);
  assert.equal(L.findAccount(store.accounts, '+26770000000'), null);
  const c = mk('ZK-ACC-C', 'Person C', L.normalisePhone('71092161'), 'c@example.com');
  assert.equal(L.addAccount(store, c).ok, true);
  for (const input of ['71092161', '26771092161', '+26771092161'])
    assert.equal(L.findAccount(store.accounts, input).id, c.id, input);
  // App wiring: welcome always offers Login + Create Account, login asks
  // for the person's own number/email (blank, never pre-filled/default),
  // logout clears session and returns to welcome, no auto-login.
  const app = read('assets/js/app.js');
  assert.ok(app.includes('Different people can use Zaka on this device'));
  // Phone fields show +267 by default and ask only for the eight digits
  // after it; login keeps email as an alternative.
  assert.ok(app.includes('class="phone-prefix"'));
  assert.ok(app.includes('> +267</span>') || app.includes('>+267</span>'));
  assert.ok(app.includes("phoneField('Phone','phone'"));
  assert.ok(app.includes("phoneField('Orange Money number','orangeNumber'"));
  assert.ok(app.includes("phoneField('Recipient Orange Money number','number'"));
  assert.ok(app.includes('${loginIdentifierField()}'));
  assert.ok(app.includes('data-phone-or-email="1"'));
  assert.ok(app.includes('bindPhoneInputs()'));
  assert.ok(read('assets/js/admin.js').includes('class="phone-prefix"'));
  assert.ok(app.includes('L.clearSession(DB)'));
  assert.ok(app.includes("go('welcome')"));
  assert.ok(app.includes("view='welcome'"));
  assert.doesNotMatch(app, /Welcome back, \$\{esc\(S\.user/); // no default person on login
  assert.doesNotMatch(app, /phoneField\('Phone','phone','\+267'/); // prefix is visual, not a pre-filled number
  assert.ok(app.includes('An account with this phone number or email already exists'));
});

test('copy/paste disabled: selection off, sensitive fields blocked', () => {
  const css = read('assets/css/app.css');
  assert.match(css, /body\{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none\}/);
  assert.match(css, /input,textarea,select,\[contenteditable="true"\]\{-webkit-user-select:text;user-select:text/);
  assert.match(css, /input\[type="password"\],\.pinbox,\[data-sensitive\]\{-webkit-user-select:none/);
  for (const f of ['assets/js/app.js', 'assets/js/admin.js']) {
    const js = read(f);
    for (const ev of ["'copy'", "'cut'", "'paste'", "'contextmenu'", "'selectstart'", "'dragstart'"])
      assert.ok(js.includes(ev), f + ' ' + ev);
    assert.ok(js.includes('[data-sensitive]'), f);
  }
  // No copy-to-clipboard feature remains.
  assert.doesNotMatch(read('assets/js/app.js'), /clipboard\.writeText|Copy invitation code/);
});
