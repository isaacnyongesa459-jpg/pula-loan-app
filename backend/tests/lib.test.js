'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/lib');
const {
  PaymentService, ManualVerificationProvider, merchantCredentialsConfigured,
} = require('../src/services/paymentService');

test('brand constants state the honest-money contract', () => {
  assert.equal(lib.ZAKA.brand, 'Zaka');
  assert.equal(lib.ZAKA.operator, 'Zaka (operated by Zaka Company Limited)');
  assert.equal(lib.ZAKA.jurisdiction, 'Republic of Botswana');
  assert.equal(lib.ZAKA.contactEmail, 'zakapulacompany2345@go.ke');
  assert.equal(lib.ZAKA.tagline, 'Your Money. Your Opportunities.');
  assert.equal(lib.ZAKA.currency, 'BWP');
  assert.equal(lib.ZAKA.defaultLoanFeePercent, 20);
  assert.equal(lib.ZAKA.feeCollectionEnabled, false);
  assert.equal(lib.ZAKA.joiningRewardBwp, 100);
  assert.equal(lib.ZAKA.joiningRewardEnabledByDefault, false);
  assert.equal(lib.ZAKA.joiningRewardFundedByDefault, false);
  assert.equal(lib.ZAKA.minWithdrawalBwp, 200);
  assert.equal(lib.ZAKA.defaultOrangeMoneyReceivingNumber, '00000000');
  assert.equal(lib.ZAKA.licensingStatus, 'not_verified');
});

test('loan fee: default 20% calculated/displayed, never collected', () => {
  const q = lib.calculateLoan({ amount: 1000, termMonths: 4 });
  assert.equal(q.feePercent, 20);
  assert.equal(q.fee, 200);
  assert.equal(q.totalRepayable, 1200);
  assert.equal(q.monthlyRepayment, 300);
  assert.equal(q.feeCollected, false);
  assert.equal(q.feeCollectionEnabled, false);
  assert.equal(q.feeCollectionStatus, 'NOT_COLLECTED');
});

test('loan fee: admin-configurable percent and cent rounding', () => {
  const q = lib.calculateLoan({ amount: 333.33, feePercent: 10, termMonths: 3 });
  assert.equal(q.fee, 33.33);
  assert.equal(q.totalRepayable, 366.66);
  assert.equal(lib.calculateLoan({ amount: 500, feePercent: 0 }).fee, 0);
  assert.throws(() => lib.calculateLoan({ amount: 0 }), RangeError);
  assert.throws(() => lib.calculateLoan({ amount: 100, feePercent: 101 }), RangeError);
  assert.throws(() => lib.calculateLoan({ amount: 100, termMonths: 0 }), RangeError);
});

test('fee collection decision: 403 FEE_COLLECTION_NOT_AUTHORISED, no deduction', () => {
  const d = lib.feeCollectionDecision();
  assert.equal(d.ok, false);
  assert.equal(d.httpStatus, 403);
  assert.equal(d.error, 'FEE_COLLECTION_NOT_AUTHORISED');
  assert.equal(d.feeCollectionStatus, 'NOT_COLLECTED');
});

test('joining reward: P100 only when promo enabled AND funded', () => {
  assert.equal(lib.joiningRewardEligible(null), false);
  assert.equal(lib.joiningRewardEligible({}), false);
  assert.equal(lib.joiningRewardEligible({ enabled: true, funded: false, amountBwp: 100 }), false);
  assert.equal(lib.joiningRewardEligible({ enabled: false, funded: true, amountBwp: 100 }), false);
  assert.equal(lib.joiningRewardEligible({ enabled: true, funded: true, amountBwp: 100 }), true);
  assert.equal(lib.joiningRewardAmount({ enabled: true, funded: false, amountBwp: 100 }), 0);
  assert.equal(lib.joiningRewardAmount({ enabled: true, funded: true, amountBwp: 100 }), 100);
  assert.equal(lib.joiningRewardAmount({ enabled: true, funded: true }), 100);
});

test('deposit request: PENDING_VERIFICATION, never auto-credited', () => {
  assert.deepEqual(lib.validateDepositRequest({ amount: 500 }),
    { ok: true, amount: 500, status: 'PENDING_VERIFICATION', credited: false });
  assert.equal(lib.validateDepositRequest({ amount: 0 }).ok, false);
  assert.equal(lib.validateDepositRequest({ amount: -10 }).error, 'INVALID_AMOUNT');
});

