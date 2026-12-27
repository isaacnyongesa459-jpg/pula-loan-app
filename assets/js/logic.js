/* Zaka — Your Money. Your Opportunities.
   Pure logic shared by the customer app and admin.
   Truthful local-mode rules: nothing credits or debits a balance on a
   customer action alone. Deposits and other payments stay
   "Pending Verification" and withdrawals stay "Pending Processing"
   until an admin verifies/processes them. Server verification is the
   authority once the backend is deployed. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZakaLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_CONFIG = {
    feePercent: 20,               // loan fee %, shown transparently, not collected
    promoEnabled: false,          // joining reward is OFF unless admin enables it
    promoAmount: 100,             // P100 joining reward when promoEnabled
    withdrawalMin: 200,           // minimum withdrawal P200
    orangeReceivingNumber: '00000000', // admin-configurable; test destination
    rewardAmount: 50
  };

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function feeBreakdown(amount, feePercent) {
    var a = Math.max(0, Number(amount) || 0);
    var pct = feePercent == null ? DEFAULT_CONFIG.feePercent : Math.max(0, Number(feePercent) || 0);
    var fee = round2(a * pct / 100);
    return { amount: a, feePercent: pct, fee: fee, net: round2(a - fee), totalRepayable: a };
  }

  function mask(value, visible) {
    var s = String(value == null ? '' : value).replace(/\s+/g, '');
    var v = visible == null ? 3 : visible;
    if (!s) return '—';
    if (s.length <= v) return '•'.repeat(s.length);
    return '•'.repeat(Math.max(3, s.length - v)) + s.slice(-v);
  }
  function maskPhone(p) { var s = String(p || ''); return s.length > 6 ? s.slice(0, 4) + ' ••• ' + s.slice(-3) : mask(s, 3); }

  function reference(prefix, seed) {
    var base = seed != null ? String(seed) : (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
    return (prefix || 'ZK') + '-' + base.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  }

  function isValidPin(pin) { return /^\d{4}$/.test(String(pin || '')); }
  function pinHashFormat(hash, salt) { return 'sha256$' + salt + '$' + hash; }
  function parsePinHash(stored) {
    var p = String(stored || '').split('$');
    return p.length === 3 && p[0] === 'sha256' ? { algo: p[0], salt: p[1], hash: p[2] } : null;
  }
  /* Botswana numbers are stored as +267 followed by exactly eight digits.
     The UI shows +267 as the default prefix, so accept the eight remaining
     digits on their own as well as 267XXXXXXXX and +267XXXXXXXX. The first
     of the eight digits is not restricted. */
  function botswanaPhoneDigits(p) {
    var s = String(p == null ? '' : p).trim().replace(/[\s().-]/g, '');
    if (s.startsWith('+267')) s = s.slice(4);
    else if (/^267\d{8}$/.test(s)) s = s.slice(3);
    return /^\d{8}$/.test(s) ? s : null;
  }
  function isBotswanaPhone(p) { return botswanaPhoneDigits(p) !== null; }
  function normalisePhone(p) {
    var digits = botswanaPhoneDigits(p);
    return digits ? '+267' + digits : String(p == null ? '' : p).trim();
  }
  /* Value shown beside the fixed +267 prefix. Existing full numbers are
     reduced to their eight local digits; incomplete values are preserved
     (minus a recognised prefix) so the user can correct them. */
  function phoneLocalDigits(p) {
    var digits = botswanaPhoneDigits(p);
    if (digits) return digits;
    var s = String(p == null ? '' : p).trim().replace(/[\s().-]/g, '');
    if (s.startsWith('+267')) s = s.slice(4);
    else if (s.startsWith('267') && s.length > 8) s = s.slice(3);
    return s.replace(/\D/g, '');
  }

  function formatBWP(n) {
    var v = Number(n) || 0;
    return (v < 0 ? '-P' : 'P') + Math.abs(v).toLocaleString('en-BW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  var formatMoney = formatBWP;

  /* The default receiving number is a test destination, never a real
     account. Wherever it is shown it must be identified as such. */
  function isTestDestination(number) {
    return String(number == null ? '' : number).replace(/\D/g, '') === '00000000';
  }

  function savingsProjection(principal, monthly, months, annualRatePct) {
    var bal = Number(principal) || 0, m = Number(monthly) || 0, r = (Number(annualRatePct) || 0) / 100 / 12;
    for (var i = 0; i < (Number(months) || 0); i++) bal = bal * (1 + r) + m;
    var contributed = (Number(principal) || 0) + m * (Number(months) || 0);
    return { projected: round2(bal), contributed: contributed, growth: round2(bal - contributed) };
  }

  var TX_CATEGORIES = ['Joining Reward', 'Deposits', 'Withdrawals', 'Loan Fees',
    'Transfers', 'Bills', 'Airtime', 'Savings', 'Rewards', 'Loans'];
  var LOAN_STATUSES = ['Submitted', 'Under Review', 'Approved', 'Rejected'];

  /* Breakdown counts only verified/completed movements. Pending items are
     reported separately and never counted as money received or sent. */
  function walletBreakdown(transactions) {
    var out = { joiningReward: 0, deposits: 0, withdrawals: 0, loanFees: 0,
      transfers: 0, bills: 0, airtime: 0, savings: 0, rewards: 0,
      pendingVerification: 0, pendingProcessing: 0 };
    (transactions || []).forEach(function (t) {
      var a = Math.abs(Number(t.amount) || 0), st = String(t.status || '');
      if (/pending verification/i.test(st)) { out.pendingVerification = round2(out.pendingVerification + a); return; }
      if (/pending processing/i.test(st)) { out.pendingProcessing = round2(out.pendingProcessing + a); return; }
      if (!/verified|completed|credited/i.test(st)) return;
      if (t.category === 'Joining Reward') out.joiningReward = round2(out.joiningReward + a);
      else if (t.category === 'Deposits') out.deposits = round2(out.deposits + a);
      else if (t.category === 'Withdrawals') out.withdrawals = round2(out.withdrawals + a);
      else if (t.category === 'Loan Fees') out.loanFees = round2(out.loanFees + a);
      else if (t.category === 'Transfers') out.transfers = round2(out.transfers + a);
      else if (t.category === 'Bills') out.bills = round2(out.bills + a);
      else if (t.category === 'Airtime') out.airtime = round2(out.airtime + a);
      else if (t.category === 'Savings') out.savings = round2(out.savings + a);
      else if (t.category === 'Rewards') out.rewards = round2(out.rewards + a);
    });
    return out;
  }

  function validateWithdrawal(amount, balance, min) {
    var a = Number(amount), m = min == null ? DEFAULT_CONFIG.withdrawalMin : Number(min);
    if (!Number.isFinite(a) || a <= 0) return { ok: false, error: 'Enter a valid withdrawal amount.' };
    if (a < m) return { ok: false, error: 'Minimum withdrawal is ' + formatBWP(m) + '.' };
    if (round2(a) > round2(balance)) return { ok: false, error: 'Amount exceeds your available balance of ' + formatBWP(balance) + '.' };
    return { ok: true, amount: round2(a) };
  }
  function validatePayment(amount, balance) {
    var a = Number(amount);
    if (!Number.isFinite(a) || a <= 0) return { ok: false, error: 'Enter a valid amount.' };
    if (round2(a) > round2(balance)) return { ok: false, error: 'Amount exceeds your available balance of ' + formatBWP(balance) + '.' };
    return { ok: true, amount: round2(a) };
  }
  /* A customer payment request is never an instant success. */
  function paymentOutcome(amount, balance) {
    return validatePayment(amount, balance).ok ? 'pending' : 'failed';
  }

  /* --- Local wallet journey. Balances change only on admin verification,
         admin processing, or an admin-enabled joining reward. --- */
  function createWallet() { return { balance: 0, joiningRewardGranted: false, transactions: [], seenKeys: {} }; }

  function recordTx(w, key, type, category, amount, status, desc) {
    if (key && w.seenKeys[key]) return { duplicate: true, transaction: w.seenKeys[key], balance: w.balance };
    var t = { id: reference('ZK', key || undefined), type: type, category: category,
      amount: round2(amount), status: status, desc: desc || type,
      date: new Date().toISOString(), idempotencyKey: key || null };
    w.transactions.unshift(t);
    if (key) w.seenKeys[key] = t;
    return { duplicate: false, transaction: t, balance: w.balance };
  }

  /* Joining reward: credited ONLY when admin config promoEnabled is true. */
  function grantJoiningReward(w, amount, promoEnabled) {
    if (!promoEnabled) return { ok: false, granted: false, balance: w.balance };
    if (w.joiningRewardGranted) return { ok: true, granted: false, duplicate: true, balance: w.balance };
    w.joiningRewardGranted = true;
    var a = round2(amount == null ? DEFAULT_CONFIG.promoAmount : amount);
    w.balance = round2(w.balance + a);
    var r = recordTx(w, 'joining-reward', 'Joining Reward', 'Joining Reward', a, 'Credited',
      'Joining reward credited under an admin-enabled promotion.');
    return Object.assign({ ok: true, granted: true }, r);
  }

  /* Deposit request: recorded as Pending Verification, balance untouched. */
  function requestDeposit(w, amount, key) {
    var a = Number(amount);
    if (!Number.isFinite(a) || a <= 0) return { ok: false, error: 'Enter a valid deposit amount.' };
    return Object.assign({ ok: true }, recordTx(w, key, 'Deposit', 'Deposits', round2(a),
      'Pending Verification', 'Deposit awaiting verification. Balance is credited only after verification.'));
  }

  /* Withdrawal request: checked against balance, NOT deducted. Funds are
     reserved/deducted only when an admin processes the request. */
  function requestWithdrawal(w, amount, key, min) {
    if (key && w.seenKeys[key]) return { ok: true, duplicate: true, transaction: w.seenKeys[key], balance: w.balance };
    var v = validateWithdrawal(amount, w.balance, min);
    if (!v.ok) return v;
    return Object.assign({ ok: true }, recordTx(w, key, 'Withdrawal', 'Withdrawals', -v.amount,
      'Pending Processing', 'Withdrawal request awaiting processing. No funds have been sent or deducted yet.'));
  }

  /* Transfers, bills, airtime, savings moves, rewards, repayments:
     recorded as Pending Verification, balance untouched. */
  function requestPayment(w, type, category, signedAmount, key, desc) {
    var a = round2(signedAmount);
    if (!a) return { ok: false, error: 'Enter a valid amount.' };
    if (a < 0 && Math.abs(a) > round2(w.balance))
      return { ok: false, error: 'Amount exceeds your available balance of ' + formatBWP(w.balance) + '.' };
    return Object.assign({ ok: true }, recordTx(w, key, type, category, a,
      'Pending Verification', desc || 'Awaiting verification. No money has moved yet.'));
  }

  function findTx(w, id) { return (w.transactions || []).find(function (t) { return t.id === id; }); }

  /* Admin verifies a pending payment/deposit: this is the moment the
     signed amount is applied to the balance, exactly once. */
  function verifyTransaction(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (t.status !== 'Pending Verification') return { ok: false, error: 'Only a Pending Verification item can be verified.' };
    if (round2(w.balance + t.amount) < 0) return { ok: false, error: 'Insufficient balance to verify this payment.' };
    w.balance = round2(w.balance + t.amount);
    t.status = 'Verified'; t.verifiedAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance };
  }

  /* Admin processes a pending withdrawal: deducts only now, only if the
     balance still covers it. */
  function processWithdrawal(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (t.status !== 'Pending Processing') return { ok: false, error: 'Only a Pending Processing withdrawal can be processed.' };
    if (Math.abs(t.amount) > round2(w.balance)) return { ok: false, error: 'Insufficient balance to process this withdrawal.' };
    w.balance = round2(w.balance + t.amount); // amount is negative
    t.status = 'Completed'; t.processedAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance };
  }

  function rejectTransaction(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (!/^Pending/.test(t.status)) return { ok: false, error: 'Only a pending item can be rejected.' };
    t.status = 'Rejected'; t.rejectedAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance };
  }

  /* --- Multi-account local store helpers (pure, testable) ---
     Several people can register separate accounts on one device. There is
     no seeded/default account: accounts exist only when a person creates
     one, each account's data is isolated, and logout clears the session
     so the next person can log in or create their own account. */
  function accountIdentifier(value) {
    var v = String(value == null ? '' : value).trim().toLowerCase();
    if (!v) return '';
    if (v.indexOf('@') !== -1) return v;
    var digits = v.replace(/[\s-]/g, '');
    return isBotswanaPhone(digits) ? normalisePhone(digits) : v;
  }
  function findAccount(accounts, identifier) {
    var id = accountIdentifier(identifier);
    if (!id) return null;
    return (accounts || []).find(function (a) {
      var u = (a && a.user) || {};
      return accountIdentifier(u.phone) === id || accountIdentifier(u.email) === id;
    }) || null;
  }
  function isDuplicateAccount(accounts, phone, email) {
    return !!(findAccount(accounts, phone) || (email && findAccount(accounts, email)));
  }
  function createAccountStore(config, settings) {
    return { version: 2, accounts: [], session: null,
      config: Object.assign({}, DEFAULT_CONFIG, config || {}),
      settings: settings || null };
  }
  function addAccount(store, account) {
    if (!account || !account.user) return { ok: false, error: 'Account details are required.' };
    if (isDuplicateAccount(store.accounts, account.user.phone, account.user.email))
      return { ok: false, error: 'An account with this phone number or email already exists. Please log in instead.' };
    store.accounts.push(account);
    return { ok: true, account: account };
  }
  function startSession(store, accountId) {
    store.session = { accountId: accountId, locked: false };
    return store.session;
  }
  function clearSession(store) { store.session = null; return store; }
  function sessionAccount(store) {
    if (!store || !store.session) return null;
    return (store.accounts || []).find(function (a) { return a.id === store.session.accountId; }) || null;
  }

  return { DEFAULT_CONFIG, feeBreakdown, mask, maskPhone, reference, isValidPin,
    pinHashFormat, parsePinHash, botswanaPhoneDigits, isBotswanaPhone,
    normalisePhone, phoneLocalDigits, formatBWP, formatMoney,
    isTestDestination, savingsProjection, TX_CATEGORIES, LOAN_STATUSES, walletBreakdown,
    validateWithdrawal, validatePayment, paymentOutcome, createWallet, recordTx,
    grantJoiningReward, requestDeposit, requestWithdrawal, requestPayment,
    verifyTransaction, processWithdrawal, rejectTransaction,
    accountIdentifier, findAccount, isDuplicateAccount, createAccountStore,
    addAccount, startSession, clearSession, sessionAccount };
});
