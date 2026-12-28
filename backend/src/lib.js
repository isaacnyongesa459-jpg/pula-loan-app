'use strict';
/**
 * Pure logic for Zaka — "Your Money. Your Opportunities."
 * No database, no Express, no third-party dependencies: importable in
 * tests without node_modules installed.
 *
 * Honest-money rules encoded here:
 *  - A deposit is only a request (PENDING_VERIFICATION) until an admin
 *    verifies that real funds were received. Nothing auto-credits.
 *  - A withdrawal is only a request (PENDING_PROCESSING) until an admin
 *    processes it; deduction happens then, atomically, never below zero.
 *  - The loan fee (default 20%) is calculated and displayed only. Fee
 *    collection is disabled: it is never deducted and never a condition
 *    of approval.
 *  - The P100 joining reward is paid only when an admin has both enabled
 *    the promotion and flagged it as funded. Both default to off.
 *  - The default Orange Money receiving number 00000000 is a test
 *    destination, flagged as such everywhere it is exposed.
 */
const crypto = require('node:crypto');

const ZAKA = Object.freeze({
  brand: 'Zaka',
  operator: 'Zaka (operated by Zaka Company Limited)',
  jurisdiction: 'Republic of Botswana',
  contactEmail: 'zakapulacompany2345@go.ke',
  tagline: 'Your Money. Your Opportunities.',
  currency: 'BWP',
  defaultLoanFeePercent: 20, // calculated/displayed only, admin-configurable
  feeCollectionEnabled: false, // collection is not authorised; never deduct
  joiningRewardBwp: 100, // paid only if promo enabled AND funded (default off)
  joiningRewardEnabledByDefault: false,
  joiningRewardFundedByDefault: false,
  minWithdrawalBwp: 200,
  defaultOrangeMoneyReceivingNumber: '00000000', // test destination
  demoTransactionDestination: '0000000000', // simulated demo destination (10 zeros), labelled wherever shown
  maxWithdrawalBwpDefault: null, // no maximum until an admin configures one
  walletTransferLimitBwp: 10000,
  licensingStatus: 'not_verified',
});

const PAYMENT_STATUS = Object.freeze({
  PENDING_VERIFICATION: 'PENDING_VERIFICATION', // deposit awaiting admin verification
  PENDING_PROCESSING: 'PENDING_PROCESSING', // withdrawal awaiting admin processing
  VERIFIED: 'VERIFIED', // deposit verified and credited
  COMPLETED: 'COMPLETED', // withdrawal processed / internal movement done
  REJECTED: 'REJECTED',
  FAILED: 'FAILED',
  NOT_COLLECTED: 'NOT_COLLECTED', // loan fee: displayed, never collected
});

// ---------- money (integer cents internally to avoid float drift) ----------
function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) throw new TypeError('amount must be a finite number');
  return Math.round(n * 100);
}
function fromCents(cents) { return Math.round(cents) / 100; }
function roundMoney(amount) { return fromCents(toCents(amount)); }

/**
 * Loan fee calculation. The fee is shown as part of the total repayable
 * amount. It is NOT collected: feeCollectionEnabled is false and the
 * pay-fee endpoint refuses with FEE_COLLECTION_NOT_AUTHORISED.
 */