test('withdrawal request: PENDING_PROCESSING, min P200, never auto-deducted', () => {
  assert.deepEqual(lib.validateWithdrawalRequest({ amount: 200, balance: 200 }),
    { ok: true, amount: 200, status: 'PENDING_PROCESSING', deducted: false });
  assert.equal(lib.validateWithdrawalRequest({ amount: 199.99, balance: 1000 }).error,
    'BELOW_MINIMUM_WITHDRAWAL');
  // An admin-configured minimum below P200 cannot lower the floor.
  assert.equal(lib.validateWithdrawalRequest({ amount: 150, balance: 1000, min: 50 }).error,
    'BELOW_MINIMUM_WITHDRAWAL');
  assert.equal(lib.validateWithdrawalRequest({ amount: 500, balance: 400 }).error,
    'INSUFFICIENT_BALANCE');
  assert.equal(lib.validateWithdrawalRequest({ amount: 0, balance: 400 }).error, 'INVALID_AMOUNT');
});

test('receiving destination: default 00000000 flagged as test destination', () => {
  const fallback = lib.receivingDestination(null);
  assert.equal(fallback.number, '00000000');
  assert.equal(fallback.isTestDestination, true);
  assert.match(fallback.warning, /do not send real money/i);
  assert.equal(lib.isTestDestination('00000000'), true);
  const real = lib.receivingDestination('+26771234567');
  assert.equal(real.isTestDestination, false);
  assert.equal(real.warning, null);
});

test('password and PIN hashing: scrypt, wrong secrets fail', () => {
  const pwHash = lib.hashPassword('correct horse battery');
  assert.match(pwHash, /^scrypt\$/);
  assert.equal(lib.verifyPassword('correct horse battery', pwHash), true);
  assert.equal(lib.verifyPassword('wrong password', pwHash), false);
  assert.equal(lib.isValidPassword('short'), false);
  assert.equal(lib.isValidPassword('long-enough'), true);
  const pinHash = lib.hashPin('1234');
  assert.notEqual(pinHash, '1234');
  assert.equal(lib.verifyPin('1234', pinHash), true);
  assert.equal(lib.verifyPin('9999', pinHash), false);
  assert.equal(lib.verifyPin('1234', 'not-a-hash'), false);
  assert.notEqual(lib.hashPin('1234'), pinHash); // random salt
  assert.equal(lib.isValidPin('1234'), true);
  assert.equal(lib.isValidPin('12'), false);
  assert.equal(lib.isValidPin('abcd'), false);
});

test('token: sign/verify round-trip, tamper and expiry rejected', () => {
  const secret = 'test-secret';
  const token = lib.signToken({ sub: 'u1', role: 'user' }, secret, { expiresInSeconds: 60 });
  const payload = lib.verifyToken(token, secret);
  assert.equal(payload.sub, 'u1');
  assert.equal(payload.role, 'user');
  assert.ok(payload.jti);
  assert.equal(lib.verifyToken(token, 'wrong-secret'), null);
  const [h, b, s] = token.split('.');
  const forgedBody = Buffer.from(JSON.stringify({ sub: 'admin', role: 'admin', exp: 9999999999 })).toString('base64url');
  assert.equal(lib.verifyToken(`${h}.${forgedBody}.${s}`, secret), null);
  const expired = lib.signToken({ sub: 'u1' }, secret, { expiresInSeconds: -10 });
  assert.equal(lib.verifyToken(expired, secret), null);
  assert.equal(lib.verifyToken('junk', secret), null);
});

test('recovery token: raw token differs from stored hash', () => {
  const raw = lib.generateRecoveryToken();
  assert.ok(raw.length >= 32);
  assert.notEqual(lib.hashToken(raw), raw);
  assert.equal(lib.hashToken(raw), lib.hashToken(raw));
  assert.notEqual(lib.generateRecoveryToken(), raw);
});

test('Botswana phone normalisation and masking', () => {
  // +267 is the default prefix; any eight digits after it are accepted.
  for (const input of ['71092161', '26771092161', '+26771092161',
    '+267 71 092 161', '71 092 161'])
    assert.equal(lib.normalizeBotswanaPhone(input), '+26771092161', input);
  assert.equal(lib.normalizeBotswanaPhone('01234567'), '+26701234567');
  for (const input of ['', '7109216', '710921611', '+2677109216',
    '+267710921611', '2677109216', '267710921611', '071092161',
    '+1 555 123 4567'])
    assert.equal(lib.normalizeBotswanaPhone(input), null, input);
  assert.equal(lib.normalizeBotswanaPhone(null), null);
  assert.equal(lib.maskPhone('+26771234567').endsWith('567'), true);
  assert.equal(lib.maskPhone('+26771234567').includes('71234'), false);
});

