'use strict';
/**
 * Pure logic for Pula Finance Botswana — SANDBOX / TEST MODE ONLY.
 * No database, no Express, no third-party dependencies: importable in tests
 * without node_modules installed. All money here is simulated.
 */
const crypto = require('node:crypto');

const SANDBOX = Object.freeze({
  mode: 'sandbox',
  simulatedMoney: true,
  realLending: false,
  realPayments: false,
  currency: 'BWP',
  defaultLoanFeePercent: 20, // simulation only, admin-configurable
  welcomeBonusBwp: 100, // DEMO BWP, fictional, no cash value, once per account
  minDemoWithdrawalBwp: 200,
  demoRecipientPlaceholder: '00000000', // fictional, non-routable
  simulatedTransferLimitBwp: 10000,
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
 * Simulated loan fee calculation.
 * The fee is added to the total repayable amount. It is NEVER collected
 * upfront and no real money moves in sandbox mode.
 */
function calculateLoan({ amount, feePercent = SANDBOX.defaultLoanFeePercent, termMonths = 1 } = {}) {
  const principalCents = toCents(amount);
  if (principalCents <= 0) throw new RangeError('amount must be greater than 0');
  const pct = Number(feePercent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new RangeError('feePercent must be between 0 and 100');
  const term = Number(termMonths);
  if (!Number.isInteger(term) || term < 1 || term > 60) throw new RangeError('termMonths must be an integer between 1 and 60');
  const feeCents = Math.round((principalCents * pct) / 100);
  const totalCents = principalCents + feeCents;
  return {
    simulated: true,
    currency: SANDBOX.currency,
    principal: fromCents(principalCents),
    feePercent: pct,
    fee: fromCents(feeCents),
    feeCollectedUpfront: false,
    totalRepayable: fromCents(totalCents),
    termMonths: term,
    monthlyRepayment: fromCents(Math.round(totalCents / term)),
  };
}

// ---------- PIN / password hashing (built-in scrypt, no native deps) ----------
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
function isValidPin(pin) { return typeof pin === 'string' && /^\d{4,6}$/.test(pin); }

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

// ---------- simulated payment decision (pure; used by PaymentService) ----------
/**
 * Decide a SIMULATED payment outcome. This never contacts Orange Money,
 * a bank, or any real payment network.
 */
function decideSimulatedPayment({ amount, balance, recipientPhone, limit = SANDBOX.simulatedTransferLimitBwp } = {}) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, status: 'SIMULATED_FAILED', reason: 'INVALID_AMOUNT', simulated: true };
  if (recipientPhone !== undefined && !isValidBotswanaPhone(recipientPhone)) {
    return { ok: false, status: 'SIMULATED_FAILED', reason: 'INVALID_RECIPIENT_PHONE', simulated: true };
  }
  if (amt > limit) return { ok: false, status: 'SIMULATED_FAILED', reason: 'SIMULATED_LIMIT_EXCEEDED', simulated: true };
  if (balance !== undefined && toCents(amt) > toCents(balance)) {
    return { ok: false, status: 'SIMULATED_FAILED', reason: 'INSUFFICIENT_SIMULATED_BALANCE', simulated: true };
  }
  return { ok: true, status: 'SIMULATED_SUCCESS', reason: null, simulated: true };
}

const TRANSACTION_CATEGORIES = Object.freeze([
  'Welcome Bonus', 'Demo Deposits', 'Demo Withdrawals', 'Loan Fee Simulations',
  'Loan Disbursement Simulations', 'Transfers', 'Rewards',
]);
const TX_TYPE_CATEGORY = Object.freeze({
  WELCOME_BONUS: 'Welcome Bonus', DEMO_DEPOSIT: 'Demo Deposits',
  SIMULATED_TOPUP: 'Demo Deposits', DEMO_WITHDRAWAL: 'Demo Withdrawals',
  LOAN_FEE_SIMULATED: 'Loan Fee Simulations',
  LOAN_DISBURSEMENT_SIMULATED: 'Loan Disbursement Simulations',
  TRANSFER_OUT_SIMULATED: 'Transfers', TRANSFER_IN_SIMULATED: 'Transfers',
  ORANGE_MONEY_SEND_SIMULATED: 'Transfers',
});
function categoryForTxType(type) { return TX_TYPE_CATEGORY[type] || 'Transfers'; }

/** Validate a DEMO withdrawal. Simulated only; never redeemable for cash. */
function validateDemoWithdrawal({ amount, balance, min = SANDBOX.minDemoWithdrawalBwp } = {}) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'INVALID_AMOUNT', simulated: true };
  if (toCents(amt) < toCents(min)) return { ok: false, error: 'BELOW_MINIMUM_WITHDRAWAL', minBwp: min, simulated: true };
  if (balance !== undefined && toCents(amt) > toCents(balance)) {
    return { ok: false, error: 'INSUFFICIENT_SIMULATED_BALANCE', simulated: true };
  }
  return { ok: true, amount: roundMoney(amt), simulated: true };
}

function generateReferralCode(name = 'PULA') {
  const prefix = String(name).replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'PULA';
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}
function generateReference(prefix = 'SIM') {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

module.exports = {
  SANDBOX, toCents, fromCents, roundMoney, calculateLoan,
  hashSecret, verifySecret, hashPin, verifyPin, isValidPin,
  signToken, verifyToken, hashToken,
  normalizeBotswanaPhone, isValidBotswanaPhone,
  decideSimulatedPayment, generateReferralCode, generateReference,
  TRANSACTION_CATEGORIES, categoryForTxType, validateDemoWithdrawal,
};