function calculateLoan({ amount, feePercent = ZAKA.defaultLoanFeePercent, termMonths = 1 } = {}) {
  const principalCents = toCents(amount);
  if (principalCents <= 0) throw new RangeError('amount must be greater than 0');
  const pct = Number(feePercent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new RangeError('feePercent must be between 0 and 100');
  const term = Number(termMonths);
  if (!Number.isInteger(term) || term < 1 || term > 60) throw new RangeError('termMonths must be an integer between 1 and 60');
  const feeCents = Math.round((principalCents * pct) / 100);
  const totalCents = principalCents + feeCents;
  return {
    currency: ZAKA.currency,
    principal: fromCents(principalCents),
    feePercent: pct,
    fee: fromCents(feeCents),
    feeCollected: false,
    feeCollectionEnabled: false,
    feeCollectionStatus: PAYMENT_STATUS.NOT_COLLECTED,
    totalRepayable: fromCents(totalCents),
    termMonths: term,
    monthlyRepayment: fromCents(Math.round(totalCents / term)),
  };
}

/** Fee collection decision: always refused while collection is disabled. */
function feeCollectionDecision() {
  return {
    ok: false,
    httpStatus: 403,
    error: 'FEE_COLLECTION_NOT_AUTHORISED',
    feeCollectionEnabled: false,
    feeCollectionStatus: PAYMENT_STATUS.NOT_COLLECTED,
    message: 'Loan fee collection is not authorised. The fee is calculated and displayed only; nothing has been deducted.',
  };
}

/**
 * Joining reward eligibility. Paid only when an admin config promotion is
 * enabled AND flagged funded. Missing/partial config means not paid.
 */
function joiningRewardEligible(promo) {
  return Boolean(promo && promo.enabled === true && promo.funded === true
    && Number(promo.amountBwp ?? ZAKA.joiningRewardBwp) > 0);
}
function joiningRewardAmount(promo) {
  if (!joiningRewardEligible(promo)) return 0;
  return roundMoney(Number(promo.amountBwp ?? ZAKA.joiningRewardBwp));
}

// ---------- password / PIN hashing (built-in scrypt, no native deps) ----------
function hashSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) throw new TypeError('secret must be a non-empty string');
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, 64, { N: 16384, r: 8, p: 1 });
  return ['scrypt', '16384', '8', '1', salt.toString('base64url'), derived.toString('base64url')].join('$');
}
function verifySecret(secret, stored) {
  if (typeof secret !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  try {
    const [, N, r, p, saltB64, hashB64] = parts;
    const expected = Buffer.from(hashB64, 'base64url');
    const derived = crypto.scryptSync(secret, Buffer.from(saltB64, 'base64url'), expected.length,
      { N: Number(N), r: Number(r), p: Number(p) });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch { return false; }
}
const hashPin = hashSecret;
const verifyPin = verifySecret;
const hashPassword = hashSecret;
const verifyPassword = verifySecret;
function isValidPin(pin) { return typeof pin === 'string' && /^\d{4,6}$/.test(pin); }
function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 200;
}

// ---------- JWT-like signed token (HMAC-SHA256 via crypto) ----------
function b64urlJson(obj) { return Buffer.from(JSON.stringify(obj)).toString('base64url'); }
function signToken(payload, secret, { expiresInSeconds = 60 * 60 * 24 } = {}) {
  if (!secret) throw new Error('token secret is required (set JWT_SECRET)');
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlJson({ alg: 'HS256', typ: 'JWT' });
  const body = b64urlJson({ ...payload, iat: now, exp: now + expiresInSeconds, jti: payload.jti || crypto.randomUUID() });
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
function verifyToken(token, secret) {
  if (!secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

/** Account-recovery token: only its hash is stored; the raw token is
 *  delivered only through a configured email/SMS channel. */
function generateRecoveryToken() { return crypto.randomBytes(32).toString('base64url'); }

// ---------- Botswana phone numbers ----------
/**
 * Normalise to +267XXXXXXXX. Accept the eight digits after the default
 * +267 prefix, 267XXXXXXXX, or +267XXXXXXXX. Any eight digits are valid;
 * the first digit is not restricted.
 */
function normalizeBotswanaPhone(input) {
  if (typeof input !== 'string') return null;
  let digits = input.trim().replace(/[\s().-]/g, '');
  if (digits.startsWith('+267')) digits = digits.slice(4);
  else if (/^267\d{8}$/.test(digits)) digits = digits.slice(3);
  if (!/^\d{8}$/.test(digits)) return null;
  return `+267${digits}`;
}
function isValidBotswanaPhone(input) { return normalizeBotswanaPhone(input) !== null; }
function maskPhone(phone) {
  return typeof phone === 'string' ? phone.replace(/.(?=.{3})/g, '•') : null;
}

/**
 * Orange Money receiving destination. The default 00000000 is a test
 * destination: it must be flagged as such and real money must never be
 * sent to it. An admin configures the real receiving number.
 */
function isTestDestination(number) {
  return !number || String(number).replace(/\D/g, '') === ZAKA.defaultOrangeMoneyReceivingNumber;
}
function receivingDestination(number) {
  const value = number || ZAKA.defaultOrangeMoneyReceivingNumber;
  const test = isTestDestination(value);
  return {
    number: value,
    isTestDestination: test,
    warning: test
      ? 'Test destination — do not send real money to this number. An admin must configure the real Orange Money receiving number first.'
      : null,
  };
}

// ---------- payment-request validation (pure; routes persist + verify) ----------
/** A deposit request never credits. It starts PENDING_VERIFICATION. */
function validateDepositRequest({ amount } = {}) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  return { ok: true, amount: roundMoney(amt), status: PAYMENT_STATUS.PENDING_VERIFICATION, credited: false };
}

/**
 * A withdrawal request never deducts. It starts PENDING_PROCESSING and an
 * admin processing step performs the atomic conditional deduction.
 * Minimum withdrawal is P200.
 */
function validateWithdrawalRequest({ amount, balance, min = ZAKA.minWithdrawalBwp, max = null } = {}) {
  const amt = Number(amount);
  const floor = Math.max(ZAKA.minWithdrawalBwp, Number(min) || 0);
  const ceiling = max === null || max === undefined || Number(max) <= 0 ? null : Number(max);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  if (toCents(amt) < toCents(floor)) return { ok: false, error: 'BELOW_MINIMUM_WITHDRAWAL', minBwp: floor };
  if (ceiling !== null && toCents(amt) > toCents(ceiling)) {
    return { ok: false, error: 'ABOVE_MAXIMUM_WITHDRAWAL', maxBwp: ceiling };
  }
  if (balance !== undefined && toCents(amt) > toCents(balance)) {
    return { ok: false, error: 'INSUFFICIENT_BALANCE' };
  }
  // Canonical status PENDING; PENDING_PROCESSING kept as the legacy alias.
  return { ok: true, amount: roundMoney(amt), status: WITHDRAWAL_STATUS.PENDING,
    statusAlias: PAYMENT_STATUS.PENDING_PROCESSING, deducted: false };
}

/** Internal Zaka-to-Zaka transfer validation. The route performs the
 *  atomic conditional debit + credit; success is reported only after
 *  that ledger transaction commits. External sends are not handled here. */
function validateTransfer({ amount, balance, recipientPhone, limit = ZAKA.walletTransferLimitBwp } = {}) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  if (recipientPhone !== undefined && !isValidBotswanaPhone(recipientPhone)) {
    return { ok: false, error: 'INVALID_RECIPIENT_PHONE' };
  }
  if (amt > limit) return { ok: false, error: 'TRANSFER_LIMIT_EXCEEDED', limitBwp: limit };
  if (balance !== undefined && toCents(amt) > toCents(balance)) {
    return { ok: false, error: 'INSUFFICIENT_BALANCE' };
  }
  return { ok: true, amount: roundMoney(amt) };
}

const TRANSACTION_CATEGORIES = Object.freeze([
  'Joining Reward', 'Deposits', 'Withdrawals', 'Transfers',
  'Loans', 'Savings', 'Rewards',
]);
const TX_TYPE_CATEGORY = Object.freeze({
  JOINING_REWARD: 'Joining Reward',
  DEPOSIT: 'Deposits',
  WITHDRAWAL: 'Withdrawals', WITHDRAWAL_REFUND: 'Withdrawals',
  TRANSFER_OUT: 'Transfers', TRANSFER_IN: 'Transfers',
  ORANGE_MONEY_SEND: 'Transfers',
  LOAN_DISBURSEMENT: 'Loans', LOAN_REPAYMENT: 'Loans',
  SAVINGS_DEPOSIT: 'Savings', SAVINGS_WITHDRAWAL: 'Savings',
  GOAL_CONTRIBUTION: 'Savings',
});
function categoryForTxType(type) { return TX_TYPE_CATEGORY[type] || 'Transfers'; }
function txTypesForCategory(category) {
  return Object.keys(TX_TYPE_CATEGORY).filter((t) => TX_TYPE_CATEGORY[t] === category);
}

function generateReferralCode(name = 'ZAKA') {
  const prefix = String(name).replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'ZAKA';
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}
function generateReference(prefix = 'ZAKA') {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// ---------- loan workflow ----------
const LOAN_APPLICATION_STATUS = Object.freeze({
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  APPROVED_NOT_DISBURSED: 'APPROVED_NOT_DISBURSED', // approved + capital reserved, NO wallet credit yet
  DISBURSED: 'DISBURSED',
  REJECTED: 'REJECTED',
  ON_HOLD: 'ON_HOLD',
});
// Legacy rows (pre-workflow) map onto the canonical statuses.
const LEGACY_LOAN_STATUS = Object.freeze({
  PENDING_REVIEW: 'PENDING_APPROVAL', SUBMITTED: 'PENDING_APPROVAL',
  'UNDER REVIEW': 'PENDING_APPROVAL', APPROVED: 'APPROVED_NOT_DISBURSED',
  CANCELLED: 'REJECTED',
});
function normalizeLoanStatus(status, disbursementStatus) {
  const raw = String(status || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (raw === 'APPROVED' && disbursementStatus === 'DISBURSED') return 'DISBURSED';
  if (Object.values(LOAN_APPLICATION_STATUS).includes(raw)) return raw;
  return LEGACY_LOAN_STATUS[raw] || LEGACY_LOAN_STATUS[String(status || '').trim().toUpperCase()] || null;
}
const LOAN_TRANSITIONS = Object.freeze({
  PENDING_APPROVAL: Object.freeze(['APPROVED_NOT_DISBURSED', 'REJECTED', 'ON_HOLD']),
  ON_HOLD: Object.freeze(['PENDING_APPROVAL', 'APPROVED_NOT_DISBURSED', 'REJECTED']),
  // Holding/rejecting an approved loan releases its capital reservation.
  APPROVED_NOT_DISBURSED: Object.freeze(['DISBURSED', 'ON_HOLD', 'REJECTED']),
  DISBURSED: Object.freeze([]), // terminal; repayment is tracked on the Loan
  REJECTED: Object.freeze([]), // terminal
});
const LOAN_ADMIN_ROLES = Object.freeze(['SUPER_ADMIN', 'FINANCE_ADMIN']);
/**
 * Pure loan-transition gate. Only SUPER_ADMIN / FINANCE_ADMIN may change
 * a loan status; REJECTED and ON_HOLD require a reason. Approval never
 * credits a wallet — disbursement is the separate DISBURSED transition.
 */
function validateLoanTransition({ from, to, actorRole, reason } = {}) {
  const current = normalizeLoanStatus(from);
  const target = normalizeLoanStatus(to);
  if (!current || !target) return { ok: false, httpStatus: 422, error: 'UNKNOWN_LOAN_STATUS', from: current, to: target };
  if (!LOAN_ADMIN_ROLES.includes(actorRole)) {
    return { ok: false, httpStatus: 403, error: 'FORBIDDEN',
      message: 'Only a Super Admin or Finance Admin may change a loan application status.', from: current, to: target };
  }
  if (current === target) return { ok: false, httpStatus: 422, error: 'ALREADY_IN_STATUS', from: current, to: target };
  if (!LOAN_TRANSITIONS[current].includes(target)) {
    return { ok: false, httpStatus: 422, error: 'INVALID_LOAN_TRANSITION',
      message: `A loan in ${current} cannot move to ${target}.`, from: current, to: target,
      allowed: [...LOAN_TRANSITIONS[current]] };
  }
  if ((target === 'REJECTED' || target === 'ON_HOLD') && !String(reason || '').trim()) {
    return { ok: false, httpStatus: 422, error: 'REASON_REQUIRED',
      message: `A reason is required to move a loan to ${target}.`, from: current, to: target };
  }
  return { ok: true, from: current, to: target,
    reservesCapital: target === 'APPROVED_NOT_DISBURSED',
    releasesReservation: current === 'APPROVED_NOT_DISBURSED' && target !== 'DISBURSED',
    creditsWallet: target === 'DISBURSED' };
}
const canTransitionLoan = (from, to, opts = {}) => validateLoanTransition({ from, to, ...opts }).ok;

/** Approval reserves company capital and credits nothing. */
function approveLoanDecision({ amount, availableBwp } = {}) {
  const amt = Number(amount); const available = Number(availableBwp);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, httpStatus: 422, error: 'INVALID_AMOUNT' };
  if (!Number.isFinite(available) || toCents(amt) > toCents(available)) {
    return { ok: false, httpStatus: 422, error: 'INSUFFICIENT_COMPANY_FUNDS',
      availableBwp: Number.isFinite(available) ? roundMoney(available) : 0, requiredBwp: roundMoney(amt),
      message: 'Insufficient available company capital to reserve for this loan. Add capital or reduce reserves first; nothing was approved or credited.' };
  }
  return { ok: true, status: 'APPROVED_NOT_DISBURSED', reservedBwp: roundMoney(amt),
    credited: false, availableAfterBwp: roundMoney(available - amt) };
}

/** Disbursement gate: exactly one wallet credit, from APPROVED_NOT_DISBURSED only. */
function disbursementDecision({ status, disbursementStatus, amount, principalBwp, alreadyDisbursed } = {}) {
  const current = normalizeLoanStatus(status, disbursementStatus);
  if (alreadyDisbursed || current === 'DISBURSED' || disbursementStatus === 'DISBURSED') {
    return { ok: false, duplicate: true, httpStatus: 200, error: 'ALREADY_DISBURSED',
      message: 'Loan already disbursed once. No additional credit was made.' };
  }
  if (current !== 'APPROVED_NOT_DISBURSED') {
    return { ok: false, httpStatus: 422, error: 'NOT_APPROVED_NOT_DISBURSED', status: current,
      message: 'Only an APPROVED_NOT_DISBURSED loan can be disbursed. Nothing was credited.' };
  }
  const principal = Number(principalBwp);
  const amt = amount === undefined || amount === null ? principal : Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || toCents(amt) !== toCents(principal)) {
    return { ok: false, httpStatus: 422, error: 'DISBURSEMENT_AMOUNT_MISMATCH',
      principalBwp: roundMoney(principal), message: 'Disbursement amount must equal the approved principal.' };
  }
  return { ok: true, status: 'DISBURSED', amountBwp: roundMoney(amt), credited: true };
}

// ---------- transaction-reference submissions ----------
// The demo destination 0000000000 (and the legacy test number 00000000)
// is simulated: a reference submitted against it is recorded as
// SIMULATED, never verified as a real payment, and collects no fee.
function isDemoDestination(number) {
  const digits = String(number ?? '').replace(/\D/g, '');
  return digits === '' || digits === '00000000' || digits === ZAKA.demoTransactionDestination;
}
/** Orange Money-style transaction ID: 6–64 chars, letters/digits/hyphens, at least one digit. */
function validateTransactionId(input) {
  const raw = String(input ?? '').trim().toUpperCase(); // internal spaces are invalid
  if (!/^[A-Z0-9][A-Z0-9-]{5,63}$/.test(raw) || !/\d/.test(raw)) {
    return { ok: false, error: 'INVALID_TRANSACTION_ID',
      message: 'Enter the transaction ID exactly as shown on your payment confirmation (6–64 letters, digits or hyphens, including at least one digit).' };
  }
  return { ok: true, transactionId: raw };
}
const validateTransactionReference = validateTransactionId;
/** Duplicate check against already-saved IDs (DB @unique is the backstop). */
function checkDuplicateTransactionId(existingIds, input) {
  const v = validateTransactionId(input);
  if (!v.ok) return v;
  const seen = new Set((existingIds || []).map((x) => String(x).trim().toUpperCase()));
  if (seen.has(v.transactionId)) {
    return { ok: false, httpStatus: 409, error: 'DUPLICATE_TRANSACTION_ID', transactionId: v.transactionId,
      message: 'This transaction ID has already been submitted. It cannot be used again.' };
  }
  return { ok: true, transactionId: v.transactionId };
}
function transactionReferenceSubmission({ transactionId, amount, destinationNumber } = {}) {
  const v = validateTransactionId(transactionId);
  if (!v.ok) return v;
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  const demo = isDemoDestination(destinationNumber);
  return { ok: true, transactionId: v.transactionId, amountBwp: roundMoney(amt),
    destinationNumber: destinationNumber || ZAKA.demoTransactionDestination,
    isDemoDestination: demo, simulated: demo,
    status: demo ? 'SIMULATED' : 'PENDING_REVIEW',
    feeCollected: false, credited: false,
    message: demo
      ? 'Recorded against the simulated demo destination 0000000000. This is not a real payment, no fee was collected, and it does not approve or disburse a loan.'
      : 'Transaction reference recorded as PENDING_REVIEW. Nothing is verified or credited until an admin checks it.' };
}

// ---------- withdrawal lifecycle ----------
// PENDING (alias PENDING_PROCESSING, nothing deducted)
//   -> PROCESSING (admin starts: deducted atomically, exactly once)
//   -> COMPLETED (only with a provider/admin confirmation reference)
//   -> FAILED (reason required; a deducted amount is refunded once)
// PENDING -> REJECTED (reason required; nothing was deducted).
const WITHDRAWAL_STATUS = Object.freeze({
  PENDING: 'PENDING', PROCESSING: 'PROCESSING', COMPLETED: 'COMPLETED',
  FAILED: 'FAILED', REJECTED: 'REJECTED',
});
function normalizeWithdrawalStatus(status) {
  const raw = String(status || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (raw === 'PENDING_PROCESSING' || raw === 'PENDING') return 'PENDING';
  return Object.values(WITHDRAWAL_STATUS).includes(raw) ? raw : null;
}
function validateWithdrawalTransition({ from, to, actorRole, reason, confirmationReference, deducted } = {}) {
  const current = normalizeWithdrawalStatus(from);
  const target = normalizeWithdrawalStatus(to);
  if (!current || !target) return { ok: false, httpStatus: 422, error: 'UNKNOWN_WITHDRAWAL_STATUS', from: current, to: target };
  if (actorRole !== undefined && !LOAN_ADMIN_ROLES.includes(actorRole)) {
    return { ok: false, httpStatus: 403, error: 'FORBIDDEN',
      message: 'Only a Super Admin or Finance Admin may process withdrawals.', from: current, to: target };
  }
  const allowed = { PENDING: ['PROCESSING', 'COMPLETED', 'FAILED', 'REJECTED'],
    PROCESSING: ['COMPLETED', 'FAILED'], COMPLETED: [], FAILED: [], REJECTED: [] }[current];
  if (!allowed.includes(target)) {
    return { ok: false, httpStatus: 422, error: 'INVALID_WITHDRAWAL_TRANSITION',
      message: `A withdrawal in ${current} cannot move to ${target}.`, from: current, to: target, allowed };
  }
  if (target === 'COMPLETED' && !String(confirmationReference || '').trim()) {
    return { ok: false, httpStatus: 422, error: 'CONFIRMATION_REFERENCE_REQUIRED',
      message: 'A withdrawal can be marked COMPLETED only with a provider or admin confirmation reference.', from: current, to: target };
  }
  if ((target === 'FAILED' || target === 'REJECTED') && !String(reason || '').trim()) {
    return { ok: false, httpStatus: 422, error: 'REASON_REQUIRED',
      message: `A reason is required to mark a withdrawal ${target}.`, from: current, to: target };
  }
  const wasDeducted = deducted !== undefined ? Boolean(deducted) : current === 'PROCESSING';
  return { ok: true, from: current, to: target,
    deductsWallet: target === 'PROCESSING' || (target === 'COMPLETED' && current === 'PENDING'),
    refundRequired: target === 'FAILED' && wasDeducted,
    refundBwp: target === 'FAILED' && wasDeducted ? undefined : 0 };
}
/** Failed-withdrawal refund arithmetic: refund only what was deducted, once. */
function failedWithdrawalRefund({ amount, deducted, alreadyRefunded } = {}) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT', refundBwp: 0 };
  if (alreadyRefunded) return { ok: true, duplicate: true, refundBwp: 0, message: 'Already refunded once.' };
  if (!deducted) return { ok: true, refundBwp: 0, message: 'Nothing was deducted, so no refund is due.' };
  return { ok: true, refundBwp: roundMoney(amt), message: 'Deducted amount refunded to the wallet.' };
}

// ---------- company funding accounting ----------
/**
 * Funding position from plain records (pure; routes feed DB aggregates).
 * Approval reserves capital (allocated), disbursement spends it,
 * repayments return cash. Available = capital + repayments
 *   - allocated (approved, not disbursed) - disbursed - reserves.
 * Initial capital is admin-entered and unverified unless separately
 * evidenced; the default is P0. Amounts above P1,000,000 are supported.
 */
function computeFunding(input = {}) {
  const n = (v) => (Number.isFinite(Number(v)) ? roundMoney(Number(v)) : 0);
  const sumBy = (rows, pred, pick) => roundMoney((rows || [])
    .filter(pred).reduce((a, r) => a + (Number(pick(r)) || 0), 0));
  const apps = input.applications || [];
  const appAmount = (a) => a.amountBwp ?? a.amount ?? a.principalBwp ?? 0;
  const appStatus = (a) => normalizeLoanStatus(a.status, a.disbursementStatus);
  const initialCapitalBwp = n(input.initialCapitalBwp);
  const capitalAddedBwp = input.capitalAddedBwp !== undefined ? n(input.capitalAddedBwp)
    : sumBy(input.fundingEntries, (e) => e.kind === 'CAPITAL_ADDED', (e) => e.amountBwp);
  const fundingWithdrawalsBwp = input.fundingWithdrawalsBwp !== undefined ? n(input.fundingWithdrawalsBwp)
    : sumBy(input.fundingEntries, (e) => e.kind === 'FUNDING_WITHDRAWAL', (e) => Math.abs(Number(e.amountBwp) || 0));
  const totalCapitalBwp = roundMoney(initialCapitalBwp + capitalAddedBwp - fundingWithdrawalsBwp);
  const allocatedBwp = input.allocatedBwp !== undefined ? n(input.allocatedBwp)
    : sumBy(apps, (a) => appStatus(a) === 'APPROVED_NOT_DISBURSED', appAmount);
  const disbursedBwp = input.disbursedBwp !== undefined ? n(input.disbursedBwp)
    : sumBy(apps, (a) => appStatus(a) === 'DISBURSED', appAmount);
  const approvedBwp = roundMoney(allocatedBwp + disbursedBwp);
  const outstandingBwp = input.outstandingBwp !== undefined ? n(input.outstandingBwp)
    : sumBy(input.loans, (l) => l.status === 'ACTIVE' || !l.status, (l) => l.outstandingBwp ?? 0);
  const repaymentsBwp = input.repaymentsBwp !== undefined ? n(input.repaymentsBwp)
    : sumBy(input.repayments, () => true, (r) => r.amountBwp ?? r.amount ?? 0);
  const pendingApprovalBwp = input.pendingApprovalBwp !== undefined ? n(input.pendingApprovalBwp)
    : sumBy(apps, (a) => appStatus(a) === 'PENDING_APPROVAL', appAmount);
  const onHoldBwp = input.onHoldBwp !== undefined ? n(input.onHoldBwp)
    : sumBy(apps, (a) => appStatus(a) === 'ON_HOLD', appAmount);
  const pendingWithdrawalsBwp = n(input.pendingWithdrawalsBwp);
  const reservesBwp = n(input.reservesBwp ?? input.reserveBwp);
  const availableBwp = roundMoney(totalCapitalBwp + repaymentsBwp - allocatedBwp - disbursedBwp - reservesBwp);
  return {
    currency: ZAKA.currency,
    initialCapitalBwp,
    initialCapitalVerified: input.initialCapitalVerified === true,
    initialCapitalLabel: input.initialCapitalVerified === true
      ? 'Admin-entered initial capital (verification recorded by admin)'
      : 'Admin-entered initial capital — unverified placeholder until evidenced',
    capitalAddedBwp, fundingWithdrawalsBwp, totalCapitalBwp,
    availableBwp, allocatedBwp, reservedBwp: allocatedBwp, approvedBwp,
    disbursedBwp, outstandingBwp, repaymentsBwp,
    pendingBwp: roundMoney(pendingApprovalBwp + onHoldBwp),
    pendingApprovalBwp, onHoldBwp, pendingWithdrawalsBwp, reservesBwp,
    licensingStatus: ZAKA.licensingStatus,
  };
}
function fundingWithdrawalDecision({ amount, availableBwp } = {}) {
  const amt = Number(amount); const available = Number(availableBwp);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, httpStatus: 422, error: 'INVALID_AMOUNT' };
  if (!Number.isFinite(available) || toCents(amt) > toCents(available)) {
    return { ok: false, httpStatus: 422, error: 'INSUFFICIENT_AVAILABLE_CAPITAL',
      availableBwp: Number.isFinite(available) ? roundMoney(available) : 0,
      message: 'Funding withdrawal exceeds available capital (reserved, disbursed and reserve amounts are not available).' };
  }
  return { ok: true, amountBwp: roundMoney(amt), availableAfterBwp: roundMoney(available - amt) };
}

// ---------- wallet summary + CSV (pure) ----------
function computeWalletSummary({ balanceBwp = 0, transactions = [], applications = [], withdrawals = [] } = {}) {
  const done = (t) => ['COMPLETED', 'VERIFIED'].includes(String(t.status || '').toUpperCase());
  const totalReceivedBwp = roundMoney(transactions.filter((t) => done(t) && Number(t.amountBwp ?? t.amount) > 0)
    .reduce((a, t) => a + Number(t.amountBwp ?? t.amount), 0));
  const pending = applications.filter((a) => normalizeLoanStatus(a.status, a.disbursementStatus) === 'APPROVED_NOT_DISBURSED');
  return {
    balanceBwp: roundMoney(balanceBwp), currency: ZAKA.currency, totalReceivedBwp,
    pendingDisbursements: { count: pending.length,
      amountBwp: roundMoney(pending.reduce((a, x) => a + (Number(x.amountBwp ?? x.amount) || 0), 0)),
      note: 'Approved but not disbursed — not part of your balance.' },
    withdrawalHistory: withdrawals.map((w) => ({ ...w, status: normalizeWithdrawalStatus(w.status) || w.status })),
  };
}
function csvEscape(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(rows, columns) {
  const cols = columns && columns.length ? columns
    : [...new Set((rows || []).flatMap((r) => Object.keys(r || {})))];
  const lines = [cols.map(csvEscape).join(',')];
  for (const row of rows || []) {
    lines.push(cols.map((c) => csvEscape(row && row[c] instanceof Date ? row[c].toISOString() : row && row[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}


module.exports = {
  ZAKA, PAYMENT_STATUS, toCents, fromCents, roundMoney, calculateLoan,
  feeCollectionDecision, joiningRewardEligible, joiningRewardAmount,
  hashSecret, verifySecret, hashPin, verifyPin, hashPassword, verifyPassword,
  isValidPin, isValidPassword,
  signToken, verifyToken, hashToken, generateRecoveryToken,
  normalizeBotswanaPhone, isValidBotswanaPhone, maskPhone,
  isTestDestination, receivingDestination,
  validateDepositRequest, validateWithdrawalRequest, validateTransfer,
  TRANSACTION_CATEGORIES, categoryForTxType, txTypesForCategory,
  generateReferralCode, generateReference,
  LOAN_APPLICATION_STATUS, LOAN_TRANSITIONS, LOAN_ADMIN_ROLES,
  normalizeLoanStatus, validateLoanTransition, canTransitionLoan,
  approveLoanDecision, disbursementDecision,
  isDemoDestination, validateTransactionId, validateTransactionReference,
  checkDuplicateTransactionId, transactionReferenceSubmission,
  WITHDRAWAL_STATUS, normalizeWithdrawalStatus, validateWithdrawalTransition,
  failedWithdrawalRefund, computeFunding, fundingWithdrawalDecision,
  computeWalletSummary, csvEscape, toCsv,
};