test('internal transfer validation', () => {
  assert.deepEqual(lib.validateTransfer({ amount: 100, balance: 500, recipientPhone: '71234567' }),
    { ok: true, amount: 100 });
  assert.equal(lib.validateTransfer({ amount: 600, balance: 500, recipientPhone: '71234567' }).error,
    'INSUFFICIENT_BALANCE');
  assert.equal(lib.validateTransfer({ amount: 10, balance: 500, recipientPhone: '123' }).error,
    'INVALID_RECIPIENT_PHONE');
  assert.equal(lib.validateTransfer({ amount: 999999, balance: 9999999, recipientPhone: '71234567' }).error,
    'TRANSFER_LIMIT_EXCEEDED');
  assert.equal(lib.validateTransfer({ amount: -5 }).error, 'INVALID_AMOUNT');
});

test('PaymentService: manual verification, external send never succeeds', async () => {
  const svc = new PaymentService(new ManualVerificationProvider(), { env: {} });
  const described = svc.describe();
  assert.equal(described.provider, 'manual-verification');
  assert.equal(described.externalPaymentsConfigured, false);
  assert.equal(described.merchantCredentialsConfigured, false);
  assert.equal(described.feeCollectionEnabled, false);
  const send = await svc.send({ amount: 50, recipientPhone: '71234567', balance: 100 });
  assert.equal(send.ok, false);
  assert.equal(send.status, 'PROVIDER_NOT_CONFIGURED');
  assert.match(send.message, /No money was sent/);
  const top = await svc.topUp({ amount: 200, phone: '71234567' });
  assert.equal(top.ok, false);
  assert.equal(top.status, 'PENDING_VERIFICATION');
  const instructions = svc.depositInstructions(null);
  assert.equal(instructions.receiving.number, '00000000');
  assert.equal(instructions.receiving.isTestDestination, true);
});

test('PaymentService: real provider refused without merchant credentials', () => {
  const realProvider = { name: 'orange-money-api', isReal: true, send: async () => ({ ok: true }) };
  assert.equal(merchantCredentialsConfigured({}), false);
  assert.equal(merchantCredentialsConfigured({ ORANGE_MONEY_MERCHANT_ID: 'm' }), false);
  assert.equal(merchantCredentialsConfigured(
    { ORANGE_MONEY_MERCHANT_ID: 'm', ORANGE_MONEY_API_KEY: 'k' }), true);
  assert.throws(() => new PaymentService(realProvider, { env: {} }),
    /PROVIDER_CREDENTIALS_REQUIRED/);
  const svc = new PaymentService(realProvider, {
    env: { ORANGE_MONEY_MERCHANT_ID: 'm', ORANGE_MONEY_API_KEY: 'k' } });
  assert.equal(svc.describe().externalPaymentsConfigured, true);
});

test('transaction categories map to honest ledger types', () => {
  assert.equal(lib.categoryForTxType('JOINING_REWARD'), 'Joining Reward');
  assert.equal(lib.categoryForTxType('DEPOSIT'), 'Deposits');
  assert.equal(lib.categoryForTxType('WITHDRAWAL'), 'Withdrawals');
  assert.equal(lib.categoryForTxType('TRANSFER_OUT'), 'Transfers');
  assert.equal(lib.categoryForTxType('LOAN_DISBURSEMENT'), 'Loans');
  assert.deepEqual(lib.txTypesForCategory('Deposits'), ['DEPOSIT']);
  assert.ok(lib.TRANSACTION_CATEGORIES.includes('Rewards'));
});

test('honest journey arithmetic: pending deposit, verified credit, pending withdrawal', () => {
  // Registration with promo off: balance 0.
  let balance = lib.joiningRewardAmount({ enabled: false, funded: false, amountBwp: 100 });
  assert.equal(balance, 0);
  // Deposit request: pending, balance unchanged until admin verifies.
  const deposit = lib.validateDepositRequest({ amount: 500 });
  assert.equal(deposit.status, 'PENDING_VERIFICATION');
  assert.equal(balance, 0);
  balance += deposit.amount; // admin verification credit
  assert.equal(balance, 500);
  // Fee is displayed in the quote but collecting it is refused.
  const quote = lib.calculateLoan({ amount: 1000, feePercent: 20 });
  assert.equal(quote.fee, 200);
  assert.equal(lib.feeCollectionDecision().httpStatus, 403);
  assert.equal(balance, 500); // unchanged: nothing deducted
  // Withdrawal request: pending, balance unchanged until admin processes.
  const withdrawal = lib.validateWithdrawalRequest({ amount: 200, balance });
  assert.equal(withdrawal.status, 'PENDING_PROCESSING');
  assert.equal(balance, 500);
  balance -= withdrawal.amount; // admin processing deduction
  assert.equal(balance, 300);
});
