'use strict';
/**
 * Pure logic for Pula Finance — "Your Money. Your Opportunities."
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
  brand: 'Pula Finance',
  operator: 'Pula Finance (operated by Zaka Company Limited)',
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
/** Normalise to +2677XXXXXXX. Returns null if not a plausible BW mobile. */
function normalizeBotswanaPhone(input) {
  if (typeof input !== 'string') return null;
  let digits = input.replace(/[\s()-]/g, '');
  if (digits.startsWith('+267')) digits = digits.slice(4);
  else if (digits.startsWith('267') && digits.length === 11) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  if (!/^7\d{7}$/.test(digits)) return null; // BW mobiles: 8 digits starting with 7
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
function validateWithdrawalRequest({ amount, balance, min = ZAKA.minWithdrawalBwp } = {}) {
  const amt = Number(amount);
  const floor = Math.max(ZAKA.minWithdrawalBwp, Number(min) || 0);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  if (toCents(amt) < toCents(floor)) return { ok: false, error: 'BELOW_MINIMUM_WITHDRAWAL', minBwp: floor };
  if (balance !== undefined && toCents(amt) > toCents(balance)) {
    return { ok: false, error: 'INSUFFICIENT_BALANCE' };
  }
  return { ok: true, amount: roundMoney(amt), status: PAYMENT_STATUS.PENDING_PROCESSING, deducted: false };
}

/** Internal Pula Finance-to-Pula Finance transfer validation. The route performs the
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
  WITHDRAWAL: 'Withdrawals',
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
};
