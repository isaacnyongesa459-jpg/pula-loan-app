'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/lib');
const { PaymentService, SimulatedOrangeMoneyProvider } = require('../src/services/paymentService');

test('loan fee: default 20% simulation, added to repayable, never upfront', () => {
  const q = lib.calculateLoan({ amount: 1000, termMonths: 4 });
  assert.equal(q.feePercent, 20);
  assert.equal(q.fee, 200);
  assert.equal(q.totalRepayable, 1200);
  assert.equal(q.monthlyRepayment, 300);
  assert.equal(q.feeCollectedUpfront, false);
  assert.equal(q.simulated, true);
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

test('PIN hashing: scrypt hash verifies, wrong PIN and junk fail', () => {
  const hash = lib.hashPin('1234');
  assert.match(hash, /^scrypt\$/);
  assert.notEqual(hash, '1234');
  assert.equal(lib.verifyPin('1234', hash), true);
  assert.equal(lib.verifyPin('9999', hash), false);
  assert.equal(lib.verifyPin('1234', 'not-a-hash'), false);
  assert.notEqual(lib.hashPin('1234'), hash); // random salt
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

test('Botswana phone normalisation', () => {
  assert.equal(lib.normalizeBotswanaPhone('71234567'), '+26771234567');
  assert.equal(lib.normalizeBotswanaPhone('+267 71 234 567'), '+26771234567');
  assert.equal(lib.normalizeBotswanaPhone('26771234567'), '+26771234567');
  assert.equal(lib.normalizeBotswanaPhone('071234567'), '+26771234567');
  assert.equal(lib.normalizeBotswanaPhone('12345'), null);
  assert.equal(lib.normalizeBotswanaPhone('+1 555 123 4567'), null);
  assert.equal(lib.normalizeBotswanaPhone(null), null);
});

test('simulated payment outcomes', () => {
  assert.deepEqual(
    lib.decideSimulatedPayment({ amount: 100, balance: 500, recipientPhone: '71234567' }),
    { ok: true, status: 'SIMULATED_SUCCESS', reason: null, simulated: true });
  assert.equal(lib.decideSimulatedPayment({ amount: 600, balance: 500, recipientPhone: '71234567' }).reason,
    'INSUFFICIENT_SIMULATED_BALANCE');
  assert.equal(lib.decideSimulatedPayment({ amount: 10, balance: 500, recipientPhone: '123' }).reason,
    'INVALID_RECIPIENT_PHONE');
  assert.equal(lib.decideSimulatedPayment({ amount: 999999, balance: 9999999, recipientPhone: '71234567' }).reason,
    'SIMULATED_LIMIT_EXCEEDED');
  assert.equal(lib.decideSimulatedPayment({ amount: -5 }).reason, 'INVALID_AMOUNT');
  assert.equal(lib.decideSimulatedPayment({ amount: 0 }).ok, false);
});

test('PaymentService: simulated Orange Money provider only', async () => {
  const svc = new PaymentService();
  assert.equal(svc.describe().simulated, true);
  const ok = await svc.send({ amount: 50, recipientPhone: '71234567', balance: 100 });
  assert.equal(ok.status, 'SIMULATED_SUCCESS');
  assert.equal(ok.provider, 'simulated-orange-money');
  assert.match(ok.reference, /^SIM-OM-/);
  assert.match(ok.message, /No real money moved/);
  const fail = await svc.send({ amount: 5000, recipientPhone: '71234567', balance: 100 });
  assert.equal(fail.ok, false);
  const top = await svc.topUp({ amount: 200, phone: '71234567' });
  assert.equal(top.ok, true);
  // A non-simulated provider must be refused by this sandbox build.
  assert.throws(() => new PaymentService({ simulated: false, name: 'real' }), /only a simulated/);
  assert.equal(new SimulatedOrangeMoneyProvider().mode, 'sandbox');
});

test('sandbox constants state the safety contract', () => {
  assert.equal(lib.SANDBOX.mode, 'sandbox');
  assert.equal(lib.SANDBOX.realLending, false);
  assert.equal(lib.SANDBOX.realPayments, false);
  assert.equal(lib.SANDBOX.defaultLoanFeePercent, 20);
});

test('demo wallet: welcome bonus, withdrawal validation, categories', () => {
  assert.equal(lib.SANDBOX.welcomeBonusBwp, 100);
  assert.equal(lib.SANDBOX.minDemoWithdrawalBwp, 200);
  assert.equal(lib.SANDBOX.demoRecipientPlaceholder, '00000000');
  assert.equal(lib.validateDemoWithdrawal({ amount: 199, balance: 1000 }).error, 'BELOW_MINIMUM_WITHDRAWAL');
  assert.equal(lib.validateDemoWithdrawal({ amount: 500, balance: 400 }).error, 'INSUFFICIENT_SIMULATED_BALANCE');
  assert.deepEqual(lib.validateDemoWithdrawal({ amount: 200, balance: 200 }),
    { ok: true, amount: 200, simulated: true });
  assert.equal(lib.categoryForTxType('WELCOME_BONUS'), 'Welcome Bonus');
  assert.equal(lib.categoryForTxType('DEMO_DEPOSIT'), 'Demo Deposits');
  assert.equal(lib.categoryForTxType('DEMO_WITHDRAWAL'), 'Demo Withdrawals');
  assert.equal(lib.categoryForTxType('LOAN_FEE_SIMULATED'), 'Loan Fee Simulations');
  assert.equal(lib.categoryForTxType('LOAN_DISBURSEMENT_SIMULATED'), 'Loan Disbursement Simulations');
  assert.ok(lib.TRANSACTION_CATEGORIES.includes('Rewards'));
});

test('demo wallet journey arithmetic: P100 bonus, deposit, 20% fee, withdrawal', () => {
  let balance = lib.SANDBOX.welcomeBonusBwp; // register -> P100
  balance += 500; // demo deposit
  const fee = lib.calculateLoan({ amount: 1000, feePercent: 20 }).fee;
  assert.equal(fee, 200);
  assert.ok(balance >= fee);
  balance -= fee; // pay simulated fee from wallet
  assert.equal(balance, 400);
  assert.equal(lib.validateDemoWithdrawal({ amount: 200, balance }).ok, true);
  balance -= 200;
  assert.equal(balance, 200);
});
