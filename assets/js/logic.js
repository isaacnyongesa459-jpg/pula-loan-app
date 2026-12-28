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
    withdrawalMax: 50000,         // maximum withdrawal per request (admin-configurable)
    orangeReceivingNumber: '0000000000', // admin-configurable; demo/test destination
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

  /* The demo receiving number is a simulated/test destination, never a
     real account. Wherever it is shown it must be identified as such and
     real money must never be sent to it. The earlier eight-zero value is
     still recognised so records/config saved before this change stay
     labelled as test destinations too. */
  var DEMO_PAYMENT_NUMBER = '0000000000';
  function isTestDestination(number) {
    var digits = String(number == null ? '' : number).replace(/\D/g, '');
    return digits === DEMO_PAYMENT_NUMBER || digits === '00000000';
  }

  function savingsProjection(principal, monthly, months, annualRatePct) {
    var bal = Number(principal) || 0, m = Number(monthly) || 0, r = (Number(annualRatePct) || 0) / 100 / 12;
    for (var i = 0; i < (Number(months) || 0); i++) bal = bal * (1 + r) + m;
    var contributed = (Number(principal) || 0) + m * (Number(months) || 0);
    return { projected: round2(bal), contributed: contributed, growth: round2(bal - contributed) };
  }

  var TX_CATEGORIES = ['Joining Reward', 'Deposits', 'Withdrawals', 'Loan Fees',
    'Transfers', 'Bills', 'Airtime', 'Savings', 'Rewards', 'Loans'];
  var LOAN_STATUSES = ['Pending Approval', 'Approved – Not Disbursed',
    'Disbursed', 'Rejected', 'On Hold'];
  /* Statuses saved by earlier versions map onto the current workflow.
     Legacy "Approved" never meant money was paid out, so it maps to
     "Approved – Not Disbursed" — approval alone never credits a wallet. */
  var LEGACY_LOAN_STATUS_MAP = {
    'Submitted': 'Pending Approval',
    'Under Review': 'Pending Approval',
    'Pending': 'Pending Approval',
    'Pending Review': 'Pending Approval',
    'Approved': 'Approved – Not Disbursed',
    'Approved - Not Disbursed': 'Approved – Not Disbursed',
    'Awaiting Disbursement': 'Approved – Not Disbursed',
    'Payment Completed': 'Pending Approval'
  };
  function normalizeLoanStatus(status) {
    var s = String(status == null ? '' : status).trim().replace(/\s*\(.*\)$/, '');
    if (LOAN_STATUSES.indexOf(s) !== -1) return s;
    return LEGACY_LOAN_STATUS_MAP[s] || 'Pending Approval';
  }

  /* Breakdown counts only verified/completed movements. Pending items are
     reported separately and never counted as money received or sent. */
  function walletBreakdown(transactions) {
    var out = { joiningReward: 0, deposits: 0, withdrawals: 0, loanFees: 0,
      transfers: 0, bills: 0, airtime: 0, savings: 0, rewards: 0, loansReceived: 0,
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
      else if (t.category === 'Loans' && Number(t.amount) > 0)
        out.loansReceived = round2(out.loansReceived + a);
    });
    return out;
  }

  function validateWithdrawal(amount, balance, min, max) {
    var a = Number(amount), m = min == null ? DEFAULT_CONFIG.withdrawalMin : Number(min);
    var mx = max == null ? DEFAULT_CONFIG.withdrawalMax : Number(max);
    if (!Number.isFinite(a) || a <= 0) return { ok: false, error: 'Enter a valid withdrawal amount.' };
    if (a < m) return { ok: false, error: 'Minimum withdrawal is ' + formatBWP(m) + '.' };
    if (Number.isFinite(mx) && mx > 0 && a > mx)
      return { ok: false, error: 'Maximum withdrawal is ' + formatBWP(mx) + ' per request.' };
    if (round2(a) > round2(balance)) return { ok: false, error: 'Amount exceeds your available balance of ' + formatBWP(balance) + '.' };
    return { ok: true, amount: round2(a) };
  }
  /* Display status for withdrawals: Pending / Processing / Completed /
     Failed. Internal statuses stay more explicit ("Pending Processing"). */
  function withdrawalDisplayStatus(status) {
    var s = String(status || '');
    if (/^pending/i.test(s)) return 'Pending';
    if (/^processing$/i.test(s)) return 'Processing';
    if (/completed|verified|credited/i.test(s)) return 'Completed';
    if (/failed|rejected/i.test(s)) return 'Failed';
    return s || 'Pending';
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
  function requestWithdrawal(w, amount, key, min, max) {
    if (key && w.seenKeys[key]) return { ok: true, duplicate: true, transaction: w.seenKeys[key], balance: w.balance };
    var v = validateWithdrawal(amount, w.balance, min, max);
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
  /* Admin starts processing: status only, still no deduction. */
  function markWithdrawalProcessing(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (t.status === 'Processing') return { ok: true, duplicate: true, transaction: t, balance: w.balance };
    if (t.status !== 'Pending Processing') return { ok: false, error: 'Only a Pending Processing withdrawal can move to Processing.' };
    t.status = 'Processing'; t.processingAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance };
  }

  function processWithdrawal(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (t.status !== 'Pending Processing' && t.status !== 'Processing')
      return { ok: false, error: 'Only a Pending Processing or Processing withdrawal can be processed.' };
    if (Math.abs(t.amount) > round2(w.balance)) return { ok: false, error: 'Insufficient balance to process this withdrawal.' };
    w.balance = round2(w.balance + t.amount); // amount is negative
    t.status = 'Completed'; t.processedAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance,
      notification: notificationFor('withdrawal_completed',
        { amount: Math.abs(t.amount), reference: t.id }) };
  }

  /* A withdrawal fails. If it was already Completed (funds deducted), the
     amount is refunded to the wallet exactly once — the status change to
     Failed makes a second refund impossible. If it never got past
     Pending/Processing nothing was deducted, so nothing is refunded. */
  function failWithdrawal(w, id, reason) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (t.status === 'Failed') return { ok: true, duplicate: true, refunded: 0, transaction: t, balance: w.balance };
    if (!/^(Pending Processing|Processing|Completed)$/.test(t.status))
      return { ok: false, error: 'Only a pending, processing or completed withdrawal can be marked Failed.' };
    var refunded = 0;
    if (t.status === 'Completed') {
      refunded = round2(Math.abs(t.amount));
      w.balance = round2(w.balance + refunded);
      t.refundedAt = new Date().toISOString();
    }
    t.status = 'Failed'; t.failedAt = new Date().toISOString();
    if (reason) t.failureReason = String(reason);
    return { ok: true, transaction: t, balance: w.balance, refunded: refunded,
      notification: notificationFor('withdrawal_failed',
        { amount: Math.abs(t.amount), reference: t.id, reason: reason, refunded: refunded }) };
  }

  function rejectTransaction(w, id) {
    var t = findTx(w, id);
    if (!t) return { ok: false, error: 'Transaction not found.' };
    if (!/^Pending/.test(t.status)) return { ok: false, error: 'Only a pending item can be rejected.' };
    t.status = 'Rejected'; t.rejectedAt = new Date().toISOString();
    return { ok: true, transaction: t, balance: w.balance };
  }

  /* --- Notifications (pure descriptors; the app/admin store them) ---
     notificationFor(event, details) -> {type,title,body,read,date,reference}
     details: {amount, reference, reason, refunded, message, date} */
  var NOTIFICATION_EVENTS = {
    application_submitted: 'Loan application submitted',
    transaction_received: 'Transaction details received',
    application_pending: 'Application pending approval',
    loan_approved: 'Loan approved',
    awaiting_disbursement: 'Awaiting disbursement',
    loan_disbursed: 'Loan disbursed',
    withdrawal_received: 'Withdrawal request received',
    withdrawal_completed: 'Withdrawal completed',
    withdrawal_failed: 'Withdrawal failed',
    loan_rejected: 'Loan application rejected',
    loan_on_hold: 'Application on hold',
    info_required: 'More information required'
  };
  function notificationFor(event, details) {
    var d = details || {}, amt = d.amount != null ? formatBWP(d.amount) : null;
    var ref = d.reference ? ' Reference ' + d.reference + '.' : '';
    var bodies = {
      application_submitted: 'Your application has been received.' + ref +
        ' No fee was collected and no money has been disbursed.',
      transaction_received: 'Your transaction ID was recorded for verification' +
        (amt ? ' (' + amt + ')' : '') + '.' + ref +
        ' It is not verified as paid yet and your balance has not changed.',
      application_pending: 'Your application is now Pending Approval.' + ref +
        ' Approval is not guaranteed.',
      loan_approved: 'Your loan' + (amt ? ' of ' + amt : '') + ' is approved.' + ref +
        ' Approval alone does not credit your wallet — disbursement is a separate step.',
      awaiting_disbursement: 'Your approved loan' + (amt ? ' of ' + amt : '') +
        ' is awaiting disbursement.' + ref + ' Your wallet has not been credited yet.',
      loan_disbursed: (amt ? amt : 'Your loan') + ' has been disbursed to your wallet.' + ref,
      withdrawal_received: 'Your withdrawal request' + (amt ? ' of ' + amt : '') +
        ' was received and is Pending Processing.' + ref +
        ' No money has been sent and your balance has not been deducted yet.',
      withdrawal_completed: 'Your withdrawal' + (amt ? ' of ' + amt : '') + ' is completed.' + ref,
      withdrawal_failed: 'Your withdrawal' + (amt ? ' of ' + amt : '') + ' failed.' + ref +
        (d.refunded ? ' ' + formatBWP(d.refunded) + ' was refunded to your wallet.' :
          ' Nothing was deducted, so no refund was needed.') +
        (d.reason ? ' Reason: ' + d.reason : ''),
      loan_rejected: 'Your loan application was not approved.' + ref +
        (d.reason ? ' Reason: ' + d.reason : ''),
      loan_on_hold: 'Your application is On Hold.' + ref +
        (d.reason ? ' Reason: ' + d.reason : ''),
      info_required: 'More information is required for your application.' + ref +
        (d.reason ? ' ' + d.reason : '')
    };
    return { type: event, title: NOTIFICATION_EVENTS[event] || 'Zaka update',
      body: d.message || bodies[event] || 'Your Zaka account was updated.',
      read: false, date: d.date || new Date().toISOString(),
      reference: d.reference || null };
  }
  function unreadNotificationCount(notifications) {
    return (notifications || []).filter(function (n) { return n && !n.read; }).length;
  }

  /* --- Payment transaction IDs ---
     6–30 characters: letters, digits and hyphens. Normalised to upper
     case so duplicate checks are case-insensitive. */
  function normalizeTransactionId(id) {
    return String(id == null ? '' : id).trim().toUpperCase();
  }
  function validateTransactionId(id) {
    var v = normalizeTransactionId(id);
    if (!v) return { ok: false, error: 'Enter the transaction ID from your payment.' };
    if (!/^[A-Z0-9-]{6,30}$/.test(v) || !/[A-Z0-9]/.test(v) ||
        v.charAt(0) === '-' || v.charAt(v.length - 1) === '-')
      return { ok: false, error: 'Transaction ID must be 6–30 letters, digits or hyphens (no spaces).' };
    return { ok: true, value: v };
  }
  /* Find a transaction ID already used on ANY account on this device
     (loan payment submissions and recorded provider references), so the
     same payment can never be submitted twice. excludeLoanId lets the
     owning loan re-save its own submission. */
  function findTransactionIdUse(accounts, transactionId, excludeLoanId) {
    var v = normalizeTransactionId(transactionId);
    if (!v) return null;
    var found = null;
    (accounts || []).forEach(function (a) {
      if (found || !a) return;
      (a.loans || []).forEach(function (l) {
        if (found || !l || (excludeLoanId && l.id === excludeLoanId)) return;
        if (l.paymentSubmission &&
            normalizeTransactionId(l.paymentSubmission.transactionId) === v)
          found = { accountId: a.id || null, loanId: l.id };
      });
      (a.transactions || []).forEach(function (t) {
        if (found || !t) return;
        var refs = [t.providerRef, t.transactionId, t.externalRef];
        if (refs.some(function (r) { return r && normalizeTransactionId(r) === v; }))
          found = { accountId: a.id || null, loanId: null, transactionRef: t.id };
      });
    });
    return found;
  }
  function isDuplicateTransactionId(accounts, transactionId, excludeLoanId) {
    return !!findTransactionIdUse(accounts, transactionId, excludeLoanId);
  }

  /* --- Funding accounting ---
     funding = {totalFunding, availableFunding, reservedFunding,
                disbursedFunding}
     Approval RESERVES funds (reservedFunding rises; the unreserved pool
     shrinks). Disbursement reduces availableFunding and moves the amount
     from reserved to disbursed. Rejection after approval releases the
     reservation. Helpers mutate `funding` only on success. */
  function createFunding(total) {
    var t = round2(Math.max(0, Number(total) || 0));
    return { totalFunding: t, availableFunding: t, reservedFunding: 0, disbursedFunding: 0 };
  }
  function fundingSummary(f) {
    f = f || {};
    var total = round2(f.totalFunding), disbursed = round2(f.disbursedFunding);
    var available = f.availableFunding == null ? round2(total - disbursed)
      : round2(f.availableFunding);
    var reserved = round2(f.reservedFunding);
    return { totalFunding: total, availableFunding: available,
      reservedFunding: reserved, disbursedFunding: disbursed,
      unreservedFunding: round2(available - reserved) };
  }
  function reserveFunding(f, amount) {
    var a = round2(amount), s = fundingSummary(f);
    if (!(a > 0)) return { ok: false, error: 'Enter a valid amount to reserve.' };
    if (a > s.unreservedFunding)
      return { ok: false, error: 'Insufficient unreserved funding: ' +
        formatBWP(s.unreservedFunding) + ' available to reserve.' };
    f.totalFunding = s.totalFunding; f.availableFunding = s.availableFunding;
    f.disbursedFunding = s.disbursedFunding;
    f.reservedFunding = round2(s.reservedFunding + a);
    return Object.assign({ ok: true, reserved: a }, fundingSummary(f));
  }
  function releaseFundingReservation(f, amount) {
    var a = round2(amount), s = fundingSummary(f);
    if (!(a > 0)) return { ok: false, error: 'Enter a valid amount to release.' };
    var released = Math.min(a, s.reservedFunding);
    f.totalFunding = s.totalFunding; f.availableFunding = s.availableFunding;
    f.disbursedFunding = s.disbursedFunding;
    f.reservedFunding = round2(s.reservedFunding - released);
    return Object.assign({ ok: true, released: released }, fundingSummary(f));
  }
  function disburseFunding(f, amount) {
    var a = round2(amount), s = fundingSummary(f);
    if (!(a > 0)) return { ok: false, error: 'Enter a valid disbursement amount.' };
    if (a > s.availableFunding)
      return { ok: false, error: 'Insufficient available funding: ' +
        formatBWP(s.availableFunding) + ' available.' };
    f.totalFunding = s.totalFunding;
    f.availableFunding = round2(s.availableFunding - a); // available drops now
    f.reservedFunding = round2(Math.max(0, s.reservedFunding - a));
    f.disbursedFunding = round2(s.disbursedFunding + a);
    return Object.assign({ ok: true, disbursed: a }, fundingSummary(f));
  }

  /* --- Loan workflow transitions ---
     Pending Approval -> Approved – Not Disbursed -> Disbursed
     Pending Approval / Approved – Not Disbursed -> On Hold / Rejected
     On Hold -> back to where it was held from (or Rejected)
     Disbursed and Rejected are final. Reject/hold REQUIRE a reason.
     Approval never credits a wallet; only disburseLoan() credits, once. */
  var LOAN_TRANSITIONS = {
    'Pending Approval': ['Approved – Not Disbursed', 'Rejected', 'On Hold'],
    'Approved – Not Disbursed': ['Disbursed', 'Rejected', 'On Hold'],
    'On Hold': ['Pending Approval', 'Approved – Not Disbursed', 'Rejected'],
    'Disbursed': [],
    'Rejected': []
  };
  function canTransitionLoan(from, to) {
    var f = normalizeLoanStatus(from), t = normalizeLoanStatus(to);
    return (LOAN_TRANSITIONS[f] || []).indexOf(t) !== -1;
  }
  function loanHistoryEntry(from, to, opts) {
    var o = opts || {};
    return { from: from || null, to: to, status: to,
      reason: o.reason || null, note: o.note || null,
      actor: o.actor || null, at: o.at || new Date().toISOString(),
      date: o.at || new Date().toISOString() };
  }
  function pushLoanHistory(loan, entry) {
    if (!Array.isArray(loan.history)) loan.history = [];
    loan.history.push(entry);
    return entry;
  }
  function transitionNotification(loan, to, opts) {
    var d = { amount: loan.amount, reference: loan.id, reason: (opts || {}).reason };
    if (to === 'Approved – Not Disbursed') return notificationFor('awaiting_disbursement', d);
    if (to === 'Disbursed') return notificationFor('loan_disbursed', d);
    if (to === 'Rejected') return notificationFor('loan_rejected', d);
    if (to === 'On Hold')
      return notificationFor((opts || {}).infoRequired ? 'info_required' : 'loan_on_hold', d);
    if (to === 'Pending Approval') return notificationFor('application_pending', d);
    return null;
  }
  /* Generic guarded transition. Does NOT move money: entering
     "Approved – Not Disbursed" only (optionally) reserves funding, and
     moving to "Disbursed" here is refused — use disburseLoan() so the
     wallet is credited exactly once. opts: {reason, actor, at, funding,
     infoRequired}. Returns {ok, loan, from, to, notification} or
     {ok:false, error}. */
  function transitionLoan(loan, to, opts) {
    var o = opts || {};
    if (!loan) return { ok: false, error: 'Loan not found.' };
    var from = normalizeLoanStatus(loan.status), target = normalizeLoanStatus(to);
    if (LOAN_STATUSES.indexOf(String(to || '').trim()) === -1 &&
        !LEGACY_LOAN_STATUS_MAP[String(to || '').trim()])
      return { ok: false, error: 'Unknown loan status: ' + to };
    if (from === target)
      return { ok: true, duplicate: true, loan: loan, from: from, to: target, notification: null };
    if (target === 'Disbursed')
      return { ok: false, error: 'Use disburseLoan() to disburse so the wallet is credited exactly once.' };
    if (!canTransitionLoan(from, target))
      return { ok: false, error: 'A loan that is "' + from + '" cannot move to "' + target + '".' };
    if (from === 'On Hold' && target === 'Approved – Not Disbursed' &&
        loan.statusBeforeHold !== 'Approved – Not Disbursed')
      return { ok: false, error: 'This application was not approved before it was put On Hold.' };
    if ((target === 'Rejected' || target === 'On Hold') &&
        !String(o.reason || '').trim())
      return { ok: false, error: 'A reason is required to ' +
        (target === 'Rejected' ? 'reject' : 'put on hold') + ' an application.' };
    // Funding side-effects happen only after every guard passes.
    if (o.funding && target === 'Approved – Not Disbursed' && !loan.fundingReserved) {
      var r = reserveFunding(o.funding, loan.amount);
      if (!r.ok) return r;
      loan.fundingReserved = true;
    }
    if (o.funding && target === 'Rejected' && loan.fundingReserved) {
      releaseFundingReservation(o.funding, loan.amount);
      loan.fundingReserved = false;
    }
    if (target === 'On Hold') loan.statusBeforeHold = from;
    if (from === 'On Hold') delete loan.statusBeforeHold;
    loan.status = target;
    loan.statusUpdatedAt = o.at || new Date().toISOString();
    if (o.reason) {
      loan.adminNote = String(o.reason);
      if (target === 'Rejected') loan.decisionReason = String(o.reason);
      if (target === 'On Hold') loan.holdReason = String(o.reason);
    }
    if (o.infoRequired) loan.infoRequired = String(o.reason || '');
    pushLoanHistory(loan, loanHistoryEntry(from, target, o));
    return { ok: true, loan: loan, from: from, to: target,
      credited: 0, notification: transitionNotification(loan, target, o) };
  }
  /* Approve: reserves funding (if provided), NEVER credits the wallet. */
  function approveLoan(loan, opts) { return transitionLoan(loan, 'Approved – Not Disbursed', opts); }
  function rejectLoan(loan, reason, opts) {
    return transitionLoan(loan, 'Rejected', Object.assign({}, opts, { reason: reason }));
  }
  function holdLoan(loan, reason, opts) {
    return transitionLoan(loan, 'On Hold', Object.assign({}, opts, { reason: reason }));
  }
  function requestLoanInfo(loan, reason, opts) {
    return transitionLoan(loan, 'On Hold',
      Object.assign({}, opts, { reason: reason, infoRequired: true }));
  }
  function resumeLoan(loan, opts) {
    var target = loan && loan.statusBeforeHold === 'Approved – Not Disbursed'
      ? 'Approved – Not Disbursed' : 'Pending Approval';
    return transitionLoan(loan, target, opts);
  }
  /* Disburse an approved loan into a wallet {balance, transactions,
     seenKeys?}. Idempotent: a second call credits nothing. opts:
     {amount, funding, actor, at, reference}. The caller remains
     responsible for the account's outstanding loanBalance — add
     `credited` to it only when duplicate is not true. */
  function disburseLoan(loan, wallet, opts) {
    var o = opts || {};
    if (!loan) return { ok: false, error: 'Loan not found.' };
    if (!wallet) return { ok: false, error: 'Wallet is required to disburse.' };
    var from = normalizeLoanStatus(loan.status);
    if (from === 'Disbursed')
      return { ok: true, duplicate: true, credited: 0, loan: loan,
        balance: wallet.balance, notification: null };
    if (from !== 'Approved – Not Disbursed')
      return { ok: false, error: 'Only an "Approved – Not Disbursed" loan can be disbursed (current: "' + from + '").' };
    var amount = round2(o.amount != null ? o.amount : loan.amount);
    if (!(amount > 0)) return { ok: false, error: 'Enter a valid disbursement amount.' };
    if (o.funding) {
      var fd = disburseFunding(o.funding, amount);
      if (!fd.ok) return fd;
    }
    wallet.balance = round2((Number(wallet.balance) || 0) + amount);
    var tx = null;
    if (Array.isArray(wallet.transactions)) {
      var key = 'disburse:' + loan.id;
      tx = wallet.transactions.find(function (t) { return t.idempotencyKey === key; }) || null;
      if (!tx) {
        tx = { id: o.reference || reference('ZK-DISB'), type: 'Loan disbursement',
          category: 'Loans', amount: amount, status: 'Completed',
          desc: 'Loan ' + loan.id + ' disbursed to your wallet.',
          date: o.at || new Date().toISOString(), idempotencyKey: key };
        wallet.transactions.unshift(tx);
        if (wallet.seenKeys) wallet.seenKeys[key] = tx;
      }
    }
    loan.status = 'Disbursed';
    loan.disbursedAt = o.at || new Date().toISOString();
    loan.disbursementAmount = amount;
    loan.disbursementReference = tx ? tx.id : (o.reference || null);
    loan.fundingReserved = false;
    loan.statusUpdatedAt = loan.disbursedAt;
    pushLoanHistory(loan, loanHistoryEntry(from, 'Disbursed', o));
    return { ok: true, duplicate: false, credited: amount, loan: loan,
      balance: wallet.balance, transaction: tx,
      notification: notificationFor('loan_disbursed',
        { amount: amount, reference: loan.id }) };
  }
  /* Record a customer's payment submission (transaction ID + amount +
     date) against a loan and move it to Pending Approval. The demo
     destination is simulated/test: this records details for
     verification, it does NOT verify that any fee was paid, collect a
     fee, or credit a balance. accounts (all accounts on the device) is
     used for cross-account duplicate prevention. */
  function submitLoanPayment(loan, submission, accounts) {
    var s = submission || {};
    if (!loan) return { ok: false, error: 'Loan not found.' };
    var from = normalizeLoanStatus(loan.status);
    if (from !== 'Pending Approval')
      return { ok: false, error: 'Payment details can only be submitted while the application is Pending Approval (current: "' + from + '").' };
    var v = validateTransactionId(s.transactionId);
    if (!v.ok) return v;
    var amount = round2(s.amount);
    if (!(amount > 0)) return { ok: false, error: 'Enter the payment amount.' };
    if (accounts && isDuplicateTransactionId(accounts, v.value, loan.id))
      return { ok: false, error: 'This transaction ID has already been submitted. Each payment can only be submitted once.' };
    var at = s.date || new Date().toISOString();
    loan.paymentSubmission = { transactionId: v.value, amount: amount,
      date: at, submittedAt: new Date().toISOString(),
      status: 'Pending Verification', destination: DEMO_PAYMENT_NUMBER,
      simulated: true };
    loan.status = 'Pending Approval';
    loan.statusUpdatedAt = at;
    pushLoanHistory(loan, loanHistoryEntry(from, 'Pending Approval',
      { at: at, note: 'Payment details submitted for verification (transaction ' + v.value + ').' }));
    return { ok: true, loan: loan, paymentSubmission: loan.paymentSubmission,
      notifications: [
        notificationFor('transaction_received', { amount: amount, reference: loan.id }),
        notificationFor('application_pending', { amount: loan.amount, reference: loan.id })
      ] };
  }
  /* Four-stage tracker for the customer UI. */
  function loanTracker(loan) {
    var status = normalizeLoanStatus(loan && loan.status);
    var paid = !!(loan && loan.paymentSubmission);
    var stage = status === 'Disbursed' ? 3
      : status === 'Approved – Not Disbursed' ? 2
      : (status === 'Rejected' || status === 'On Hold')
        ? (loan && loan.statusBeforeHold === 'Approved – Not Disbursed' ? 2 : 1)
        : paid ? 1 : 0;
    var labels = ['Application submitted', 'Pending Approval',
      'Approved – Awaiting Disbursement', 'Disbursed'];
    return labels.map(function (label, i) {
      var state;
      if (status === 'Disbursed') state = 'done';
      else if ((status === 'Rejected' || status === 'On Hold') && i === stage)
        state = status === 'Rejected' ? 'rejected' : 'on-hold';
      else if (i < stage) state = 'done';
      else if (i === stage) state = 'current';
      else state = 'upcoming';
      return { key: ['submitted', 'pending-approval', 'approved', 'disbursed'][i],
        label: label, state: state };
    });
  }
  /* Wallet totals for an account-like {wallet|balance, loans,
     transactions}. Pending disbursements are approved loans not yet
     paid out — never counted as money received. */
  function walletSummary(account) {
    var a = account || {}, loans = a.loans || [], txs = a.transactions || [];
    var disbursedLoans = loans.filter(function (l) {
      return normalizeLoanStatus(l.status) === 'Disbursed'; });
    var totalLoanReceived = disbursedLoans.length
      ? round2(disbursedLoans.reduce(function (s, l) {
          return s + (Number(l.disbursementAmount != null ? l.disbursementAmount : l.amount) || 0); }, 0))
      : walletBreakdown(txs).loansReceived;
    var pendingDisbursements = round2(loans.filter(function (l) {
      return normalizeLoanStatus(l.status) === 'Approved – Not Disbursed'; })
      .reduce(function (s, l) { return s + (Number(l.amount) || 0); }, 0));
    var withdrawals = txs.filter(function (t) { return t.category === 'Withdrawals'; });
    return { balance: round2(a.wallet != null ? a.wallet : a.balance),
      totalLoanReceived: totalLoanReceived,
      pendingDisbursements: pendingDisbursements,
      pendingWithdrawals: round2(withdrawals.filter(function (t) {
        return /^(Pending Processing|Processing)$/.test(t.status || ''); })
        .reduce(function (s, t) { return s + Math.abs(Number(t.amount) || 0); }, 0)),
      withdrawalCount: withdrawals.length,
      breakdown: walletBreakdown(txs) };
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

  return { DEFAULT_CONFIG, DEMO_PAYMENT_NUMBER, feeBreakdown, mask, maskPhone, reference, isValidPin,
    pinHashFormat, parsePinHash, botswanaPhoneDigits, isBotswanaPhone,
    normalisePhone, phoneLocalDigits, formatBWP, formatMoney,
    isTestDestination, savingsProjection, TX_CATEGORIES, LOAN_STATUSES,
    LEGACY_LOAN_STATUS_MAP, normalizeLoanStatus, LOAN_TRANSITIONS,
    canTransitionLoan, transitionLoan, approveLoan, rejectLoan, holdLoan,
    requestLoanInfo, resumeLoan, disburseLoan, submitLoanPayment, loanTracker,
    validateTransactionId, normalizeTransactionId, findTransactionIdUse,
    isDuplicateTransactionId, NOTIFICATION_EVENTS, notificationFor,
    unreadNotificationCount, createFunding, fundingSummary, reserveFunding,
    releaseFundingReservation, disburseFunding, walletSummary, walletBreakdown,
    validateWithdrawal, withdrawalDisplayStatus, validatePayment, paymentOutcome, createWallet, recordTx,
    grantJoiningReward, requestDeposit, requestWithdrawal, requestPayment,
    verifyTransaction, markWithdrawalProcessing, processWithdrawal, failWithdrawal, rejectTransaction,
    accountIdentifier, findAccount, isDuplicateAccount, createAccountStore,
    addAccount, startSession, clearSession, sessionAccount };
});
