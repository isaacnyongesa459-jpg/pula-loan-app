'use strict';
/**
 * All API routes — SANDBOX / TEST MODE ONLY.
 * Simulated money only: no real lending, no real Orange Money/banking,
 * the loan fee is a simulation added to the repayable total and is
 * never collected upfront, and verificationStatus is never upgraded
 * by this code (unverified stays UNVERIFIED).
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const lib = require('./lib');
const { getPrisma, databaseStatus } = require('./db');
const { requireAuth, requireAdmin, tokenSecret } = require('./middleware/auth');
const { PaymentService } = require('./services/paymentService');

const payments = new PaymentService(); // simulated provider only (guarded)
const num = (d) => (d === null || d === undefined ? null : Number(d));
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parse(schema, body, res) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return null;
  }
  return r.data;
}

async function audit(prisma, actorType, actorId, action, entityType, entityId, detail) {
  try { await prisma.auditLog.create({ data: { actorType, actorId, action, entityType, entityId, detail: detail ?? undefined } }); }
  catch { /* audit must never break the request in sandbox */ }
}
async function notify(prisma, userId, title, body) {
  try { await prisma.notification.create({ data: { userId, title, body } }); } catch { /* non-fatal */ }
}
async function getConfigNumber(prisma, key, fallback) {
  const row = await prisma.appConfig.findUnique({ where: { key } });
  const v = row ? Number(row.value) : fallback;
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}
const getWelcomeBonus = (prisma) => getConfigNumber(prisma, 'welcome_bonus_bwp', lib.SANDBOX.welcomeBonusBwp);
const getWithdrawalMin = (prisma) => getConfigNumber(prisma, 'min_demo_withdrawal_bwp', lib.SANDBOX.minDemoWithdrawalBwp);
/** Atomic conditional debit: succeeds only if balance covers amount (no negatives). */
async function debitWallet(tx, userId, amount) {
  const r = await tx.wallet.updateMany({
    where: { userId, balanceBwp: { gte: amount } },
    data: { balanceBwp: { decrement: amount } },
  });
  if (!r.count) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
  return tx.wallet.findUnique({ where: { userId } });
}
async function findIdempotent(prisma, userId, key) {
  if (!key) return null;
  return prisma.transaction.findFirst({ where: { userId, idempotencyKey: key } });
}
async function getFeePercent(prisma) {
  const row = await prisma.appConfig.findUnique({ where: { key: 'loan_fee_percent' } });
  const v = row ? Number(row.value) : lib.SANDBOX.defaultLoanFeePercent;
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : lib.SANDBOX.defaultLoanFeePercent;
}
function publicUser(u) {
  return { id: u.id, phone: u.phone, email: u.email, fullName: u.fullName, status: u.status, referralCode: u.referralCode, createdAt: u.createdAt };
}

function createRouter() {
  const router = express.Router();

  // Health works even without a database so the service can boot for checks.
  router.get('/health', (req, res) => {
    res.json({
      status: 'ok', service: 'pula-finance-botswana-backend',
      mode: 'sandbox', simulatedMoney: true, realLending: false, realPayments: false,
      currency: 'BWP', database: databaseStatus(), payments: payments.describe(),
      message: 'Sandbox/test mode. No real money moves.',
    });
  });

  // Everything below needs a database; be honest when it is not configured.
  router.use((req, res, next) => {
    if (!getPrisma()) {
      return res.status(503).json({
        error: 'DATABASE_NOT_CONFIGURED', mode: 'sandbox',
        message: 'DATABASE_URL is not configured (or Prisma client not generated). API unavailable; /health still responds.',
      });
    }
    if (!tokenSecret()) {
      return res.status(503).json({ error: 'AUTH_NOT_CONFIGURED', message: 'JWT_SECRET is not set on the server.' });
    }
    return next();
  });

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

  // ---------------- auth ----------------
  const registerSchema = z.object({
    fullName: z.string().trim().min(2).max(100),
    phone: z.string().min(8).max(20),
    pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits'),
    email: z.string().email().optional(),
    referralCode: z.string().max(40).optional(),
    orangeMoneyNumber: z.string().min(8).max(20).optional(),
    orangeMoneyHolder: z.string().trim().min(2).max(100).optional(),
  });
  router.post('/auth/register', authLimiter, asyncH(async (req, res) => {
    const body = parse(registerSchema, req.body, res); if (!body) return;
    const phone = lib.normalizeBotswanaPhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter a valid Botswana mobile number, e.g. +267 71 234 567.' });
    const prisma = getPrisma();
    if (await prisma.user.findUnique({ where: { phone } })) {
      return res.status(409).json({ error: 'PHONE_ALREADY_REGISTERED', message: 'This phone number already has a sandbox account. Sign in instead.' });
    }
    let referrer = null;
    if (body.referralCode) referrer = await prisma.user.findUnique({ where: { referralCode: body.referralCode.trim().toUpperCase() } });
    const orangeNumber = body.orangeMoneyNumber ? lib.normalizeBotswanaPhone(body.orangeMoneyNumber) : phone;
    if (!orangeNumber) return res.status(400).json({ error: 'INVALID_ORANGE_MONEY_NUMBER', message: 'Enter a valid Botswana Orange Money number, e.g. +267 71 234 567.' });
    const orangeHolder = body.orangeMoneyHolder || body.fullName;
    // One-time P100 Welcome Bonus in DEMO BWP (admin-configurable, fictional).
    const starting = lib.roundMoney(await getWelcomeBonus(prisma));
    const user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          fullName: body.fullName, phone, email: body.email || null,
          pinHash: lib.hashPin(body.pin),
          referralCode: lib.generateReferralCode(body.fullName),
          referredById: referrer ? referrer.id : null,
          orangeMoneyNumber: orangeNumber, orangeMoneyHolder: orangeHolder,
          profile: { create: {} }, // verificationStatus stays UNVERIFIED
          wallet: { create: { balanceBwp: starting, welcomeBonusGrantedAt: new Date() } },
          financialAccounts: { create: { kind: 'ORANGE_MONEY', label: 'Orange Money (simulated)',
            accountReference: orangeNumber, holderName: orangeHolder, isPrimary: true } },
          savingsAccounts: { create: { label: 'Sandbox savings' } },
        },
      });
      if (starting > 0) {
        await tx.transaction.create({ data: {
          userId: u.id, type: 'WELCOME_BONUS', amountBwp: starting, balanceAfterBwp: starting,
          reference: lib.generateReference('DEMO-WELCOME'), idempotencyKey: `welcome-bonus:${u.id}`,
          narration: 'Welcome Bonus — DEMO BWP, fictional, no cash value, not withdrawable as real money',
        } });
      }
      if (referrer) {
        await tx.referral.create({ data: { referrerId: referrer.id, referredUserId: u.id, status: 'REWARDED' } });
        await tx.reward.create({ data: { userId: referrer.id, kind: 'REFERRAL_POINTS', points: 50, note: 'Sandbox referral points (not cash)' } });
        await tx.reward.create({ data: { userId: u.id, kind: 'WELCOME_POINTS', points: 20, note: 'Sandbox welcome points (not cash)' } });
      }
      await tx.notification.create({ data: { userId: u.id, title: 'Welcome Bonus received (DEMO)',
        body: `BWP ${starting.toFixed(2)} DEMO Welcome Bonus credited to your demo wallet. Fictional — no cash value.` } });
      await tx.notification.create({ data: { userId: u.id, title: 'Welcome to Pula Finance (Sandbox)',
        body: 'This is a test environment. Balances are simulated and no real money moves.' } });
      return u;
    });
    return res.status(201).json({ user: publicUser(user), mode: 'sandbox', welcomeBonusBwp: starting, simulatedBalanceBwp: starting,
      message: 'Sandbox account created. Sign in with your phone number and PIN.' });
  }));

  const loginSchema = z.object({ phone: z.string().min(8).max(20), pin: z.string().regex(/^\d{4,6}$/) });
  router.post('/auth/login', authLimiter, asyncH(async (req, res) => {
    const body = parse(loginSchema, req.body, res); if (!body) return;
    const phone = lib.normalizeBotswanaPhone(body.phone);
    const prisma = getPrisma();
    const user = phone ? await prisma.user.findUnique({ where: { phone } }) : null;
    if (!user || !lib.verifyPin(body.pin, user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Phone number or PIN is incorrect.' });
    }
    if (user.status === 'SUSPENDED') return res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'This sandbox account is suspended.' });
    const ttl = 60 * 60 * 24 * 7;
    const token = lib.signToken({ sub: user.id, role: 'user' }, tokenSecret(), { expiresInSeconds: ttl });
    await prisma.session.create({ data: { userId: user.id, tokenHash: lib.hashToken(token), expiresAt: new Date(Date.now() + ttl * 1000) } });
    return res.json({ token, user: publicUser(user), mode: 'sandbox' });
  }));

  router.post('/auth/logout', requireAuth, asyncH(async (req, res) => {
    await getPrisma().session.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
    return res.status(204).end();
  }));

  router.get('/me', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [profile, wallet] = await Promise.all([
      prisma.profile.findUnique({ where: { userId: req.user.id } }),
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
    ]);
    return res.json({ user: publicUser(req.user), profile, wallet: wallet && { ...wallet, balanceBwp: num(wallet.balanceBwp), simulated: true }, mode: 'sandbox' });
  }));

  const profileSchema = z.object({
    fullName: z.string().trim().min(2).max(100).optional(),
    email: z.string().email().optional(),
    dateOfBirth: z.string().datetime().optional(),
    address: z.string().max(300).optional(), city: z.string().max(100).optional(),
    employmentStatus: z.string().max(100).optional(),
    monthlyIncomeBwp: z.number().min(0).max(10000000).optional(),
    idNumber: z.string().max(30).optional(),
    // verificationStatus is deliberately NOT accepted: unverified stays unverified.
  });
  router.put('/me/profile', requireAuth, asyncH(async (req, res) => {
    const body = parse(profileSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const { fullName, email, dateOfBirth, ...rest } = body;
    if (fullName || email) await prisma.user.update({ where: { id: req.user.id }, data: { fullName, email } });
    const profile = await prisma.profile.upsert({
      where: { userId: req.user.id },
      create: { userId: req.user.id, ...rest, dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null },
      update: { ...rest, ...(dateOfBirth ? { dateOfBirth: new Date(dateOfBirth) } : {}) },
    });
    return res.json({ profile, note: 'Profile saved. Identity remains UNVERIFIED in sandbox mode.' });
  }));

  // ---------------- wallet / transfers (simulated) ----------------
  router.get('/wallet', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [wallet, grouped] = await Promise.all([
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
      prisma.transaction.groupBy({ by: ['type'], where: { userId: req.user.id, status: 'SIMULATED_SUCCESS' },
        _sum: { amountBwp: true } }),
    ]);
    const byType = Object.fromEntries(grouped.map((g) => [g.type, Math.abs(num(g._sum.amountBwp) ?? 0)]));
    return res.json({ balanceBwp: num(wallet?.balanceBwp) ?? 0, currency: 'DEMO BWP', simulated: true, mode: 'sandbox',
      welcomeBonusGranted: !!wallet?.welcomeBonusGrantedAt,
      breakdown: {
        welcomeBonusBwp: byType.WELCOME_BONUS ?? 0,
        demoDepositsBwp: (byType.DEMO_DEPOSIT ?? 0) + (byType.SIMULATED_TOPUP ?? 0),
        demoWithdrawalsBwp: byType.DEMO_WITHDRAWAL ?? 0,
        loanFeeSimulationsBwp: byType.LOAN_FEE_SIMULATED ?? 0,
        loanDisbursementsBwp: byType.LOAN_DISBURSEMENT_SIMULATED ?? 0,
      },
      registeredOrangeMoney: req.user.orangeMoneyNumber
        ? { numberMasked: req.user.orangeMoneyNumber.replace(/.(?=.{3})/g, '•'), holder: req.user.orangeMoneyHolder }
        : null,
      note: 'DEMO BWP only — fictional, no cash value, not redeemable.' });
  }));

  const walletAmountSchema = z.object({ amount: z.number().positive().max(1000000),
    idempotencyKey: z.string().trim().min(4).max(120).optional() });
  // Demo deposit: fictional destination 00000000, simulated credit only.
  router.post('/wallet/deposit', requireAuth, asyncH(async (req, res) => {
    const body = parse(walletAmountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const existing = await findIdempotent(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ simulated: true, duplicate: true, reference: existing.reference,
        balanceBwp: num(w?.balanceBwp) ?? 0, message: 'Demo deposit already recorded. No real money moved.' });
    }
    const reference = lib.generateReference('DEMO-DEP');
    const wallet = await prisma.$transaction(async (tx) => {
      const w = await tx.wallet.upsert({ where: { userId: req.user.id },
        create: { userId: req.user.id, balanceBwp: body.amount },
        update: { balanceBwp: { increment: body.amount } } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'DEMO_DEPOSIT', amountBwp: body.amount,
        balanceAfterBwp: w.balanceBwp, reference, idempotencyKey: body.idempotencyKey || null,
        counterpartyPhone: lib.SANDBOX.demoRecipientPlaceholder,
        narration: 'Demo deposit — fictional destination 00000000, no real money' } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Demo deposit simulated',
        body: `BWP ${body.amount.toFixed(2)} DEMO credited. Reference ${reference}. No real money moved.` } });
      return w;
    });
    return res.json({ simulated: true, reference, balanceBwp: num(wallet.balanceBwp),
      message: 'DEMO MODE: fictional payment destination 00000000. No actual Orange Money transaction occurred.' });
  }));

  // Demo withdrawal: registered number only, min P200, never redeemable.
  router.post('/wallet/withdraw', requireAuth, asyncH(async (req, res) => {
    const body = parse(walletAmountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    if (!req.user.orangeMoneyNumber) {
      return res.status(422).json({ error: 'NO_REGISTERED_ORANGE_MONEY', simulated: true,
        message: 'Register an Orange Money number in Financial Accounts first.' });
    }
    const existing = await findIdempotent(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ simulated: true, duplicate: true, status: 'Demo Withdrawal Completed',
        reference: existing.reference, balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Demo withdrawal already recorded. No money was sent.' });
    }
    const min = await getWithdrawalMin(prisma);
    const wallet0 = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const check = lib.validateDemoWithdrawal({ amount: body.amount, balance: num(wallet0?.balanceBwp) ?? 0, min });
    if (!check.ok) return res.status(422).json({ error: check.error, minBwp: min, simulated: true,
      message: check.error === 'BELOW_MINIMUM_WITHDRAWAL'
        ? `Minimum demo withdrawal is BWP ${min.toFixed(2)}.` : 'Demo withdrawal could not be simulated.' });
    const reference = lib.generateReference('DEMO-WD');
    const wallet = await prisma.$transaction(async (tx) => {
      const w = await debitWallet(tx, req.user.id, check.amount);
      await tx.transaction.create({ data: { userId: req.user.id, type: 'DEMO_WITHDRAWAL', amountBwp: -check.amount,
        balanceAfterBwp: w.balanceBwp, reference, idempotencyKey: body.idempotencyKey || null,
        counterpartyPhone: req.user.orangeMoneyNumber, counterpartyName: req.user.orangeMoneyHolder,
        narration: 'Demo Withdrawal Completed — simulated, not redeemable, no money sent' } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Demo Withdrawal Completed',
        body: `BWP ${check.amount.toFixed(2)} DEMO simulated withdrawal. Reference ${reference}. No money was sent.` } });
      return w;
    });
    return res.json({ simulated: true, status: 'Demo Withdrawal Completed', reference,
      amountBwp: check.amount, balanceBwp: num(wallet.balanceBwp),
      destinationMasked: req.user.orangeMoneyNumber.replace(/.(?=.{3})/g, '•'),
      message: 'Simulated only — not redeemable for cash. No money will be sent to the registered phone number.' });
  }));

  // Update registered Orange Money number (PIN check required).
  router.put('/me/orange-money', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ number: z.string().min(8).max(20),
      holder: z.string().trim().min(2).max(100), pin: z.string().regex(/^\d{4,6}$/) }), req.body, res); if (!body) return;
    if (!lib.verifyPin(body.pin, req.user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_PIN', message: 'PIN incorrect — number not updated.' });
    }
    const number = lib.normalizeBotswanaPhone(body.number);
    if (!number) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter a valid Botswana number, e.g. +267 71 234 567.' });
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: req.user.id },
        data: { orangeMoneyNumber: number, orangeMoneyHolder: body.holder } });
      await tx.financialAccount.updateMany({ where: { userId: req.user.id, kind: 'ORANGE_MONEY', isPrimary: true },
        data: { accountReference: number, holderName: body.holder } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Registered Orange Money updated (simulated)',
        body: 'Demo withdrawals now use your updated registered number (masked in app).' } });
    });
    return res.json({ ok: true, simulated: true, numberMasked: number.replace(/.(?=.{3})/g, '•'), holder: body.holder,
      note: 'UNVERIFIED sandbox number; not linked to real Orange Money.' });
  }));

  const amountSchema = z.object({ amount: z.number().positive().max(1000000) });
  router.post('/wallet/topup', requireAuth, asyncH(async (req, res) => {
    const body = parse(amountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const result = await payments.topUp({ amount: body.amount, phone: req.user.phone });
    if (!result.ok) return res.status(422).json({ error: result.reason, simulated: true, message: result.message });
    const wallet = await prisma.$transaction(async (tx) => {
      const w = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { increment: body.amount } } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'DEMO_DEPOSIT', amountBwp: body.amount,
        balanceAfterBwp: w.balanceBwp, reference: result.reference, narration: 'Simulated top-up (no real money)' } });
      return w;
    });
    return res.json({ simulated: true, reference: result.reference, balanceBwp: num(wallet.balanceBwp), message: result.message });
  }));

  const transferSchema = z.object({
    recipientPhone: z.string().min(8).max(20), amount: z.number().positive().max(1000000),
    narration: z.string().max(200).optional(),
  });
  // Internal sandbox transfer to another Pula Finance sandbox user.
  router.post('/wallet/transfer', requireAuth, asyncH(async (req, res) => {
    const body = parse(transferSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const phone = lib.normalizeBotswanaPhone(body.recipientPhone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter a valid Botswana mobile number.' });
    if (phone === req.user.phone) return res.status(400).json({ error: 'SELF_TRANSFER', message: 'You cannot transfer to yourself.' });
    const recipient = await prisma.user.findUnique({ where: { phone } });
    if (!recipient) return res.status(404).json({ error: 'RECIPIENT_NOT_FOUND', simulated: true,
      message: 'No sandbox account with that number. Use simulated Orange Money send for external numbers.' });
    const myWallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const decision = lib.decideSimulatedPayment({ amount: body.amount, balance: num(myWallet.balanceBwp), recipientPhone: phone });
    if (!decision.ok) return res.status(422).json({ error: decision.reason, simulated: true, message: 'Simulated transfer failed. No real money moved.' });
    const reference = lib.generateReference('SIM-TRF');
    const wallet = await prisma.$transaction(async (tx) => {
      const from = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { decrement: body.amount } } });
      if (num(from.balanceBwp) < 0) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
      const to = await tx.wallet.upsert({ where: { userId: recipient.id }, create: { userId: recipient.id, balanceBwp: body.amount },
        update: { balanceBwp: { increment: body.amount } } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'TRANSFER_OUT_SIMULATED', amountBwp: -body.amount,
        balanceAfterBwp: from.balanceBwp, counterpartyPhone: phone, counterpartyName: recipient.fullName,
        reference, narration: body.narration || 'Simulated transfer' } });
      await tx.transaction.create({ data: { userId: recipient.id, type: 'TRANSFER_IN_SIMULATED', amountBwp: body.amount,
        balanceAfterBwp: to.balanceBwp, counterpartyPhone: req.user.phone, counterpartyName: req.user.fullName,
        reference: `${reference}-IN`, narration: body.narration || 'Simulated transfer received' } });
      await tx.notification.create({ data: { userId: recipient.id, title: 'Simulated transfer received',
        body: `BWP ${body.amount.toFixed(2)} (simulated) from ${req.user.fullName}. No real money moved.` } });
      return from;
    });
    return res.json({ simulated: true, reference, balanceBwp: num(wallet.balanceBwp),
      message: 'Simulated transfer complete. No real money moved.' });
  }));

  // Simulated Orange Money send to any BW number (never contacts Orange).
  router.post('/wallet/orange-money/send', requireAuth, asyncH(async (req, res) => {
    const body = parse(transferSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const myWallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const result = await payments.send({ amount: body.amount, recipientPhone: body.recipientPhone, balance: num(myWallet.balanceBwp) });
    if (!result.ok) {
      await prisma.transaction.create({ data: { userId: req.user.id, type: 'ORANGE_MONEY_SEND_SIMULATED',
        status: 'SIMULATED_FAILED', amountBwp: -body.amount, counterpartyPhone: result.recipientPhone,
        reference: result.reference, narration: `Simulated Orange Money send failed: ${result.reason}` } });
      return res.status(422).json({ error: result.reason, simulated: true, reference: result.reference, message: result.message });
    }
    const wallet = await prisma.$transaction(async (tx) => {
      const w = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { decrement: body.amount } } });
      if (num(w.balanceBwp) < 0) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'ORANGE_MONEY_SEND_SIMULATED', amountBwp: -body.amount,
        balanceAfterBwp: w.balanceBwp, counterpartyPhone: result.recipientPhone, reference: result.reference,
        narration: body.narration || 'Simulated Orange Money send (no real money)' } });
      return w;
    });
    return res.json({ simulated: true, provider: result.provider, reference: result.reference,
      balanceBwp: num(wallet.balanceBwp), message: result.message });
  }));

  // ---------------- beneficiaries & financial accounts ----------------
  router.get('/beneficiaries', requireAuth, asyncH(async (req, res) => {
    return res.json({ beneficiaries: await getPrisma().beneficiary.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'asc' } }) });
  }));
  router.post('/beneficiaries', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ name: z.string().trim().min(2).max(100), phone: z.string().min(8).max(20) }), req.body, res); if (!body) return;
    const phone = lib.normalizeBotswanaPhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter a valid Botswana mobile number.' });
    const b = await getPrisma().beneficiary.upsert({
      where: { userId_phone: { userId: req.user.id, phone } },
      create: { userId: req.user.id, name: body.name, phone }, update: { name: body.name },
    });
    return res.status(201).json({ beneficiary: b });
  }));
  router.delete('/beneficiaries/:id', requireAuth, asyncH(async (req, res) => {
    const r = await getPrisma().beneficiary.deleteMany({ where: { id: req.params.id, userId: req.user.id } });
    if (!r.count) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.status(204).end();
  }));

  router.get('/financial-accounts', requireAuth, asyncH(async (req, res) => {
    return res.json({ accounts: await getPrisma().financialAccount.findMany({ where: { userId: req.user.id } }),
      note: 'Labels only in sandbox mode. Accounts are UNVERIFIED and not linked to any real bank or Orange Money.' });
  }));
  router.post('/financial-accounts', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ kind: z.enum(['ORANGE_MONEY', 'BANK', 'OTHER']),
      label: z.string().trim().min(2).max(100), accountReference: z.string().trim().min(4).max(60) }), req.body, res); if (!body) return;
    // verificationStatus intentionally ignored/not accepted: always UNVERIFIED.
    const account = await getPrisma().financialAccount.create({ data: { userId: req.user.id, ...body } });
    return res.status(201).json({ account, note: 'Saved as UNVERIFIED. Sandbox mode does not verify or link real accounts.' });
  }));
  router.delete('/financial-accounts/:id', requireAuth, asyncH(async (req, res) => {
    const r = await getPrisma().financialAccount.deleteMany({ where: { id: req.params.id, userId: req.user.id } });
    if (!r.count) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.status(204).end();
  }));

  // ---------------- loans (simulated) ----------------
  router.get('/loans/quote', requireAuth, asyncH(async (req, res) => {
    const amount = Number(req.query.amount); const termMonths = Number(req.query.termMonths || 1);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    const feePercent = await getFeePercent(getPrisma());
    try { return res.json({ quote: lib.calculateLoan({ amount, feePercent, termMonths }),
      note: 'Simulation only. The fee is included in the total repayable and is never collected upfront.' }); }
    catch (e) { return res.status(400).json({ error: 'INVALID_QUOTE', message: e.message }); }
  }));

  router.post('/loans/apply', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ amount: z.number().positive().max(500000),
      termMonths: z.number().int().min(1).max(60), purpose: z.string().trim().min(3).max(300) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const feePercent = await getFeePercent(prisma);
    const calc = lib.calculateLoan({ amount: body.amount, feePercent, termMonths: body.termMonths });
    const application = await prisma.loanApplication.create({ data: {
      userId: req.user.id, amountBwp: calc.principal, feePercent: calc.feePercent, feeBwp: calc.fee,
      totalRepayableBwp: calc.totalRepayable, termMonths: calc.termMonths,
      monthlyRepaymentBwp: calc.monthlyRepayment, purpose: body.purpose } });
    await notify(prisma, req.user.id, 'Loan application received (Sandbox)',
      `Simulated application for BWP ${calc.principal.toFixed(2)} is pending review. No real loan and no upfront fee.`);
    return res.status(201).json({ application, calculation: calc, simulated: true,
      message: 'Simulated application submitted for review. No real loan, and no fee is collected upfront.' });
  }));

  router.get('/loans/applications', requireAuth, asyncH(async (req, res) => {
    const applications = await getPrisma().loanApplication.findMany({
      where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, include: { loan: true } });
    return res.json({ applications, simulated: true });
  }));
  router.get('/loans', requireAuth, asyncH(async (req, res) => {
    const loans = await getPrisma().loan.findMany({
      where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, include: { repayments: true } });
    return res.json({ loans, simulated: true });
  }));
  // Pay simulated loan fee from DEMO wallet (never real money / approval condition).
  router.post('/loans/applications/:id/pay-fee', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ idempotencyKey: z.string().trim().min(4).max(120).optional() }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const app = await prisma.loanApplication.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!app) return res.status(404).json({ error: 'NOT_FOUND' });
    if (app.demoFeePaidAt) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ simulated: true, duplicate: true, reference: app.demoFeeReference,
        balanceBwp: num(w?.balanceBwp) ?? 0, message: 'Simulated fee already paid from DEMO wallet.' });
    }
    const fee = num(app.feeBwp);
    const wallet0 = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    if (lib.toCents(fee) > lib.toCents(num(wallet0?.balanceBwp) ?? 0)) {
      return res.status(422).json({ error: 'INSUFFICIENT_SIMULATED_BALANCE', simulated: true, feeBwp: fee,
        balanceBwp: num(wallet0?.balanceBwp) ?? 0,
        message: 'Insufficient DEMO BWP balance. Add a demo deposit first — no real money is required.' });
    }
    const reference = lib.generateReference('DEMO-FEE');
    const result = await prisma.$transaction(async (tx) => {
      const w = await debitWallet(tx, req.user.id, fee);
      const application = await tx.loanApplication.update({ where: { id: app.id },
        data: { demoFeePaidAt: new Date(), demoFeeReference: reference } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'LOAN_FEE_SIMULATED', amountBwp: -fee,
        balanceAfterBwp: w.balanceBwp, reference, idempotencyKey: body.idempotencyKey || `loan-fee:${app.id}`,
        narration: 'Loan Fee Simulation paid from DEMO wallet — no real money, not an approval condition' } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Simulated loan fee paid from DEMO wallet',
        body: `BWP ${fee.toFixed(2)} DEMO deducted. Reference ${reference}. This does not guarantee approval.` } });
      return { application, balanceBwp: num(w.balanceBwp) };
    });
    return res.json({ simulated: true, reference, feeBwp: fee, ...result,
      message: 'Simulated fee deducted from DEMO wallet. No real payment and no approval guarantee.' });
  }));

  router.get('/loans/:id', requireAuth, asyncH(async (req, res) => {
    const loan = await getPrisma().loan.findFirst({ where: { id: req.params.id, userId: req.user.id }, include: { repayments: true } });
    if (!loan) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.json({ loan, simulated: true });
  }));
  router.post('/loans/:id/repay', requireAuth, asyncH(async (req, res) => {
    const body = parse(amountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const loan = await prisma.loan.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!loan) return res.status(404).json({ error: 'NOT_FOUND' });
    if (loan.status !== 'ACTIVE') return res.status(422).json({ error: 'LOAN_NOT_ACTIVE', simulated: true });
    if (lib.toCents(body.amount) > lib.toCents(num(loan.outstandingBwp))) {
      return res.status(422).json({ error: 'AMOUNT_EXCEEDS_OUTSTANDING', simulated: true,
        outstandingBwp: num(loan.outstandingBwp) });
    }
    const myWallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const decision = lib.decideSimulatedPayment({ amount: body.amount, balance: num(myWallet.balanceBwp), limit: Number.MAX_SAFE_INTEGER });
    if (!decision.ok) return res.status(422).json({ error: decision.reason, simulated: true });
    const reference = lib.generateReference('SIM-REPAY');
    const updated = await prisma.$transaction(async (tx) => {
      const w = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { decrement: body.amount } } });
      if (num(w.balanceBwp) < 0) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
      const outstanding = lib.roundMoney(num(loan.outstandingBwp) - body.amount);
      const l = await tx.loan.update({ where: { id: loan.id },
        data: { outstandingBwp: outstanding, status: outstanding <= 0 ? 'PAID' : 'ACTIVE' } });
      await tx.repayment.create({ data: { loanId: loan.id, amountBwp: body.amount } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'LOAN_REPAYMENT_SIMULATED',
        amountBwp: -body.amount, balanceAfterBwp: w.balanceBwp, reference,
        narration: 'Simulated loan repayment (no real money)' } });
      return { loan: l, balanceBwp: num(w.balanceBwp) };
    });
    return res.json({ simulated: true, reference, ...updated, message: 'Simulated repayment recorded. No real money moved.' });
  }));

  // ---------------- transactions / statement ----------------
  router.get('/transactions', requireAuth, asyncH(async (req, res) => {
    const take = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const category = req.query.category ? String(req.query.category) : null;
    const q = req.query.q ? String(req.query.q).trim() : '';
    const types = category ? Object.keys(lib.TRANSACTION_CATEGORIES.includes(category)
      ? Object.fromEntries(Object.entries({ WELCOME_BONUS: 'Welcome Bonus', DEMO_DEPOSIT: 'Demo Deposits',
          SIMULATED_TOPUP: 'Demo Deposits', DEMO_WITHDRAWAL: 'Demo Withdrawals',
          LOAN_FEE_SIMULATED: 'Loan Fee Simulations', LOAN_DISBURSEMENT_SIMULATED: 'Loan Disbursement Simulations',
          TRANSFER_OUT_SIMULATED: 'Transfers', TRANSFER_IN_SIMULATED: 'Transfers',
          ORANGE_MONEY_SEND_SIMULATED: 'Transfers' }).filter(([, c]) => c === category))
      : {}) : null;
    const transactions = await getPrisma().transaction.findMany({
      where: { userId: req.user.id, ...(types ? { type: { in: types } } : {}),
        ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
          { narration: { contains: q, mode: 'insensitive' } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take });
    return res.json({ transactions: transactions.map((t) => ({ ...t, category: lib.categoryForTxType(t.type) })),
      categories: lib.TRANSACTION_CATEGORIES, simulated: true });
  }));
  router.get('/transactions/statement', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [wallet, aggIn, aggOut, count] = await Promise.all([
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
      prisma.transaction.aggregate({ where: { userId: req.user.id, amountBwp: { gt: 0 }, status: 'SIMULATED_SUCCESS' }, _sum: { amountBwp: true } }),
      prisma.transaction.aggregate({ where: { userId: req.user.id, amountBwp: { lt: 0 }, status: 'SIMULATED_SUCCESS' }, _sum: { amountBwp: true } }),
      prisma.transaction.count({ where: { userId: req.user.id } }),
    ]);
    return res.json({ simulated: true, currency: 'BWP', balanceBwp: num(wallet?.balanceBwp) ?? 0,
      totalInBwp: num(aggIn._sum.amountBwp) ?? 0, totalOutBwp: Math.abs(num(aggOut._sum.amountBwp) ?? 0),
      transactionCount: count, note: 'Sandbox statement of simulated activity only.' });
  }));

  // ---------------- savings & goals (simulated) ----------------
  router.get('/savings', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [accounts, goals] = await Promise.all([
      prisma.savingsAccount.findMany({ where: { userId: req.user.id } }),
      prisma.savingsGoal.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return res.json({ accounts, goals, simulated: true });
  }));
  router.post('/savings/accounts', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ label: z.string().trim().min(2).max(100) }), req.body, res); if (!body) return;
    const account = await getPrisma().savingsAccount.create({ data: { userId: req.user.id, label: body.label } });
    return res.status(201).json({ account, simulated: true });
  }));
  async function moveSavings(req, res, direction) {
    const body = parse(amountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const account = await prisma.savingsAccount.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!account) return res.status(404).json({ error: 'NOT_FOUND' });
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const source = direction === 'deposit' ? num(wallet.balanceBwp) : num(account.balanceBwp);
    if (lib.toCents(body.amount) > lib.toCents(source)) {
      return res.status(422).json({ error: 'INSUFFICIENT_SIMULATED_BALANCE', simulated: true });
    }
    const reference = lib.generateReference(direction === 'deposit' ? 'SIM-SAVE' : 'SIM-WD');
    const result = await prisma.$transaction(async (tx) => {
      const delta = direction === 'deposit' ? body.amount : -body.amount;
      const w = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { decrement: delta } } });
      const a = await tx.savingsAccount.update({ where: { id: account.id }, data: { balanceBwp: { increment: delta } } });
      if (num(w.balanceBwp) < 0 || num(a.balanceBwp) < 0) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
      await tx.transaction.create({ data: { userId: req.user.id,
        type: direction === 'deposit' ? 'SAVINGS_DEPOSIT_SIMULATED' : 'SAVINGS_WITHDRAWAL_SIMULATED',
        amountBwp: -delta, balanceAfterBwp: w.balanceBwp, reference, narration: `Simulated savings ${direction}` } });
      return { account: a, balanceBwp: num(w.balanceBwp) };
    });
    return res.json({ simulated: true, reference, ...result });
  }
  router.post('/savings/accounts/:id/deposit', requireAuth, asyncH((req, res) => moveSavings(req, res, 'deposit')));
  router.post('/savings/accounts/:id/withdraw', requireAuth, asyncH((req, res) => moveSavings(req, res, 'withdraw')));
  router.post('/savings/goals', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ title: z.string().trim().min(2).max(120),
      targetBwp: z.number().positive().max(10000000), targetDate: z.string().datetime().optional() }), req.body, res); if (!body) return;
    const goal = await getPrisma().savingsGoal.create({ data: { userId: req.user.id, title: body.title,
      targetBwp: body.targetBwp, targetDate: body.targetDate ? new Date(body.targetDate) : null } });
    return res.status(201).json({ goal, simulated: true });
  }));
  router.post('/savings/goals/:id/contribute', requireAuth, asyncH(async (req, res) => {
    const body = parse(amountSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    const goal = await prisma.savingsGoal.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!goal) return res.status(404).json({ error: 'NOT_FOUND' });
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    if (lib.toCents(body.amount) > lib.toCents(num(wallet.balanceBwp))) {
      return res.status(422).json({ error: 'INSUFFICIENT_SIMULATED_BALANCE', simulated: true });
    }
    const reference = lib.generateReference('SIM-GOAL');
    const result = await prisma.$transaction(async (tx) => {
      const w = await tx.wallet.update({ where: { userId: req.user.id }, data: { balanceBwp: { decrement: body.amount } } });
      if (num(w.balanceBwp) < 0) throw Object.assign(new Error('INSUFFICIENT_SIMULATED_BALANCE'), { status: 422 });
      const g = await tx.savingsGoal.update({ where: { id: goal.id }, data: { savedBwp: { increment: body.amount } } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'GOAL_CONTRIBUTION_SIMULATED',
        amountBwp: -body.amount, balanceAfterBwp: w.balanceBwp, reference, narration: `Simulated goal contribution: ${goal.title}` } });
      return { goal: g, balanceBwp: num(w.balanceBwp) };
    });
    return res.json({ simulated: true, reference, ...result });
  }));

  // ---------------- rewards & referrals (points only, never cash) ----------------
  router.get('/rewards', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [rewards, referrals] = await Promise.all([
      prisma.reward.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } }),
      prisma.referral.findMany({ where: { referrerId: req.user.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return res.json({ rewards, referrals, totalPoints: rewards.reduce((s, r) => s + r.points, 0),
      referralCode: req.user.referralCode, note: 'Sandbox points only. Not cash and not convertible to money.' });
  }));

  // ---------------- notifications ----------------
  router.get('/notifications', requireAuth, asyncH(async (req, res) => {
    const notifications = await getPrisma().notification.findMany({
      where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 100 });
    return res.json({ notifications, unread: notifications.filter((n) => !n.readAt).length });
  }));
  router.post('/notifications/:id/read', requireAuth, asyncH(async (req, res) => {
    const r = await getPrisma().notification.updateMany({
      where: { id: req.params.id, userId: req.user.id, readAt: null }, data: { readAt: new Date() } });
    if (!r.count) return res.status(404).json({ error: 'NOT_FOUND_OR_ALREADY_READ' });
    return res.json({ ok: true });
  }));
  router.post('/notifications/read-all', requireAuth, asyncH(async (req, res) => {
    await getPrisma().notification.updateMany({ where: { userId: req.user.id, readAt: null }, data: { readAt: new Date() } });
    return res.json({ ok: true });
  }));

  // ---------------- support ----------------
  router.get('/support/conversations', requireAuth, asyncH(async (req, res) => {
    const conversations = await getPrisma().supportConversation.findMany({
      where: { userId: req.user.id }, orderBy: { updatedAt: 'desc' }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    return res.json({ conversations });
  }));
  router.post('/support/conversations', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ subject: z.string().trim().min(3).max(160),
      message: z.string().trim().min(1).max(4000) }), req.body, res); if (!body) return;
    const conversation = await getPrisma().supportConversation.create({ data: {
      userId: req.user.id, subject: body.subject,
      messages: { create: { sender: 'USER', senderId: req.user.id, body: body.message } } },
      include: { messages: true } });
    return res.status(201).json({ conversation });
  }));
  router.post('/support/conversations/:id/messages', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ message: z.string().trim().min(1).max(4000) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const conv = await prisma.supportConversation.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!conv) return res.status(404).json({ error: 'NOT_FOUND' });
    if (conv.status === 'CLOSED') return res.status(422).json({ error: 'CONVERSATION_CLOSED' });
    const message = await prisma.supportMessage.create({ data: { conversationId: conv.id, sender: 'USER', senderId: req.user.id, body: body.message } });
    await prisma.supportConversation.update({ where: { id: conv.id }, data: { status: 'OPEN' } });
    return res.status(201).json({ message });
  }));

  // ---------------- admin ----------------
  // Bootstrap: env ADMIN_EMAIL + ADMIN_PASSWORD_HASH (scrypt, see docs)
  // acts as SUPER_ADMIN until AdminUser rows are created by a super admin.
  router.post('/admin/auth/login', authLimiter, asyncH(async (req, res) => {
    const body = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(200) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    let admin = null;
    const row = await prisma.adminUser.findUnique({ where: { email: body.email.toLowerCase() } });
    if (row && row.isActive && lib.verifySecret(body.password, row.passwordHash)) {
      admin = { id: row.id, email: row.email, role: row.role };
    } else if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD_HASH
      && body.email.toLowerCase() === process.env.ADMIN_EMAIL.toLowerCase()
      && lib.verifySecret(body.password, process.env.ADMIN_PASSWORD_HASH)) {
      admin = { id: 'bootstrap-admin', email: process.env.ADMIN_EMAIL.toLowerCase(), role: 'SUPER_ADMIN' };
    }
    if (!admin) {
      if (!row && !process.env.ADMIN_EMAIL) {
        return res.status(503).json({ error: 'ADMIN_NOT_CONFIGURED',
          message: 'No admin configured. Set ADMIN_EMAIL and ADMIN_PASSWORD_HASH on the server (see backend docs).' });
      }
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' });
    }
    const token = lib.signToken({ sub: admin.id, role: 'admin', email: admin.email, adminRole: admin.role },
      tokenSecret(), { expiresInSeconds: 60 * 60 * 12 });
    await audit(prisma, 'ADMIN', admin.id, 'ADMIN_LOGIN', 'AdminUser', admin.id, { email: admin.email });
    return res.json({ token, admin, mode: 'sandbox' });
  }));

  router.get('/admin/stats', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [users, suspended, pendingApps, approvedApps, rejectedApps, activeLoans, paidLoans,
      transactions, openSupport, walletAgg, loanAgg] = await Promise.all([
      prisma.user.count(), prisma.user.count({ where: { status: 'SUSPENDED' } }),
      prisma.loanApplication.count({ where: { status: 'PENDING_REVIEW' } }),
      prisma.loanApplication.count({ where: { status: 'APPROVED' } }),
      prisma.loanApplication.count({ where: { status: 'REJECTED' } }),
      prisma.loan.count({ where: { status: 'ACTIVE' } }),
      prisma.loan.count({ where: { status: 'PAID' } }),
      prisma.transaction.count(),
      prisma.supportConversation.count({ where: { status: { in: ['OPEN', 'ANSWERED'] } } }),
      prisma.wallet.aggregate({ _sum: { balanceBwp: true } }),
      prisma.loan.aggregate({ where: { status: 'ACTIVE' }, _sum: { outstandingBwp: true } }),
    ]);
    return res.json({ mode: 'sandbox', simulated: true,
      users, suspendedUsers: suspended,
      loanApplications: { pending: pendingApps, approved: approvedApps, rejected: rejectedApps },
      loans: { active: activeLoans, paid: paidLoans, outstandingSimulatedBwp: num(loanAgg._sum.outstandingBwp) ?? 0 },
      transactions, openSupportConversations: openSupport,
      totalSimulatedWalletBalanceBwp: num(walletAgg._sum.balanceBwp) ?? 0,
      loanFeePercent: await getFeePercent(prisma),
      welcomeBonusBwp: await getWelcomeBonus(prisma),
      note: 'All figures are simulated sandbox activity, not real money or real lending.' });
  }));

  router.get('/admin/users', requireAdmin(), asyncH(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const users = await getPrisma().user.findMany({
      where: q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } }] } : {},
      orderBy: { createdAt: 'desc' }, take: 200,
      include: { profile: { select: { verificationStatus: true } }, wallet: { select: { balanceBwp: true } } },
    });
    return res.json({ users: users.map((u) => ({ ...publicUser(u),
      verificationStatus: u.profile?.verificationStatus || 'UNVERIFIED',
      simulatedBalanceBwp: num(u.wallet?.balanceBwp) ?? 0 })) });
  }));

  router.post('/admin/users/:id/suspend', requireAdmin('SUPER_ADMIN', 'MODERATOR'), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } }),
      prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await audit(prisma, 'ADMIN', req.admin.id, 'USER_SUSPENDED', 'User', user.id, {});
    return res.json({ ok: true, user: publicUser({ ...user, status: 'SUSPENDED' }) });
  }));
  router.post('/admin/users/:id/activate', requireAdmin('SUPER_ADMIN', 'MODERATOR'), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
    const updated = await prisma.user.update({ where: { id: user.id }, data: { status: 'ACTIVE' } });
    await audit(prisma, 'ADMIN', req.admin.id, 'USER_ACTIVATED', 'User', user.id, {});
    return res.json({ ok: true, user: publicUser(updated) });
  }));

  router.get('/admin/loan-applications', requireAdmin(), asyncH(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined;
    const applications = await getPrisma().loanApplication.findMany({
      where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200,
      include: { user: { select: { id: true, fullName: true, phone: true, status: true } }, loan: true } });
    return res.json({ applications, simulated: true });
  }));

  router.post('/admin/loan-applications/:id/review', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ decision: z.enum(['APPROVED', 'REJECTED']),
      note: z.string().max(500).optional() }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const app = await prisma.loanApplication.findUnique({ where: { id: req.params.id } });
    if (!app) return res.status(404).json({ error: 'NOT_FOUND' });
    if (app.status !== 'PENDING_REVIEW') return res.status(422).json({ error: 'ALREADY_REVIEWED', status: app.status });
    if (body.decision === 'REJECTED') {
      const updated = await prisma.loanApplication.update({ where: { id: app.id },
        data: { status: 'REJECTED', reviewNote: body.note || null, reviewedByAdminId: req.admin.id, reviewedAt: new Date() } });
      await notify(prisma, app.userId, 'Loan application update (Sandbox)',
        'Your simulated loan application was not approved. No real loan was involved and no fee was charged.');
      await audit(prisma, 'ADMIN', req.admin.id, 'LOAN_APPLICATION_REJECTED', 'LoanApplication', app.id, { note: body.note || null });
      return res.json({ application: updated, simulated: true });
    }
    // Approve: create simulated loan and credit the sandbox wallet.
    // The fee stays inside totalRepayable; nothing is collected upfront.
    const reference = lib.generateReference('SIM-LOAN');
    const result = await prisma.$transaction(async (tx) => {
      const application = await tx.loanApplication.update({ where: { id: app.id },
        data: { status: 'APPROVED', reviewNote: body.note || null, reviewedByAdminId: req.admin.id, reviewedAt: new Date() } });
      const dueAt = new Date(); dueAt.setMonth(dueAt.getMonth() + app.termMonths);
      const loan = await tx.loan.create({ data: { userId: app.userId, applicationId: app.id,
        principalBwp: app.amountBwp, feeBwp: app.feeBwp, totalRepayableBwp: app.totalRepayableBwp,
        outstandingBwp: app.totalRepayableBwp, termMonths: app.termMonths, dueAt } });
      const wallet = await tx.wallet.upsert({ where: { userId: app.userId },
        create: { userId: app.userId, balanceBwp: app.amountBwp },
        update: { balanceBwp: { increment: app.amountBwp } } });
      await tx.transaction.create({ data: { userId: app.userId, type: 'LOAN_DISBURSEMENT_SIMULATED',
        amountBwp: app.amountBwp, balanceAfterBwp: wallet.balanceBwp, reference,
        narration: 'Simulated loan disbursement to sandbox wallet (no real money, no upfront fee)' } });
      await tx.notification.create({ data: { userId: app.userId, title: 'Simulated loan approved',
        body: `BWP ${num(app.amountBwp).toFixed(2)} (simulated) credited to your sandbox wallet. Total repayable BWP ${num(app.totalRepayableBwp).toFixed(2)} including the simulated fee. No real money moved.` } });
      return { application, loan, balanceBwp: num(wallet.balanceBwp) };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'LOAN_APPLICATION_APPROVED_SIMULATED', 'LoanApplication', app.id,
      { amountBwp: num(app.amountBwp), feeBwp: num(app.feeBwp), reference });
    return res.json({ ...result, simulated: true, reference,
      message: 'Simulated loan approved and credited to the sandbox wallet. No real money moved and no upfront fee was collected.' });
  }));

  router.get('/admin/config', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    return res.json({ mode: 'sandbox', loanFeePercent: await getFeePercent(prisma),
      welcomeBonusBwp: await getWelcomeBonus(prisma), minDemoWithdrawalBwp: await getWithdrawalMin(prisma),
      feeCollectedUpfront: false,
      note: 'Simulation fee only. Changing it affects new simulated applications; existing applications keep their snapshot.' });
  }));
  router.put('/admin/config/loan-fee', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ loanFeePercent: z.number().min(0).max(100) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    await prisma.appConfig.upsert({ where: { key: 'loan_fee_percent' },
      create: { key: 'loan_fee_percent', value: String(body.loanFeePercent), updatedBy: req.admin.id },
      update: { value: String(body.loanFeePercent), updatedBy: req.admin.id } });
    await audit(prisma, 'ADMIN', req.admin.id, 'LOAN_FEE_CONFIG_UPDATED', 'AppConfig', 'loan_fee_percent',
      { loanFeePercent: body.loanFeePercent });
    return res.json({ ok: true, loanFeePercent: body.loanFeePercent, simulated: true, feeCollectedUpfront: false });
  }));

  router.put('/admin/config/wallet', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ welcomeBonusBwp: z.number().min(0).max(100000).optional(),
      minDemoWithdrawalBwp: z.number().min(0).max(100000).optional() }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    for (const [key, value] of [['welcome_bonus_bwp', body.welcomeBonusBwp],
      ['min_demo_withdrawal_bwp', body.minDemoWithdrawalBwp]]) {
      if (value === undefined) continue;
      await prisma.appConfig.upsert({ where: { key },
        create: { key, value: String(value), updatedBy: req.admin.id },
        update: { value: String(value), updatedBy: req.admin.id } });
      await audit(prisma, 'ADMIN', req.admin.id, 'WALLET_CONFIG_UPDATED', 'AppConfig', key, { value });
    }
    return res.json({ ok: true, simulated: true, welcomeBonusBwp: await getWelcomeBonus(prisma),
      minDemoWithdrawalBwp: await getWithdrawalMin(prisma),
      note: 'DEMO BWP only. Welcome bonus applies to new registrations.' });
  }));

  router.get('/admin/transactions', requireAdmin(), asyncH(async (req, res) => {
    const type = req.query.type ? String(req.query.type) : undefined;
    const transactions = await getPrisma().transaction.findMany({
      where: type ? { type } : {}, orderBy: { createdAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true } } } });
    return res.json({ transactions: transactions.map((t) => ({ ...t, category: lib.categoryForTxType(t.type) })),
      categories: lib.TRANSACTION_CATEGORIES, simulated: true,
      note: 'All DEMO activity — no real money.' });
  }));

  router.post('/admin/admins', requireAdmin('SUPER_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ email: z.string().email(), fullName: z.string().trim().min(2).max(100),
      password: z.string().min(10).max(200),
      role: z.enum(['SUPER_ADMIN', 'FINANCE_ADMIN', 'MODERATOR', 'SUPPORT_ADMIN']) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    if (await prisma.adminUser.findUnique({ where: { email: body.email.toLowerCase() } })) {
      return res.status(409).json({ error: 'ADMIN_ALREADY_EXISTS' });
    }
    const admin = await prisma.adminUser.create({ data: { email: body.email.toLowerCase(), fullName: body.fullName,
      passwordHash: lib.hashSecret(body.password), role: body.role } });
    await audit(prisma, 'ADMIN', req.admin.id, 'ADMIN_CREATED', 'AdminUser', admin.id, { email: admin.email, role: admin.role });
    return res.status(201).json({ admin: { id: admin.id, email: admin.email, fullName: admin.fullName, role: admin.role } });
  }));

  router.get('/admin/support/conversations', requireAdmin(), asyncH(async (req, res) => {
    const conversations = await getPrisma().supportConversation.findMany({
      orderBy: { updatedAt: 'desc' }, take: 200,
      include: { user: { select: { id: true, fullName: true, phone: true } },
        messages: { orderBy: { createdAt: 'asc' } } } });
    return res.json({ conversations });
  }));
  router.post('/admin/support/conversations/:id/messages', requireAdmin(), asyncH(async (req, res) => {
    const body = parse(z.object({ message: z.string().trim().min(1).max(4000) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const conv = await prisma.supportConversation.findUnique({ where: { id: req.params.id } });
    if (!conv) return res.status(404).json({ error: 'NOT_FOUND' });
    const message = await prisma.supportMessage.create({ data: { conversationId: conv.id, sender: 'ADMIN', senderId: req.admin.id, body: body.message } });
    await prisma.supportConversation.update({ where: { id: conv.id }, data: { status: 'ANSWERED' } });
    await notify(prisma, conv.userId, 'Support reply', 'Pula Finance support replied to your conversation.');
    await audit(prisma, 'ADMIN', req.admin.id, 'SUPPORT_REPLY', 'SupportConversation', conv.id, {});
    return res.status(201).json({ message });
  }));
  router.post('/admin/support/conversations/:id/close', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const conv = await prisma.supportConversation.findUnique({ where: { id: req.params.id } });
    if (!conv) return res.status(404).json({ error: 'NOT_FOUND' });
    await prisma.supportConversation.update({ where: { id: conv.id }, data: { status: 'CLOSED' } });
    await audit(prisma, 'ADMIN', req.admin.id, 'SUPPORT_CLOSED', 'SupportConversation', conv.id, {});
    return res.json({ ok: true });
  }));

  router.get('/admin/audit-logs', requireAdmin('SUPER_ADMIN'), asyncH(async (req, res) => {
    const logs = await getPrisma().auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    return res.json({ logs });
  }));

  return router;
}

module.exports = { createRouter };
