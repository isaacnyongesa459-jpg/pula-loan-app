'use strict';
/**
 * All API routes for Zaka — "Your Money. Your Opportunities."
 *
 * Honest-money architecture:
 *  - Deposits create PENDING_VERIFICATION payment requests and credit
 *    nothing. An admin verifying receipt of real funds credits the
 *    wallet atomically and idempotently; rejection credits nothing.
 *  - Withdrawals create PENDING requests (minimum P200, admin-configurable
 *    maximum) and deduct nothing. Admin processing deducts atomically
 *    with a conditional debit (never a negative balance).
 *  - The 20% loan fee is calculated and displayed only. Collection is
 *    disabled: pay-fee returns 403 FEE_COLLECTION_NOT_AUTHORISED and
 *    deducts nothing.
 *  - The P100 joining reward is credited only when the admin promo
 *    config is both enabled and flagged funded (default: off).
 *  - External Orange Money sending is not configured and never reports
 *    success. Internal Zaka-to-Zaka transfers move ledger balances
 *    atomically and report success only after the transaction commits.
 *  - Loan workflow PENDING_APPROVAL -> APPROVED_NOT_DISBURSED (approval
 *    reserves company capital, credits NO wallet) -> DISBURSED (admin
 *    confirmation, unique disbursement reference, single atomic credit);
 *    REJECTED / ON_HOLD require a reason. Only SUPER_ADMIN /
 *    FINANCE_ADMIN may change a loan status.
 *  - Withdrawals PENDING -> PROCESSING (deducted atomically on admin
 *    processing) -> COMPLETED (provider/admin confirmation reference
 *    required) or FAILED (reason required, deducted amount refunded).
 *  - Company funding is admin-entered (initial capital defaults to P0,
 *    an unverified placeholder); approval reserves capital and
 *    disbursement reduces available capital.
 *  - Transaction references against the simulated demo destination
 *    0000000000 are recorded as SIMULATED: never verified as real
 *    payments, no fee collected, no loan approved or disbursed.
 *  - Identity/account verificationStatus defaults to UNVERIFIED and is
 *    never upgraded by these routes.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const lib = require('./lib');
const { getPrisma, databaseStatus } = require('./db');
const { requireAuth, requireAdmin, tokenSecret } = require('./middleware/auth');
const { PaymentService } = require('./services/paymentService');

const payments = new PaymentService(); // manual verification; refuses real provider without merchant credentials
const num = (d) => (d === null || d === undefined ? null : Number(d));
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const httpError = (status, error, extra = {}) => Object.assign(new Error(error), { status, error, ...extra });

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
  catch { /* audit must never break the request */ }
}
async function notify(prisma, userId, title, body) {
  try { await prisma.notification.create({ data: { userId, title, body } }); } catch { /* non-fatal */ }
}
async function getConfigValue(prisma, key) {
  const row = await prisma.appConfig.findUnique({ where: { key } });
  return row ? row.value : null;
}
async function getConfigNumber(prisma, key, fallback) {
  const v = Number(await getConfigValue(prisma, key));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}
async function getFeePercent(prisma) {
  const v = await getConfigNumber(prisma, 'loan_fee_percent', lib.ZAKA.defaultLoanFeePercent);
  return v <= 100 ? v : lib.ZAKA.defaultLoanFeePercent;
}
async function getWithdrawalMin(prisma) {
  // P200 is a hard floor; an admin may raise it, never lower it.
  const v = await getConfigNumber(prisma, 'min_withdrawal_bwp', lib.ZAKA.minWithdrawalBwp);
  return Math.max(lib.ZAKA.minWithdrawalBwp, v);
}
async function getWithdrawalMax(prisma) {
  // Admin-configurable maximum; unset / 0 means no maximum.
  const v = await getConfigNumber(prisma, 'max_withdrawal_bwp', 0);
  return v > 0 ? v : null;
}
async function getReceivingNumber(prisma) {
  return (await getConfigValue(prisma, 'orange_money_receiving_number'))
    || lib.ZAKA.defaultOrangeMoneyReceivingNumber;
}
async function getPromo(prisma) {
  const row = await prisma.promoConfig.findUnique({ where: { id: 'joining-reward' } });
  if (!row) return { enabled: false, funded: false, amountBwp: lib.ZAKA.joiningRewardBwp };
  return { enabled: row.enabled, funded: row.funded, amountBwp: num(row.amountBwp) };
}
async function publicConfig(prisma) {
  const [feePercent, minWithdrawalBwp, maxWithdrawalBwp, receivingNumber, promo] = await Promise.all([
    getFeePercent(prisma), getWithdrawalMin(prisma), getWithdrawalMax(prisma), getReceivingNumber(prisma), getPromo(prisma),
  ]);
  return {
    brand: lib.ZAKA.brand, operator: lib.ZAKA.operator,
    jurisdiction: lib.ZAKA.jurisdiction, contactEmail: lib.ZAKA.contactEmail,
    tagline: lib.ZAKA.tagline,
    currency: lib.ZAKA.currency,
    loanFeePercent: feePercent,
    feeCollectionEnabled: false,
    feeCollectionStatus: lib.PAYMENT_STATUS.NOT_COLLECTED,
    minWithdrawalBwp,
    maxWithdrawalBwp, // null = no admin-configured maximum
    demoTransactionDestination: { number: lib.ZAKA.demoTransactionDestination, simulated: true,
      warning: 'Simulated demo destination — do not send real money to 0000000000. References submitted against it are recorded as SIMULATED and never verified as real payments.' },
    joiningReward: {
      amountBwp: promo.amountBwp,
      enabled: promo.enabled,
      funded: promo.funded,
      available: lib.joiningRewardEligible(promo),
    },
    orangeMoneyReceiving: lib.receivingDestination(receivingNumber),
    payments: payments.describe(),
    licensingStatus: lib.ZAKA.licensingStatus,
    licensingNote: 'Zaka (operated by Zaka Company Limited), Republic of Botswana. Licensing status has not been independently verified and no licence details are stated. '
      + 'Zaka does not claim to be licensed, insured, or affiliated or in partnership with Orange Money. Contact: zakapulacompany2345@go.ke.',
  };
}

/** Atomic conditional debit: succeeds only if the balance covers the
 *  amount, so a wallet can never go negative. Throws 422 otherwise. */
async function debitWallet(tx, userId, amount) {
  const r = await tx.wallet.updateMany({
    where: { userId, balanceBwp: { gte: amount } },
    data: { balanceBwp: { decrement: amount } },
  });
  if (!r.count) throw httpError(422, 'INSUFFICIENT_BALANCE');
  return tx.wallet.findUnique({ where: { userId } });
}
async function creditWallet(tx, userId, amount) {
  return tx.wallet.upsert({
    where: { userId },
    create: { userId, balanceBwp: amount },
    update: { balanceBwp: { increment: amount } },
  });
}
const scopedKey = (userId, key) => (key ? `${userId}:${key}` : null);
async function findIdempotentRequest(prisma, userId, key) {
  if (!key) return null;
  return prisma.paymentRequest.findFirst({ where: { userId, idempotencyKey: scopedKey(userId, key) } });
}
async function findIdempotentTx(prisma, userId, key) {
  if (!key) return null;
  return prisma.transaction.findFirst({ where: { userId, idempotencyKey: scopedKey(userId, key) } });
}
function publicUser(u) {
  return {
    id: u.id, phone: u.phone, email: u.email, fullName: u.fullName, status: u.status,
    verificationStatus: u.verificationStatus || 'UNVERIFIED',
    referralCode: u.referralCode, createdAt: u.createdAt,
  };
}
function publicPaymentRequest(r) {
  const withdrawalStatus = r.kind === 'WITHDRAWAL' ? lib.normalizeWithdrawalStatus(r.status) : null;
  return {
    id: r.id, kind: r.kind,
    status: withdrawalStatus || r.status, // canonical PENDING/PROCESSING/COMPLETED/FAILED for withdrawals
    statusAlias: withdrawalStatus === 'PENDING' ? 'PENDING_PROCESSING' : null,
    amountBwp: num(r.amountBwp),
    reference: r.reference, destinationNumber: r.destinationNumber,
    destinationIsTest: r.destinationIsTest, externalReference: r.externalReference,
    payoutNumberMasked: r.payoutNumber ? lib.maskPhone(r.payoutNumber) : null,
    payoutHolder: r.payoutHolder, rejectionReason: r.rejectionReason,
    processedByAdminId: r.processedByAdminId || null, deductedAt: r.deductedAt || null,
    confirmationReference: r.confirmationReference || null, completedAt: r.completedAt || null,
    failedAt: r.failedAt || null, failureReason: r.failureReason || null,
    refundedAt: r.refundedAt || null, refundAmountBwp: num(r.refundAmountBwp),
    reviewedAt: r.reviewedAt, createdAt: r.createdAt,
  };
}
function publicLoanApplication(a) {
  if (!a) return a;
  const { loan, user, transactionReferences, ...rest } = a;
  return {
    ...rest,
    amountBwp: num(a.amountBwp), feePercent: num(a.feePercent), feeBwp: num(a.feeBwp),
    totalRepayableBwp: num(a.totalRepayableBwp), monthlyRepaymentBwp: num(a.monthlyRepaymentBwp),
    reservedBwp: num(a.reservedBwp), disbursedAmountBwp: num(a.disbursedAmountBwp),
    status: lib.normalizeLoanStatus(a.status, a.disbursementStatus) || a.status,
    ...(user ? { user } : {}),
    ...(loan ? { loan: { ...loan, principalBwp: num(loan.principalBwp), feeBwp: num(loan.feeBwp),
      totalRepayableBwp: num(loan.totalRepayableBwp), outstandingBwp: num(loan.outstandingBwp) } } : {}),
    ...(transactionReferences ? { transactionReferences: transactionReferences.map(publicTxReference) } : {}),
  };
}
function publicTxReference(r) {
  return {
    id: r.id, userId: r.userId, loanApplicationId: r.loanApplicationId,
    transactionId: r.transactionId, amountBwp: num(r.amountBwp),
    destinationNumber: r.destinationNumber, isDemoDestination: r.isDemoDestination,
    simulated: r.simulated, purpose: r.purpose, status: r.status,
    transactionDate: r.transactionDate, submittedAt: r.submittedAt || r.createdAt,
    reviewedByAdminId: r.reviewedByAdminId, reviewedAt: r.reviewedAt, reviewNote: r.reviewNote,
    feeCollected: false, credited: false,
    ...(r.user ? { user: r.user } : {}),
  };
}
/** Computed company funding position from real database records. */
async function fundingPosition(client) {
  const [funding, entries, apps, loanAgg, repaymentAgg, pendingWd] = await Promise.all([
    client.companyFunding.findUnique({ where: { id: 'company' } }),
    client.fundingEntry.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
    client.loanApplication.findMany({ select: { status: true, disbursementStatus: true, amountBwp: true } }),
    client.loan.aggregate({ where: { status: 'ACTIVE' }, _sum: { outstandingBwp: true } }),
    client.repayment.aggregate({ _sum: { amountBwp: true } }),
    client.paymentRequest.aggregate({
      where: { kind: 'WITHDRAWAL', status: { in: ['PENDING', 'PENDING_PROCESSING', 'PROCESSING'] } },
      _sum: { amountBwp: true }, _count: true }),
  ]);
  const position = lib.computeFunding({
    initialCapitalBwp: num(funding?.initialCapitalBwp) ?? 0,
    initialCapitalVerified: funding?.initialCapitalVerified === true,
    reservesBwp: num(funding?.reserveBwp) ?? 0,
    fundingEntries: entries.map((e) => ({ kind: e.kind, amountBwp: num(e.amountBwp) })),
    applications: apps.map((a) => ({ status: a.status, disbursementStatus: a.disbursementStatus, amountBwp: num(a.amountBwp) })),
    outstandingBwp: num(loanAgg._sum.outstandingBwp) ?? 0,
    repaymentsBwp: num(repaymentAgg._sum.amountBwp) ?? 0,
    pendingWithdrawalsBwp: num(pendingWd._sum.amountBwp) ?? 0,
  });
  return { ...position, pendingWithdrawalsCount: pendingWd._count,
    initialCapitalSetBy: funding?.initialCapitalSetBy || null,
    initialCapitalSetAt: funding?.initialCapitalSetAt || null,
    entries: entries.map((e) => ({ ...e, amountBwp: num(e.amountBwp) })) };
}
function sendCsv(res, filename, rows, columns) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(lib.toCsv(rows, columns));
}
const dateRange = (query) => {
  const where = {};
  if (query.from && !Number.isNaN(Date.parse(query.from))) where.gte = new Date(query.from);
  if (query.to && !Number.isNaN(Date.parse(query.to))) where.lte = new Date(query.to);
  return Object.keys(where).length ? where : undefined;
};
const recoveryDeliveryConfigured = () => false; // no email/SMS provider is implemented

function createRouter() {
  const router = express.Router();

  router.get('/health', (req, res) => {
    res.json({
      status: 'ok', service: 'zaka-backend', brand: lib.ZAKA.brand, operator: lib.ZAKA.operator, jurisdiction: lib.ZAKA.jurisdiction, contactEmail: lib.ZAKA.contactEmail, tagline: lib.ZAKA.tagline,
      currency: lib.ZAKA.currency, database: databaseStatus(), payments: payments.describe(),
      feeCollectionEnabled: false, licensingStatus: lib.ZAKA.licensingStatus,
      message: 'Deposits credit only after admin verification; withdrawals deduct only when an admin processes them.',
    });
  });

  // Public, non-sensitive configuration (receiving number is shown to
  // depositors; the default is flagged as a test destination).
  router.get('/config', asyncH(async (req, res) => {
    const prisma = getPrisma();
    if (!prisma) {
      return res.json({
        brand: lib.ZAKA.brand, operator: lib.ZAKA.operator, jurisdiction: lib.ZAKA.jurisdiction, contactEmail: lib.ZAKA.contactEmail, tagline: lib.ZAKA.tagline, currency: lib.ZAKA.currency,
        loanFeePercent: lib.ZAKA.defaultLoanFeePercent, feeCollectionEnabled: false,
        minWithdrawalBwp: lib.ZAKA.minWithdrawalBwp, maxWithdrawalBwp: null,
        demoTransactionDestination: { number: lib.ZAKA.demoTransactionDestination, simulated: true,
          warning: 'Simulated demo destination — do not send real money to 0000000000.' },
        joiningReward: { amountBwp: lib.ZAKA.joiningRewardBwp, enabled: false, funded: false, available: false },
        orangeMoneyReceiving: lib.receivingDestination(null),
        payments: payments.describe(), licensingStatus: lib.ZAKA.licensingStatus,
        database: databaseStatus(),
      });
    }
    return res.json(await publicConfig(prisma));
  }));

  // Everything below needs a database; be honest when it is not configured.
  router.use((req, res, next) => {
    if (!getPrisma()) {
      return res.status(503).json({
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'DATABASE_URL is not configured (or Prisma client not generated). API unavailable; /health still responds.',
      });
    }
    if (!tokenSecret()) {
      return res.status(503).json({ error: 'AUTH_NOT_CONFIGURED', message: 'JWT_SECRET is not set on the server.' });
    }
    return next();
  });

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

  // ---------------- auth: name + phone + email + password + PIN ----------------
  const registerSchema = z.object({
    fullName: z.string().trim().min(2).max(100),
    phone: z.string().min(8).max(20),
    email: z.string().email(),
    password: z.string().min(8).max(200),
    pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits'),
    referralCode: z.string().max(40).optional(),
    orangeMoneyNumber: z.string().min(8).max(20).optional(),
    orangeMoneyHolder: z.string().trim().min(2).max(100).optional(),
  });
  router.post('/auth/register', authLimiter, asyncH(async (req, res) => {
    const body = parse(registerSchema, req.body, res); if (!body) return;
    const phone = lib.normalizeBotswanaPhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter the 8 digits after +267 for your phone number.' });
    const email = body.email.toLowerCase();
    const prisma = getPrisma();
    if (await prisma.user.findUnique({ where: { phone } })) {
      return res.status(409).json({ error: 'PHONE_ALREADY_REGISTERED', message: 'This phone number already has a Zaka account. Sign in instead.' });
    }
    if (await prisma.user.findUnique({ where: { email } })) {
      return res.status(409).json({ error: 'EMAIL_ALREADY_REGISTERED', message: 'This email already has a Zaka account. Sign in instead.' });
    }
    let referrer = null;
    if (body.referralCode) referrer = await prisma.user.findUnique({ where: { referralCode: body.referralCode.trim().toUpperCase() } });
    const orangeNumber = body.orangeMoneyNumber ? lib.normalizeBotswanaPhone(body.orangeMoneyNumber) : phone;
    if (!orangeNumber) return res.status(400).json({ error: 'INVALID_ORANGE_MONEY_NUMBER', message: 'Enter the 8 digits after +267 for your Orange Money number.' });
    const orangeHolder = body.orangeMoneyHolder || body.fullName;
    // P100 joining reward: credited ONLY if the admin promo config is
    // enabled AND flagged funded. Default is off, so balance starts at 0.
    const promo = await getPromo(prisma);
    const reward = lib.joiningRewardAmount(promo);
    const user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          fullName: body.fullName, phone, email,
          passwordHash: lib.hashPassword(body.password),
          pinHash: lib.hashPin(body.pin),
          verificationStatus: 'UNVERIFIED',
          referralCode: lib.generateReferralCode(body.fullName),
          referredById: referrer ? referrer.id : null,
          orangeMoneyNumber: orangeNumber, orangeMoneyHolder: orangeHolder,
          profile: { create: {} }, // verificationStatus stays UNVERIFIED
          wallet: { create: { balanceBwp: reward, joiningRewardGrantedAt: reward > 0 ? new Date() : null } },
          financialAccounts: { create: { kind: 'ORANGE_MONEY', label: 'Orange Money',
            accountReference: orangeNumber, holderName: orangeHolder, isPrimary: true } },
          savingsAccounts: { create: { label: 'Savings' } },
        },
      });
      if (reward > 0) {
        await tx.transaction.create({ data: {
          userId: u.id, type: 'JOINING_REWARD', status: 'COMPLETED', amountBwp: reward,
          balanceAfterBwp: reward, reference: lib.generateReference('ZAKA-JOIN'),
          idempotencyKey: `joining-reward:${u.id}`,
          narration: 'Joining reward — funded promotion credited on registration',
        } });
        await tx.notification.create({ data: { userId: u.id, title: 'Joining reward credited',
          body: `BWP ${reward.toFixed(2)} joining reward credited to your Zaka wallet.` } });
      }
      if (referrer) {
        await tx.referral.create({ data: { referrerId: referrer.id, referredUserId: u.id, status: 'REWARDED' } });
        await tx.reward.create({ data: { userId: referrer.id, kind: 'REFERRAL_POINTS', points: 50, note: 'Referral points (not cash, not convertible to money)' } });
        await tx.reward.create({ data: { userId: u.id, kind: 'WELCOME_POINTS', points: 20, note: 'Welcome points (not cash, not convertible to money)' } });
      }
      await tx.notification.create({ data: { userId: u.id, title: 'Welcome to Zaka',
        body: 'Your Money. Your Opportunities. Deposits are credited only after an admin verifies receipt of funds. '
          + 'Your identity verification status is UNVERIFIED.' } });
      return u;
    });
    return res.status(201).json({
      user: publicUser(user), balanceBwp: reward,
      joiningReward: { amountBwp: promo.amountBwp, creditedBwp: reward, available: reward > 0 },
      message: reward > 0
        ? 'Zaka account created and the funded joining reward was credited. Sign in with your phone/email and password, or phone and PIN.'
        : 'Zaka account created with a zero balance. No joining reward is currently funded. Sign in with your phone/email and password, or phone and PIN.',
    });
  }));

  const loginSchema = z.object({
    phone: z.string().min(8).max(20).optional(),
    email: z.string().email().optional(),
    identifier: z.string().min(3).max(120).optional(), // phone or email
    password: z.string().min(1).max(200).optional(),
    pin: z.string().regex(/^\d{4,6}$/).optional(),
  }).refine((b) => (b.phone || b.email || b.identifier) && (b.password || b.pin),
    { message: 'Provide phone or email, plus your password or PIN.' });
  router.post('/auth/login', authLimiter, asyncH(async (req, res) => {
    const body = parse(loginSchema, req.body, res); if (!body) return;
    const prisma = getPrisma();
    let user = null;
    const identifier = body.identifier || body.email || body.phone;
    if (identifier && identifier.includes('@')) {
      user = await prisma.user.findUnique({ where: { email: identifier.toLowerCase() } });
    } else {
      const phone = lib.normalizeBotswanaPhone(identifier || '');
      user = phone ? await prisma.user.findUnique({ where: { phone } }) : null;
    }
    const credentialOk = Boolean(user) && (body.password
      ? Boolean(user.passwordHash) && lib.verifyPassword(body.password, user.passwordHash)
      : lib.verifyPin(body.pin, user.pinHash));
    if (!credentialOk) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Phone/email or password/PIN is incorrect.' });
    }
    if (user.status === 'SUSPENDED') return res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'This Zaka account is suspended. Contact support.' });
    const ttl = 60 * 60 * 24 * 7;
    const token = lib.signToken({ sub: user.id, role: 'user' }, tokenSecret(), { expiresInSeconds: ttl });
    await prisma.session.create({ data: { userId: user.id, tokenHash: lib.hashToken(token), expiresAt: new Date(Date.now() + ttl * 1000) } });
    return res.json({ token, user: publicUser(user) });
  }));

  router.post('/auth/logout', requireAuth, asyncH(async (req, res) => {
    await getPrisma().session.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
    return res.status(204).end();
  }));

  // Account recovery. A hashed, expiring token is created, but with no
  // email/SMS provider configured nothing is delivered and the response
  // says so. It never claims an email or SMS was sent.
  router.post('/auth/recovery/request', authLimiter, asyncH(async (req, res) => {
    const body = parse(z.object({
      email: z.string().email().optional(), phone: z.string().min(8).max(20).optional(),
      identifier: z.string().min(3).max(120).optional(),
    }).refine((b) => b.email || b.phone || b.identifier, { message: 'Provide your email or phone.' }), req.body, res);
    if (!body) return;
    const prisma = getPrisma();
    const identifier = body.identifier || body.email || body.phone;
    let user = null;
    if (identifier.includes('@')) user = await prisma.user.findUnique({ where: { email: identifier.toLowerCase() } });
    else {
      const phone = lib.normalizeBotswanaPhone(identifier);
      user = phone ? await prisma.user.findUnique({ where: { phone } }) : null;
    }
    if (user) {
      const raw = lib.generateRecoveryToken();
      await prisma.$transaction([
        prisma.recoveryToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
        prisma.recoveryToken.create({ data: {
          userId: user.id, tokenHash: lib.hashToken(raw),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        } }),
      ]);
      // Delivery would happen here via a configured provider. None is
      // implemented, so the raw token is deliberately not returned,
      // logged, or claimed as sent.
      await audit(prisma, 'USER', user.id, 'RECOVERY_TOKEN_CREATED_NOT_DELIVERED', 'User', user.id,
        { deliveryConfigured: recoveryDeliveryConfigured() });
    }
    return res.status(202).json({
      status: 'RECOVERY_DELIVERY_NOT_CONFIGURED',
      delivered: false,
      deliveryConfigured: recoveryDeliveryConfigured(),
      message: 'No email or SMS was sent: account-recovery delivery is not configured on this server. '
        + 'Contact Zaka support to recover your account. If a delivery channel is configured later, '
        + 'a single-use recovery link valid for one hour will be sent through it.',
    });
  }));

  router.post('/auth/recovery/reset', authLimiter, asyncH(async (req, res) => {
    const body = parse(z.object({
      token: z.string().min(10).max(200),
      newPassword: z.string().min(8).max(200),
      newPin: z.string().regex(/^\d{4,6}$/).optional(),
    }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const row = await prisma.recoveryToken.findUnique({ where: { tokenHash: lib.hashToken(body.token) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) {
      return res.status(400).json({ error: 'INVALID_OR_EXPIRED_TOKEN', message: 'This recovery token is invalid or has expired.' });
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.recoveryToken.updateMany({
        where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (!claimed.count) throw httpError(400, 'INVALID_OR_EXPIRED_TOKEN');
      await tx.user.update({ where: { id: row.userId }, data: {
        passwordHash: lib.hashPassword(body.newPassword),
        ...(body.newPin ? { pinHash: lib.hashPin(body.newPin) } : {}),
      } });
      await tx.session.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    await audit(prisma, 'USER', row.userId, 'PASSWORD_RESET_VIA_RECOVERY_TOKEN', 'User', row.userId, {});
    return res.json({ ok: true, message: 'Password updated. All previous sessions were signed out. Sign in with your new password.' });
  }));

  router.post('/auth/change-password', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({
      currentPassword: z.string().min(1).max(200), newPassword: z.string().min(8).max(200),
    }), req.body, res); if (!body) return;
    if (!req.user.passwordHash || !lib.verifyPassword(body.currentPassword, req.user.passwordHash)) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Current password is incorrect.' });
    }
    await getPrisma().user.update({ where: { id: req.user.id }, data: { passwordHash: lib.hashPassword(body.newPassword) } });
    return res.json({ ok: true, message: 'Password updated.' });
  }));

  router.get('/me', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [profile, wallet] = await Promise.all([
      prisma.profile.findUnique({ where: { userId: req.user.id } }),
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
    ]);
    return res.json({
      user: publicUser(req.user), profile,
      wallet: wallet && { ...wallet, balanceBwp: num(wallet.balanceBwp), currency: 'BWP' },
    });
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
    if (fullName || email) {
      await prisma.user.update({ where: { id: req.user.id },
        data: { ...(fullName ? { fullName } : {}), ...(email ? { email: email.toLowerCase() } : {}) } });
    }
    const profile = await prisma.profile.upsert({
      where: { userId: req.user.id },
      create: { userId: req.user.id, ...rest, dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null },
      update: { ...rest, ...(dateOfBirth ? { dateOfBirth: new Date(dateOfBirth) } : {}) },
    });
    return res.json({ profile, verificationStatus: profile.verificationStatus,
      note: 'Profile saved. Identity remains UNVERIFIED until a real verification process is completed.' });
  }));

  // ---------------- wallet: deposits pending verification ----------------
  router.get('/wallet', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [wallet, grouped, pendingDeposits, pendingWithdrawals, config,
      totalReceived, pendingDisbursements, withdrawalHistory] = await Promise.all([
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
      prisma.transaction.groupBy({ by: ['type'],
        where: { userId: req.user.id, status: { in: ['COMPLETED', 'VERIFIED'] } },
        _sum: { amountBwp: true } }),
      prisma.paymentRequest.aggregate({ where: { userId: req.user.id, kind: 'DEPOSIT', status: 'PENDING_VERIFICATION' }, _sum: { amountBwp: true }, _count: true }),
      prisma.paymentRequest.aggregate({ where: { userId: req.user.id, kind: 'WITHDRAWAL',
        status: { in: ['PENDING', 'PENDING_PROCESSING', 'PROCESSING'] } }, _sum: { amountBwp: true }, _count: true }),
      publicConfig(prisma),
      prisma.transaction.aggregate({ where: { userId: req.user.id,
        status: { in: ['COMPLETED', 'VERIFIED'] }, amountBwp: { gt: 0 } }, _sum: { amountBwp: true } }),
      prisma.loanApplication.aggregate({ where: { userId: req.user.id,
        status: { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] }, disbursementStatus: { not: 'DISBURSED' } },
        _sum: { amountBwp: true }, _count: true }),
      prisma.paymentRequest.findMany({ where: { userId: req.user.id, kind: 'WITHDRAWAL' },
        orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    const byType = Object.fromEntries(grouped.map((g) => [g.type, Math.abs(num(g._sum.amountBwp) ?? 0)]));
    return res.json({
      balanceBwp: num(wallet?.balanceBwp) ?? 0, currency: 'BWP',
      joiningRewardGranted: Boolean(wallet?.joiningRewardGrantedAt),
      pendingDeposits: { count: pendingDeposits._count, amountBwp: num(pendingDeposits._sum.amountBwp) ?? 0,
        note: 'Pending verification — not part of your balance until an admin verifies receipt.' },
      totalReceivedBwp: num(totalReceived._sum.amountBwp) ?? 0,
      pendingDisbursements: { count: pendingDisbursements._count,
        amountBwp: num(pendingDisbursements._sum.amountBwp) ?? 0,
        note: 'Approved but not disbursed (APPROVED_NOT_DISBURSED) — not part of your balance until an admin confirms disbursement.' },
      withdrawalHistory: withdrawalHistory.map(publicPaymentRequest),
      pendingWithdrawals: { count: pendingWithdrawals._count, amountBwp: num(pendingWithdrawals._sum.amountBwp) ?? 0,
        note: 'PENDING withdrawals are not deducted; deduction happens when an admin starts processing (PROCESSING).' },
      breakdown: {
        joiningRewardBwp: byType.JOINING_REWARD ?? 0,
        depositsBwp: byType.DEPOSIT ?? 0,
        withdrawalsBwp: byType.WITHDRAWAL ?? 0,
        loanDisbursementsBwp: byType.LOAN_DISBURSEMENT ?? 0,
      },
      registeredOrangeMoney: req.user.orangeMoneyNumber
        ? { numberMasked: lib.maskPhone(req.user.orangeMoneyNumber), holder: req.user.orangeMoneyHolder }
        : null,
      depositInstructions: payments.depositInstructions(config.orangeMoneyReceiving.number),
      minWithdrawalBwp: config.minWithdrawalBwp, maxWithdrawalBwp: config.maxWithdrawalBwp,
    });
  }));

  const depositSchema = z.object({
    amount: z.number().positive().max(1000000),
    senderPhone: z.string().min(8).max(20).optional(),
    externalReference: z.string().trim().min(3).max(80).optional(), // Orange Money transaction ID claimed by user
    note: z.string().max(300).optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  });
  async function createDepositRequest(req, res) {
    const body = parse(depositSchema, req.body, res); if (!body) return undefined;
    const check = lib.validateDepositRequest({ amount: body.amount });
    if (!check.ok) return res.status(422).json({ error: check.error });
    const prisma = getPrisma();
    const existing = await findIdempotentRequest(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ duplicate: true, request: publicPaymentRequest(existing),
        status: existing.status, credited: existing.status === 'VERIFIED',
        balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'This deposit request was already recorded. No additional credit was made.' });
    }
    const receiving = lib.receivingDestination(await getReceivingNumber(prisma));
    const senderPhone = body.senderPhone ? lib.normalizeBotswanaPhone(body.senderPhone) : req.user.phone;
    if (!senderPhone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter the 8 digits after +267 for your Orange Money number.' });
    const request = await prisma.paymentRequest.create({ data: {
      userId: req.user.id, kind: 'DEPOSIT', status: 'PENDING_VERIFICATION',
      amountBwp: check.amount, reference: lib.generateReference('ZAKA-DEP'),
      idempotencyKey: scopedKey(req.user.id, body.idempotencyKey),
      destinationNumber: receiving.number, destinationIsTest: receiving.isTestDestination,
      senderPhone, externalReference: body.externalReference || null, note: body.note || null,
    } });
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    await notify(prisma, req.user.id, 'Deposit pending verification',
      `BWP ${check.amount.toFixed(2)} deposit request ${request.reference} is PENDING_VERIFICATION. `
      + 'Your balance has not changed; credit happens only after an admin verifies receipt.');
    return res.status(201).json({
      request: publicPaymentRequest(request), status: 'PENDING_VERIFICATION', credited: false,
      balanceBwp: num(wallet?.balanceBwp) ?? 0,
      orangeMoneyReceiving: receiving,
      message: receiving.isTestDestination
        ? 'Deposit request recorded as PENDING_VERIFICATION. The configured receiving number is a test destination — do not send real money to it. Nothing has been credited.'
        : 'Deposit request recorded as PENDING_VERIFICATION. Nothing has been credited yet; an admin must verify receipt of your Orange Money payment first.',
    });
  }
  router.post('/wallet/deposit', requireAuth, asyncH(createDepositRequest));
  // Top-up is the same honest flow: a pending-verification deposit request.
  router.post('/wallet/topup', requireAuth, asyncH(createDepositRequest));

  router.get('/wallet/deposits', requireAuth, asyncH(async (req, res) => {
    const requests = await getPrisma().paymentRequest.findMany({
      where: { userId: req.user.id, kind: 'DEPOSIT' }, orderBy: { createdAt: 'desc' }, take: 100 });
    return res.json({ deposits: requests.map(publicPaymentRequest) });
  }));

  // ---------------- withdrawals: pending processing, min P200 ----------------
  const withdrawSchema = z.object({
    amount: z.number().positive().max(1000000),
    pin: z.string().regex(/^\d{4,6}$/).optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  });
  router.post('/wallet/withdraw', requireAuth, asyncH(async (req, res) => {
    const body = parse(withdrawSchema, req.body, res); if (!body) return;
    if (body.pin !== undefined && !lib.verifyPin(body.pin, req.user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_PIN', message: 'PIN incorrect — withdrawal not requested.' });
    }
    const prisma = getPrisma();
    if (!req.user.orangeMoneyNumber) {
      return res.status(422).json({ error: 'NO_REGISTERED_ORANGE_MONEY',
        message: 'Register an Orange Money payout number first.' });
    }
    const existing = await findIdempotentRequest(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ duplicate: true, request: publicPaymentRequest(existing),
        status: existing.status, deducted: existing.status === 'COMPLETED',
        balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'This withdrawal request was already recorded. No additional deduction was made.' });
    }
    const [min, max] = await Promise.all([getWithdrawalMin(prisma), getWithdrawalMax(prisma)]);
    const wallet0 = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const check = lib.validateWithdrawalRequest({
      amount: body.amount, balance: num(wallet0?.balanceBwp) ?? 0, min, max });
    if (!check.ok) {
      return res.status(422).json({ error: check.error, minBwp: min, maxBwp: max,
        message: check.error === 'BELOW_MINIMUM_WITHDRAWAL'
          ? `Minimum withdrawal is BWP ${min.toFixed(2)}.`
          : check.error === 'ABOVE_MAXIMUM_WITHDRAWAL'
            ? `Maximum withdrawal is BWP ${max.toFixed(2)}.`
            : check.error === 'INSUFFICIENT_BALANCE'
              ? 'Insufficient wallet balance for this withdrawal.'
              : 'Invalid withdrawal amount.' });
    }
    const request = await prisma.paymentRequest.create({ data: {
      userId: req.user.id, kind: 'WITHDRAWAL', status: 'PENDING',
      amountBwp: check.amount, reference: lib.generateReference('ZAKA-WD'),
      idempotencyKey: scopedKey(req.user.id, body.idempotencyKey),
      payoutNumber: req.user.orangeMoneyNumber, payoutHolder: req.user.orangeMoneyHolder,
    } });
    await notify(prisma, req.user.id, 'Withdrawal pending',
      `BWP ${check.amount.toFixed(2)} withdrawal request ${request.reference} is PENDING. `
      + 'Nothing has been deducted yet; deduction happens only when an admin starts processing it.');
    await audit(prisma, 'USER', req.user.id, 'WITHDRAWAL_REQUESTED', 'PaymentRequest', request.id,
      { amountBwp: check.amount, reference: request.reference });
    return res.status(201).json({
      request: publicPaymentRequest(request), status: 'PENDING', statusAlias: 'PENDING_PROCESSING',
      deducted: false,
      amountBwp: check.amount, balanceBwp: num(wallet0?.balanceBwp) ?? 0,
      minWithdrawalBwp: min, maxWithdrawalBwp: max,
      destinationMasked: lib.maskPhone(req.user.orangeMoneyNumber),
      message: 'Withdrawal request recorded as PENDING. Nothing has been deducted and no money has been sent yet.',
    });
  }));

  router.get('/wallet/withdrawals', requireAuth, asyncH(async (req, res) => {
    const requests = await getPrisma().paymentRequest.findMany({
      where: { userId: req.user.id, kind: 'WITHDRAWAL' }, orderBy: { createdAt: 'desc' }, take: 100 });
    return res.json({ withdrawals: requests.map(publicPaymentRequest) });
  }));

  // Update registered Orange Money payout number (PIN check required).
  router.put('/me/orange-money', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ number: z.string().min(8).max(20),
      holder: z.string().trim().min(2).max(100), pin: z.string().regex(/^\d{4,6}$/) }), req.body, res); if (!body) return;
    if (!lib.verifyPin(body.pin, req.user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_PIN', message: 'PIN incorrect — number not updated.' });
    }
    const number = lib.normalizeBotswanaPhone(body.number);
    if (!number) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter the 8 digits after +267.' });
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: req.user.id },
        data: { orangeMoneyNumber: number, orangeMoneyHolder: body.holder } });
      await tx.financialAccount.updateMany({ where: { userId: req.user.id, kind: 'ORANGE_MONEY', isPrimary: true },
        data: { accountReference: number, holderName: body.holder } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Registered Orange Money updated',
        body: 'Withdrawals will be paid to your updated registered number after admin processing.' } });
    });
    return res.json({ ok: true, numberMasked: lib.maskPhone(number), holder: body.holder,
      verificationStatus: 'UNVERIFIED',
      note: 'Saved as UNVERIFIED. Zaka has not verified ownership of this number.' });
  }));

  const amountSchema = z.object({ amount: z.number().positive().max(1000000) });
  const transferSchema = z.object({
    recipientPhone: z.string().min(8).max(20), amount: z.number().positive().max(1000000),
    narration: z.string().max(200).optional(),
    pin: z.string().regex(/^\d{4,6}$/),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  });
  // Internal Zaka-to-Zaka transfer: atomic conditional debit + credit.
  // Success is reported only after the ledger transaction commits.
  router.post('/wallet/transfer', requireAuth, asyncH(async (req, res) => {
    const body = parse(transferSchema, req.body, res); if (!body) return;
    if (!lib.verifyPin(body.pin, req.user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_PIN', message: 'PIN incorrect — transfer not made.' });
    }
    const prisma = getPrisma();
    const phone = lib.normalizeBotswanaPhone(body.recipientPhone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter the 8 digits after +267 for the recipient number.' });
    if (phone === req.user.phone) return res.status(400).json({ error: 'SELF_TRANSFER', message: 'You cannot transfer to yourself.' });
    const existing = await findIdempotentTx(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ duplicate: true, status: 'COMPLETED', reference: existing.reference,
        balanceBwp: num(w?.balanceBwp) ?? 0, message: 'This transfer was already completed. No additional deduction was made.' });
    }
    const recipient = await prisma.user.findUnique({ where: { phone } });
    if (!recipient) {
      return res.status(404).json({ error: 'RECIPIENT_NOT_FOUND',
        message: 'No Zaka account with that number. External Orange Money sending is not configured.' });
    }
    if (recipient.status === 'SUSPENDED') {
      return res.status(422).json({ error: 'RECIPIENT_SUSPENDED', message: 'The recipient account cannot receive transfers.' });
    }
    const check = lib.validateTransfer({ amount: body.amount, recipientPhone: phone });
    if (!check.ok) return res.status(422).json({ error: check.error, limitBwp: check.limitBwp });
    const reference = lib.generateReference('ZAKA-TRF');
    const wallet = await prisma.$transaction(async (tx) => {
      const from = await debitWallet(tx, req.user.id, check.amount);
      const to = await creditWallet(tx, recipient.id, check.amount);
      await tx.transaction.create({ data: { userId: req.user.id, type: 'TRANSFER_OUT', status: 'COMPLETED',
        amountBwp: -check.amount, balanceAfterBwp: from.balanceBwp, counterpartyPhone: phone,
        counterpartyName: recipient.fullName, reference,
        idempotencyKey: scopedKey(req.user.id, body.idempotencyKey),
        narration: body.narration || 'Zaka transfer' } });
      await tx.transaction.create({ data: { userId: recipient.id, type: 'TRANSFER_IN', status: 'COMPLETED',
        amountBwp: check.amount, balanceAfterBwp: to.balanceBwp, counterpartyPhone: req.user.phone,
        counterpartyName: req.user.fullName, reference: `${reference}-IN`,
        narration: body.narration || 'Zaka transfer received' } });
      await tx.notification.create({ data: { userId: recipient.id, title: 'Zaka transfer received',
        body: `BWP ${check.amount.toFixed(2)} from ${req.user.fullName}. Reference ${reference}.` } });
      return from;
    });
    return res.json({ status: 'COMPLETED', reference, amountBwp: check.amount,
      balanceBwp: num(wallet.balanceBwp), message: 'Transfer completed.' });
  }));

  // External Orange Money send: no provider is configured, so this never
  // reports success and never deducts.
  router.post('/wallet/orange-money/send', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({
      recipientPhone: z.string().min(8).max(20), amount: z.number().positive().max(1000000),
      narration: z.string().max(200).optional(),
    }), req.body, res); if (!body) return;
    const result = await payments.send({ amount: body.amount, recipientPhone: body.recipientPhone });
    return res.status(503).json({
      error: result.reason, status: result.status, sent: false, deducted: false,
      provider: result.provider, reference: result.reference, message: result.message,
    });
  }));

  // ---------------- beneficiaries & financial accounts ----------------
  router.get('/beneficiaries', requireAuth, asyncH(async (req, res) => {
    return res.json({ beneficiaries: await getPrisma().beneficiary.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'asc' } }) });
  }));
  router.post('/beneficiaries', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ name: z.string().trim().min(2).max(100), phone: z.string().min(8).max(20) }), req.body, res); if (!body) return;
    const phone = lib.normalizeBotswanaPhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'INVALID_PHONE', message: 'Enter the 8 digits after +267 for the recipient number.' });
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
      note: 'Accounts are UNVERIFIED and are not linked to any bank or Orange Money account.' });
  }));
  router.post('/financial-accounts', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ kind: z.enum(['ORANGE_MONEY', 'BANK', 'OTHER']),
      label: z.string().trim().min(2).max(100), accountReference: z.string().trim().min(4).max(60) }), req.body, res); if (!body) return;
    // verificationStatus intentionally not accepted: always UNVERIFIED.
    const account = await getPrisma().financialAccount.create({ data: { userId: req.user.id, ...body } });
    return res.status(201).json({ account, note: 'Saved as UNVERIFIED. Zaka does not verify or link external accounts here.' });
  }));
  router.delete('/financial-accounts/:id', requireAuth, asyncH(async (req, res) => {
    const r = await getPrisma().financialAccount.deleteMany({ where: { id: req.params.id, userId: req.user.id } });
    if (!r.count) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.status(204).end();
  }));

  // ---------------- loans: fee displayed, never collected ----------------
  router.get('/loans/quote', requireAuth, asyncH(async (req, res) => {
    const amount = Number(req.query.amount); const termMonths = Number(req.query.termMonths || 1);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'INVALID_AMOUNT' });
    const feePercent = await getFeePercent(getPrisma());
    try {
      return res.json({ quote: lib.calculateLoan({ amount, feePercent, termMonths }),
        note: 'The fee is calculated and displayed as part of the total repayable amount. '
          + 'Fee collection is not authorised and the fee is never deducted or charged upfront.' });
    } catch (e) { return res.status(400).json({ error: 'INVALID_QUOTE', message: e.message }); }
  }));

  router.post('/loans/apply', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ amount: z.number().positive().max(500000),
      termMonths: z.number().int().min(1).max(60), purpose: z.string().trim().min(3).max(300) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const feePercent = await getFeePercent(prisma);
    const calc = lib.calculateLoan({ amount: body.amount, feePercent, termMonths: body.termMonths });
    const application = await prisma.loanApplication.create({ data: {
      userId: req.user.id, amountBwp: calc.principal, feePercent: calc.feePercent, feeBwp: calc.fee,
      feeCollectionStatus: 'NOT_COLLECTED',
      totalRepayableBwp: calc.totalRepayable, termMonths: calc.termMonths,
      monthlyRepaymentBwp: calc.monthlyRepayment, purpose: body.purpose } });
    await notify(prisma, req.user.id, 'Loan application received',
      `Application for BWP ${calc.principal.toFixed(2)} is PENDING_APPROVAL. The BWP ${calc.fee.toFixed(2)} fee `
      + 'is displayed in the total repayable amount and is not collected.');
    await audit(prisma, 'USER', req.user.id, 'LOAN_APPLICATION_SUBMITTED', 'LoanApplication', application.id,
      { amountBwp: calc.principal, feeBwp: calc.fee, feeCollectionStatus: 'NOT_COLLECTED' });
    return res.status(201).json({ application: publicLoanApplication(application), calculation: calc,
      status: 'PENDING_APPROVAL',
      message: 'Application submitted as PENDING_APPROVAL. No fee has been collected and no funds have been disbursed.' });
  }));

  router.get('/loans/applications', requireAuth, asyncH(async (req, res) => {
    const applications = await getPrisma().loanApplication.findMany({
      where: { userId: req.user.id }, orderBy: { createdAt: 'desc' },
      include: { loan: true, transactionReferences: { orderBy: { submittedAt: 'desc' } } } });
    return res.json({ applications: applications.map(publicLoanApplication) });
  }));
  router.get('/loans', requireAuth, asyncH(async (req, res) => {
    const loans = await getPrisma().loan.findMany({
      where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, include: { repayments: true } });
    return res.json({ loans });
  }));

  // Fee collection is disabled. This endpoint records the fee as
  // NOT_COLLECTED and refuses; it never deducts from the wallet.
  router.post('/loans/applications/:id/pay-fee', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const app = await prisma.loanApplication.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!app) return res.status(404).json({ error: 'NOT_FOUND' });
    if (app.feeCollectionStatus !== 'NOT_COLLECTED') {
      await prisma.loanApplication.update({ where: { id: app.id }, data: { feeCollectionStatus: 'NOT_COLLECTED' } });
    }
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    const decision = lib.feeCollectionDecision();
    return res.status(decision.httpStatus).json({
      error: decision.error, feeBwp: num(app.feeBwp), feePercent: num(app.feePercent),
      feeCollected: false, feeCollectionEnabled: false,
      feeCollectionStatus: 'NOT_COLLECTED', deducted: false,
      balanceBwp: num(wallet?.balanceBwp) ?? 0, message: decision.message,
    });
  }));

  // Transaction-reference submission. The ID format is validated and
  // globally unique (duplicate IDs are refused with 409). A reference
  // against the simulated demo destination 0000000000 is saved as
  // SIMULATED: not a real payment, no fee collected, no loan approved
  // or disbursed. A real-destination reference stays PENDING_REVIEW
  // until an admin checks it.
  const txRefSchema = z.object({
    transactionId: z.string().trim().min(6).max(64),
    amount: z.number().positive().max(100000000),
    destinationNumber: z.string().trim().min(8).max(20).optional(),
    purpose: z.string().trim().min(2).max(60).optional(),
    loanApplicationId: z.string().min(1).max(80).optional(),
    transactionDate: z.string().datetime().optional(),
  });
  async function submitTxReference(req, res, loanApplicationId) {
    const body = parse(txRefSchema, req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    let application = null;
    if (loanApplicationId) {
      application = await prisma.loanApplication.findFirst({
        where: { id: loanApplicationId, userId: req.user.id } });
      if (!application) return res.status(404).json({ error: 'NOT_FOUND' });
    }
    const check = lib.transactionReferenceSubmission({
      transactionId: body.transactionId, amount: body.amount,
      destinationNumber: body.destinationNumber });
    if (!check.ok) return res.status(422).json({ error: check.error, message: check.message });
    const existing = await prisma.transactionReferenceSubmission.findUnique({
      where: { transactionId: check.transactionId } });
    if (existing) {
      return res.status(409).json({ error: 'DUPLICATE_TRANSACTION_ID',
        transactionId: check.transactionId, duplicate: true,
        message: 'This transaction ID has already been submitted. It cannot be used again.' });
    }
    let submission;
    try {
      submission = await prisma.transactionReferenceSubmission.create({ data: {
        userId: req.user.id, loanApplicationId: application ? application.id : null,
        transactionId: check.transactionId, amountBwp: check.amountBwp,
        destinationNumber: check.destinationNumber,
        isDemoDestination: check.isDemoDestination, simulated: check.simulated,
        purpose: body.purpose || 'LOAN_APPLICATION', status: check.status,
        transactionDate: body.transactionDate ? new Date(body.transactionDate) : null,
      } });
    } catch (e) {
      if (e && e.code === 'P2002') { // unique constraint: lost a duplicate race
        return res.status(409).json({ error: 'DUPLICATE_TRANSACTION_ID',
          transactionId: check.transactionId, duplicate: true,
          message: 'This transaction ID has already been submitted. It cannot be used again.' });
      }
      throw e;
    }
    await notify(prisma, req.user.id,
      check.simulated ? 'Simulated transaction reference recorded' : 'Transaction reference received',
      check.simulated
        ? `Transaction ID ${check.transactionId} was recorded against the simulated demo destination 0000000000. `
          + 'This is not a real payment, no fee was collected, and your loan status has not changed.'
        : `Transaction ID ${check.transactionId} is PENDING_REVIEW. Nothing is verified or credited until an admin checks it.`);
    await audit(prisma, 'USER', req.user.id, 'TRANSACTION_REFERENCE_SUBMITTED',
      'TransactionReferenceSubmission', submission.id,
      { transactionId: check.transactionId, amountBwp: check.amountBwp,
        destinationNumber: check.destinationNumber, simulated: check.simulated, status: check.status });
    return res.status(201).json({ submission: publicTxReference(submission),
      status: check.status, simulated: check.simulated,
      isDemoDestination: check.isDemoDestination, feeCollected: false, credited: false,
      loanStatus: application
        ? lib.normalizeLoanStatus(application.status, application.disbursementStatus) : null,
      message: check.message });
  }
  router.post('/transaction-references', requireAuth,
    asyncH((req, res) => submitTxReference(req, res, req.body && req.body.loanApplicationId)));
  router.post('/loans/applications/:id/transaction-reference', requireAuth,
    asyncH((req, res) => submitTxReference(req, res, req.params.id)));
  router.get('/transaction-references', requireAuth, asyncH(async (req, res) => {
    const submissions = await getPrisma().transactionReferenceSubmission.findMany({
      where: { userId: req.user.id }, orderBy: { submittedAt: 'desc' }, take: 100 });
    return res.json({ submissions: submissions.map(publicTxReference) });
  }));

  router.get('/loans/:id', requireAuth, asyncH(async (req, res) => {
    const loan = await getPrisma().loan.findFirst({ where: { id: req.params.id, userId: req.user.id }, include: { repayments: true } });
    if (!loan) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.json({ loan });
  }));
  router.post('/loans/:id/repay', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ amount: z.number().positive().max(1000000),
      pin: z.string().regex(/^\d{4,6}$/).optional(),
      idempotencyKey: z.string().trim().min(4).max(120).optional() }), req.body, res); if (!body) return;
    if (body.pin !== undefined && !lib.verifyPin(body.pin, req.user.pinHash)) {
      return res.status(401).json({ error: 'INVALID_PIN', message: 'PIN incorrect — repayment not made.' });
    }
    const prisma = getPrisma();
    const existing = await findIdempotentTx(prisma, req.user.id, body.idempotencyKey);
    if (existing) {
      const w = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
      return res.json({ duplicate: true, status: 'COMPLETED', reference: existing.reference,
        balanceBwp: num(w?.balanceBwp) ?? 0, message: 'This repayment was already recorded. No additional deduction was made.' });
    }
    const loan = await prisma.loan.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!loan) return res.status(404).json({ error: 'NOT_FOUND' });
    if (loan.status !== 'ACTIVE') return res.status(422).json({ error: 'LOAN_NOT_ACTIVE' });
    const amount = lib.roundMoney(body.amount);
    if (lib.toCents(amount) > lib.toCents(num(loan.outstandingBwp))) {
      return res.status(422).json({ error: 'AMOUNT_EXCEEDS_OUTSTANDING', outstandingBwp: num(loan.outstandingBwp) });
    }
    const reference = lib.generateReference('ZAKA-REPAY');
    const updated = await prisma.$transaction(async (tx) => {
      const w = await debitWallet(tx, req.user.id, amount);
      const claimed = await tx.loan.updateMany({
        where: { id: loan.id, status: 'ACTIVE', outstandingBwp: { gte: amount } },
        data: { outstandingBwp: { decrement: amount } } });
      if (!claimed.count) throw httpError(422, 'AMOUNT_EXCEEDS_OUTSTANDING');
      const after = await tx.loan.findUnique({ where: { id: loan.id } });
      const l = num(after.outstandingBwp) <= 0
        ? await tx.loan.update({ where: { id: loan.id }, data: { status: 'PAID', outstandingBwp: 0 } })
        : after;
      await tx.repayment.create({ data: { loanId: loan.id, amountBwp: amount } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'LOAN_REPAYMENT', status: 'COMPLETED',
        amountBwp: -amount, balanceAfterBwp: w.balanceBwp, reference,
        idempotencyKey: scopedKey(req.user.id, body.idempotencyKey),
        narration: 'Loan repayment from Zaka wallet' } });
      await tx.notification.create({ data: { userId: req.user.id, title: 'Loan repayment recorded',
        body: `BWP ${amount.toFixed(2)} repayment recorded. Outstanding BWP ${num(l.outstandingBwp).toFixed(2)}.` } });
      return { loan: l, balanceBwp: num(w.balanceBwp) };
    });
    await audit(prisma, 'USER', req.user.id, 'LOAN_REPAYMENT', 'Loan', loan.id,
      { amountBwp: amount, reference });
    return res.json({ status: 'COMPLETED', reference, ...updated, message: 'Repayment recorded.' });
  }));

  // ---------------- transactions / statement (completed ledger only) ----------------
  router.get('/transactions', requireAuth, asyncH(async (req, res) => {
    const take = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const category = req.query.category ? String(req.query.category) : null;
    const q = req.query.q ? String(req.query.q).trim() : '';
    const types = category && lib.TRANSACTION_CATEGORIES.includes(category)
      ? lib.txTypesForCategory(category) : null;
    const transactions = await getPrisma().transaction.findMany({
      where: { userId: req.user.id, ...(types ? { type: { in: types } } : {}),
        ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
          { narration: { contains: q, mode: 'insensitive' } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take });
    return res.json({ transactions: transactions.map((t) => ({
      ...t, amountBwp: num(t.amountBwp), balanceAfterBwp: num(t.balanceAfterBwp),
      category: lib.categoryForTxType(t.type) })),
      categories: lib.TRANSACTION_CATEGORIES });
  }));
  router.get('/transactions/statement', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const completed = { in: ['COMPLETED', 'VERIFIED'] };
    const [wallet, aggIn, aggOut, count] = await Promise.all([
      prisma.wallet.findUnique({ where: { userId: req.user.id } }),
      prisma.transaction.aggregate({ where: { userId: req.user.id, amountBwp: { gt: 0 }, status: completed }, _sum: { amountBwp: true } }),
      prisma.transaction.aggregate({ where: { userId: req.user.id, amountBwp: { lt: 0 }, status: completed }, _sum: { amountBwp: true } }),
      prisma.transaction.count({ where: { userId: req.user.id, status: completed } }),
    ]);
    return res.json({ currency: 'BWP', balanceBwp: num(wallet?.balanceBwp) ?? 0,
      totalInBwp: num(aggIn._sum.amountBwp) ?? 0, totalOutBwp: Math.abs(num(aggOut._sum.amountBwp) ?? 0),
      transactionCount: count,
      note: 'Completed ledger entries only. Pending deposits/withdrawals are listed separately and are not included.' });
  }));

  // ---------------- savings & goals (internal ledger moves) ----------------
  router.get('/savings', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [accounts, goals] = await Promise.all([
      prisma.savingsAccount.findMany({ where: { userId: req.user.id } }),
      prisma.savingsGoal.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return res.json({ accounts, goals });
  }));
  router.post('/savings/accounts', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ label: z.string().trim().min(2).max(100) }), req.body, res); if (!body) return;
    const account = await getPrisma().savingsAccount.create({ data: { userId: req.user.id, label: body.label } });
    return res.status(201).json({ account });
  }));
  async function moveSavings(req, res, direction) {
    const body = parse(amountSchema, req.body, res); if (!body) return undefined;
    const amount = lib.roundMoney(body.amount);
    const prisma = getPrisma();
    const account = await prisma.savingsAccount.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!account) return res.status(404).json({ error: 'NOT_FOUND' });
    const reference = lib.generateReference(direction === 'deposit' ? 'ZAKA-SAVE' : 'ZAKA-SWD');
    const result = await prisma.$transaction(async (tx) => {
      let walletAfter;
      let accountAfter;
      if (direction === 'deposit') {
        walletAfter = await debitWallet(tx, req.user.id, amount);
        accountAfter = await tx.savingsAccount.update({ where: { id: account.id },
          data: { balanceBwp: { increment: amount } } });
      } else {
        const claimed = await tx.savingsAccount.updateMany({
          where: { id: account.id, balanceBwp: { gte: amount } },
          data: { balanceBwp: { decrement: amount } } });
        if (!claimed.count) throw httpError(422, 'INSUFFICIENT_BALANCE');
        accountAfter = await tx.savingsAccount.findUnique({ where: { id: account.id } });
        walletAfter = await creditWallet(tx, req.user.id, amount);
      }
      await tx.transaction.create({ data: { userId: req.user.id,
        type: direction === 'deposit' ? 'SAVINGS_DEPOSIT' : 'SAVINGS_WITHDRAWAL', status: 'COMPLETED',
        amountBwp: direction === 'deposit' ? -amount : amount,
        balanceAfterBwp: walletAfter.balanceBwp, reference,
        narration: `Savings ${direction}` } });
      return { account: accountAfter, balanceBwp: num(walletAfter.balanceBwp) };
    });
    return res.json({ status: 'COMPLETED', reference, ...result });
  }
  router.post('/savings/accounts/:id/deposit', requireAuth, asyncH((req, res) => moveSavings(req, res, 'deposit')));
  router.post('/savings/accounts/:id/withdraw', requireAuth, asyncH((req, res) => moveSavings(req, res, 'withdraw')));
  router.post('/savings/goals', requireAuth, asyncH(async (req, res) => {
    const body = parse(z.object({ title: z.string().trim().min(2).max(120),
      targetBwp: z.number().positive().max(10000000), targetDate: z.string().datetime().optional() }), req.body, res); if (!body) return;
    const goal = await getPrisma().savingsGoal.create({ data: { userId: req.user.id, title: body.title,
      targetBwp: body.targetBwp, targetDate: body.targetDate ? new Date(body.targetDate) : null } });
    return res.status(201).json({ goal });
  }));
  router.post('/savings/goals/:id/contribute', requireAuth, asyncH(async (req, res) => {
    const body = parse(amountSchema, req.body, res); if (!body) return;
    const amount = lib.roundMoney(body.amount);
    const prisma = getPrisma();
    const goal = await prisma.savingsGoal.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!goal) return res.status(404).json({ error: 'NOT_FOUND' });
    const reference = lib.generateReference('ZAKA-GOAL');
    const result = await prisma.$transaction(async (tx) => {
      const w = await debitWallet(tx, req.user.id, amount);
      const g = await tx.savingsGoal.update({ where: { id: goal.id }, data: { savedBwp: { increment: amount } } });
      await tx.transaction.create({ data: { userId: req.user.id, type: 'GOAL_CONTRIBUTION', status: 'COMPLETED',
        amountBwp: -amount, balanceAfterBwp: w.balanceBwp, reference,
        narration: `Goal contribution: ${goal.title}` } });
      return { goal: g, balanceBwp: num(w.balanceBwp) };
    });
    return res.json({ status: 'COMPLETED', reference, ...result });
  }));

  // ---------------- rewards & referrals (points only, never cash) ----------------
  router.get('/rewards', requireAuth, asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [rewards, referrals] = await Promise.all([
      prisma.reward.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } }),
      prisma.referral.findMany({ where: { referrerId: req.user.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return res.json({ rewards, referrals, totalPoints: rewards.reduce((s, r) => s + r.points, 0),
      referralCode: req.user.referralCode, note: 'Points only. Not cash and not convertible to money.' });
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

  // ---------------- admin (RBAC) ----------------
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
    return res.json({ token, admin, brand: lib.ZAKA.brand });
  }));

  router.get('/admin/stats', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const [users, suspended, pendingApps, approvedApps, rejectedApps, activeLoans, paidLoans,
      transactions, openSupport, walletAgg, loanAgg, pendingDeposits, pendingWithdrawals, config,
      disbursedApps, onHoldApps, pendingTxRefs, funding] = await Promise.all([
      prisma.user.count(), prisma.user.count({ where: { status: 'SUSPENDED' } }),
      prisma.loanApplication.count({ where: { status: { in: ['PENDING_APPROVAL', 'PENDING_REVIEW'] } } }),
      prisma.loanApplication.count({ where: { status: { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] },
        disbursementStatus: { not: 'DISBURSED' } } }),
      prisma.loanApplication.count({ where: { status: 'REJECTED' } }),
      prisma.loan.count({ where: { status: 'ACTIVE' } }),
      prisma.loan.count({ where: { status: 'PAID' } }),
      prisma.transaction.count(),
      prisma.supportConversation.count({ where: { status: { in: ['OPEN', 'ANSWERED'] } } }),
      prisma.wallet.aggregate({ _sum: { balanceBwp: true } }),
      prisma.loan.aggregate({ where: { status: 'ACTIVE' }, _sum: { outstandingBwp: true } }),
      prisma.paymentRequest.aggregate({ where: { kind: 'DEPOSIT', status: 'PENDING_VERIFICATION' }, _sum: { amountBwp: true }, _count: true }),
      prisma.paymentRequest.aggregate({ where: { kind: 'WITHDRAWAL',
        status: { in: ['PENDING', 'PENDING_PROCESSING', 'PROCESSING'] } }, _sum: { amountBwp: true }, _count: true }),
      publicConfig(prisma),
      prisma.loanApplication.count({ where: { status: 'DISBURSED' } }),
      prisma.loanApplication.count({ where: { status: 'ON_HOLD' } }),
      prisma.transactionReferenceSubmission.count({ where: { status: 'PENDING_REVIEW' } }),
      fundingPosition(prisma),
    ]);
    return res.json({
      brand: lib.ZAKA.brand, users, suspendedUsers: suspended,
      loanApplications: { pending: pendingApps, pendingApproval: pendingApps,
        approved: approvedApps, approvedNotDisbursed: approvedApps,
        disbursed: disbursedApps, onHold: onHoldApps, rejected: rejectedApps },
      pendingTransactionReferences: pendingTxRefs,
      funding: { ...funding, entries: undefined },
      loans: { active: activeLoans, paid: paidLoans, outstandingBwp: num(loanAgg._sum.outstandingBwp) ?? 0 },
      transactions, openSupportConversations: openSupport,
      totalWalletBalanceBwp: num(walletAgg._sum.balanceBwp) ?? 0,
      pendingDeposits: { count: pendingDeposits._count, amountBwp: num(pendingDeposits._sum.amountBwp) ?? 0 },
      pendingWithdrawals: { count: pendingWithdrawals._count, amountBwp: num(pendingWithdrawals._sum.amountBwp) ?? 0 },
      config,
      note: 'Figures are real database records. Pending deposits are not credited and pending withdrawals are not deducted.',
    });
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
      verificationStatus: u.verificationStatus || u.profile?.verificationStatus || 'UNVERIFIED',
      balanceBwp: num(u.wallet?.balanceBwp) ?? 0 })) });
  }));

  // Admin wallet review: balance, total received, pending
  // disbursements and withdrawal history per user, searchable.
  router.get('/admin/wallets', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const q = String(req.query.q || '').trim();
    const users = await prisma.user.findMany({
      where: q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } }, { id: q }] } : {},
      orderBy: { createdAt: 'desc' }, take: 200,
      include: { wallet: { select: { balanceBwp: true, currency: true } } } });
    const ids = users.map((u) => u.id);
    const [received, pendingDisb, withdrawals] = await Promise.all([
      prisma.transaction.groupBy({ by: ['userId'],
        where: { userId: { in: ids }, status: { in: ['COMPLETED', 'VERIFIED'] }, amountBwp: { gt: 0 } },
        _sum: { amountBwp: true } }),
      prisma.loanApplication.groupBy({ by: ['userId'],
        where: { userId: { in: ids }, status: { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] },
          disbursementStatus: { not: 'DISBURSED' } }, _sum: { amountBwp: true }, _count: true }),
      prisma.paymentRequest.findMany({ where: { userId: { in: ids }, kind: 'WITHDRAWAL' },
        orderBy: { createdAt: 'desc' }, take: 500 }),
    ]);
    const receivedBy = Object.fromEntries(received.map((r) => [r.userId, num(r._sum.amountBwp) ?? 0]));
    const pendingBy = Object.fromEntries(pendingDisb.map((r) => [r.userId,
      { count: r._count, amountBwp: num(r._sum.amountBwp) ?? 0 }]));
    return res.json({ wallets: users.map((u) => ({
      user: publicUser(u), balanceBwp: num(u.wallet?.balanceBwp) ?? 0, currency: 'BWP',
      totalReceivedBwp: receivedBy[u.id] ?? 0,
      pendingDisbursements: pendingBy[u.id] || { count: 0, amountBwp: 0 },
      withdrawalHistory: withdrawals.filter((w) => w.userId === u.id).map(publicPaymentRequest),
    })) });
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

  // ---- admin deposit verification: the ONLY deposit credit path ----
  router.get('/admin/deposits', requireAdmin(), asyncH(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined;
    const q = String(req.query.q || '').trim();
    const createdAt = dateRange(req.query);
    const requests = await getPrisma().paymentRequest.findMany({
      where: { kind: 'DEPOSIT', ...(status ? { status } : {}), ...(createdAt ? { createdAt } : {}),
        ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
          { externalReference: { contains: q, mode: 'insensitive' } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q } } }, { user: { email: { contains: q, mode: 'insensitive' } } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true, email: true } } } });
    return res.json({ deposits: requests.map((r) => ({ ...publicPaymentRequest(r), user: r.user,
      senderPhone: r.senderPhone, note: r.note })) });
  }));

  router.post('/admin/deposits/:id/verify', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({
      confirmReceived: z.literal(true),
      externalReference: z.string().trim().min(3).max(80).optional(),
      note: z.string().max(300).optional(),
    }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const request = await prisma.paymentRequest.findFirst({ where: { id: req.params.id, kind: 'DEPOSIT' } });
    if (!request) return res.status(404).json({ error: 'NOT_FOUND' });
    if (request.status === 'VERIFIED') {
      const w = await prisma.wallet.findUnique({ where: { userId: request.userId } });
      return res.json({ duplicate: true, status: 'VERIFIED', request: publicPaymentRequest(request),
        balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Deposit already verified and credited once. No additional credit was made.' });
    }
    if (request.status !== 'PENDING_VERIFICATION') {
      return res.status(422).json({ error: 'NOT_PENDING_VERIFICATION', status: request.status,
        message: 'Only a PENDING_VERIFICATION deposit can be verified. Nothing was credited.' });
    }
    const amount = num(request.amountBwp);
    const result = await prisma.$transaction(async (tx) => {
      // Claim the transition first: only one verify can win, so the
      // credit below can happen at most once even under retries/races.
      const claimed = await tx.paymentRequest.updateMany({
        where: { id: request.id, status: 'PENDING_VERIFICATION' },
        data: { status: 'VERIFIED', reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
          externalReference: body.externalReference || request.externalReference,
          note: body.note || request.note } });
      if (!claimed.count) throw httpError(409, 'ALREADY_REVIEWED');
      const wallet = await creditWallet(tx, request.userId, amount);
      const entry = await tx.transaction.create({ data: {
        userId: request.userId, type: 'DEPOSIT', status: 'VERIFIED', amountBwp: amount,
        balanceAfterBwp: wallet.balanceBwp, reference: request.reference,
        idempotencyKey: `deposit-verify:${request.id}`,
        counterpartyPhone: request.senderPhone,
        narration: 'Deposit verified by admin — funds received via Orange Money' } });
      await tx.paymentRequest.update({ where: { id: request.id }, data: { transactionId: entry.id } });
      await tx.notification.create({ data: { userId: request.userId, title: 'Deposit verified',
        body: `BWP ${amount.toFixed(2)} credited to your Zaka wallet. Reference ${request.reference}.` } });
      const updated = await tx.paymentRequest.findUnique({ where: { id: request.id } });
      return { request: updated, balanceBwp: num(wallet.balanceBwp) };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'DEPOSIT_VERIFIED', 'PaymentRequest', request.id,
      { amountBwp: amount, reference: request.reference, externalReference: body.externalReference || request.externalReference });
    return res.json({ status: 'VERIFIED', credited: true,
      request: publicPaymentRequest(result.request), balanceBwp: result.balanceBwp,
      message: 'Deposit verified and credited.' });
  }));

  router.post('/admin/deposits/:id/reject', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const request = await prisma.paymentRequest.findFirst({ where: { id: req.params.id, kind: 'DEPOSIT' } });
    if (!request) return res.status(404).json({ error: 'NOT_FOUND' });
    if (request.status === 'REJECTED') {
      return res.json({ duplicate: true, status: 'REJECTED', request: publicPaymentRequest(request),
        credited: false, message: 'Deposit already rejected. Nothing was credited.' });
    }
    if (request.status !== 'PENDING_VERIFICATION') {
      return res.status(422).json({ error: 'NOT_PENDING_VERIFICATION', status: request.status });
    }
    const claimed = await prisma.paymentRequest.updateMany({
      where: { id: request.id, status: 'PENDING_VERIFICATION' },
      data: { status: 'REJECTED', reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
        rejectionReason: body.reason } });
    if (!claimed.count) return res.status(409).json({ error: 'ALREADY_REVIEWED' });
    await notify(prisma, request.userId, 'Deposit not verified',
      `Your BWP ${num(request.amountBwp).toFixed(2)} deposit request ${request.reference} was rejected: ${body.reason}. `
      + 'Nothing was credited. Contact support if you believe this is wrong.');
    await audit(prisma, 'ADMIN', req.admin.id, 'DEPOSIT_REJECTED', 'PaymentRequest', request.id,
      { amountBwp: num(request.amountBwp), reason: body.reason });
    const updated = await prisma.paymentRequest.findUnique({ where: { id: request.id } });
    return res.json({ status: 'REJECTED', credited: false, request: publicPaymentRequest(updated),
      message: 'Deposit rejected. Nothing was credited.' });
  }));

  // ---- admin withdrawal lifecycle ----
  // PENDING (nothing deducted) -> PROCESSING (admin starts processing:
  // atomic conditional deduction, exactly once) -> COMPLETED (only
  // with a provider/admin confirmation reference) or FAILED (reason
  // required; the deducted amount is refunded exactly once).
  // PENDING -> REJECTED deducts and refunds nothing. The legacy
  // one-step /process {confirmPaid:true, externalReference} still
  // deducts and completes in a single transaction.
  router.get('/admin/withdrawals', requireAdmin(), asyncH(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const rawStatus = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const status = rawStatus === 'PENDING'
      ? { in: ['PENDING', 'PENDING_PROCESSING'] } : rawStatus;
    const createdAt = dateRange(req.query);
    const requests = await getPrisma().paymentRequest.findMany({
      where: { kind: 'WITHDRAWAL', ...(status ? { status } : {}), ...(createdAt ? { createdAt } : {}),
        ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
          { confirmationReference: { contains: q, mode: 'insensitive' } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q } } }, { user: { email: { contains: q, mode: 'insensitive' } } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true, email: true } } } });
    return res.json({ withdrawals: requests.map((r) => ({ ...publicPaymentRequest(r), user: r.user,
      payoutNumber: r.payoutNumber })) });
  }));

  async function findWithdrawal(req, res) {
    const request = await getPrisma().paymentRequest.findFirst({
      where: { id: req.params.id, kind: 'WITHDRAWAL' } });
    if (!request) { res.status(404).json({ error: 'NOT_FOUND' }); return null; }
    return request;
  }
  const financeAdmin = requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN');

  // Start processing: the deduction point. Idempotent — a repeat call
  // on a PROCESSING withdrawal deducts nothing further.
  async function startWithdrawalProcessing(req, res) {
    const prisma = getPrisma();
    const request = await findWithdrawal(req, res); if (!request) return undefined;
    const current = lib.normalizeWithdrawalStatus(request.status);
    if (current === 'PROCESSING') {
      const w = await prisma.wallet.findUnique({ where: { userId: request.userId } });
      return res.json({ duplicate: true, status: 'PROCESSING', deducted: true,
        request: publicPaymentRequest(request), balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Withdrawal already processing and deducted once. No additional deduction was made.' });
    }
    const gate = lib.validateWithdrawalTransition({
      from: request.status, to: 'PROCESSING', actorRole: req.admin.role });
    if (!gate.ok) return res.status(gate.httpStatus).json({ error: gate.error, status: current, message: gate.message });
    const amount = num(request.amountBwp);
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentRequest.updateMany({
        where: { id: request.id, status: { in: ['PENDING', 'PENDING_PROCESSING'] } },
        data: { status: 'PROCESSING', processedByAdminId: req.admin.id,
          reviewedByAdminId: req.admin.id, reviewedAt: new Date(), deductedAt: new Date() } });
      if (!claimed.count) throw httpError(409, 'ALREADY_REVIEWED');
      const wallet = await debitWallet(tx, request.userId, amount); // rolls back if insufficient
      const entry = await tx.transaction.create({ data: {
        userId: request.userId, type: 'WITHDRAWAL', status: 'PROCESSING', amountBwp: -amount,
        balanceAfterBwp: wallet.balanceBwp, reference: request.reference,
        idempotencyKey: `withdrawal-process:${request.id}`,
        counterpartyPhone: request.payoutNumber, counterpartyName: request.payoutHolder,
        narration: 'Withdrawal processing by admin — deducted, awaiting payout confirmation' } });
      await tx.paymentRequest.update({ where: { id: request.id }, data: { transactionId: entry.id } });
      await tx.notification.create({ data: { userId: request.userId, title: 'Withdrawal processing',
        body: `BWP ${amount.toFixed(2)} withdrawal ${request.reference} is PROCESSING and has been deducted from your wallet. `
          + 'It completes only when the payout is confirmed.' } });
      const updated = await tx.paymentRequest.findUnique({ where: { id: request.id } });
      return { request: updated, balanceBwp: num(wallet.balanceBwp) };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'WITHDRAWAL_PROCESSING_STARTED', 'PaymentRequest', request.id,
      { amountBwp: amount, reference: request.reference, deducted: true });
    return res.json({ status: 'PROCESSING', deducted: true,
      request: publicPaymentRequest(result.request), balanceBwp: result.balanceBwp,
      message: 'Withdrawal processing started and deducted. Mark it COMPLETED only with a confirmation reference, or FAILED to refund.' });
  }
  router.post('/admin/withdrawals/:id/start-processing', financeAdmin, asyncH(startWithdrawalProcessing));

  // Complete: requires a provider/admin confirmation reference. From
  // PROCESSING no further deduction; from PENDING (legacy one-step)
  // the deduction and completion happen in the same transaction.
  async function completeWithdrawal(req, res, body) {
    const prisma = getPrisma();
    const request = await findWithdrawal(req, res); if (!request) return undefined;
    const current = lib.normalizeWithdrawalStatus(request.status);
    const confirmationReference = body.confirmationReference || body.externalReference;
    if (current === 'COMPLETED') {
      const w = await prisma.wallet.findUnique({ where: { userId: request.userId } });
      return res.json({ duplicate: true, status: 'COMPLETED', deducted: true,
        request: publicPaymentRequest(request), balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Withdrawal already completed and deducted once. No additional deduction was made.' });
    }
    const gate = lib.validateWithdrawalTransition({ from: request.status, to: 'COMPLETED',
      actorRole: req.admin.role, confirmationReference });
    if (!gate.ok) return res.status(gate.httpStatus).json({ error: gate.error, status: current, message: gate.message });
    const amount = num(request.amountBwp);
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentRequest.updateMany({
        where: { id: request.id, status: { in: ['PENDING', 'PENDING_PROCESSING', 'PROCESSING'] } },
        data: { status: 'COMPLETED', confirmationReference,
          externalReference: confirmationReference, completedAt: new Date(),
          processedByAdminId: req.admin.id, reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
          ...(current === 'PENDING' ? { deductedAt: new Date() } : {}),
          note: body.note || request.note } });
      if (!claimed.count) throw httpError(409, 'ALREADY_REVIEWED');
      let wallet;
      if (current === 'PENDING') {
        wallet = await debitWallet(tx, request.userId, amount);
        const entry = await tx.transaction.create({ data: {
          userId: request.userId, type: 'WITHDRAWAL', status: 'COMPLETED', amountBwp: -amount,
          balanceAfterBwp: wallet.balanceBwp, reference: request.reference,
          idempotencyKey: `withdrawal-process:${request.id}`,
          counterpartyPhone: request.payoutNumber, counterpartyName: request.payoutHolder,
          narration: `Withdrawal completed by admin (confirmation ${confirmationReference})` } });
        await tx.paymentRequest.update({ where: { id: request.id }, data: { transactionId: entry.id } });
      } else {
        wallet = await tx.wallet.findUnique({ where: { userId: request.userId } });
        if (request.transactionId) {
          await tx.transaction.update({ where: { id: request.transactionId },
            data: { status: 'COMPLETED',
              narration: `Withdrawal completed by admin (confirmation ${confirmationReference})` } });
        }
      }
      await tx.notification.create({ data: { userId: request.userId, title: 'Withdrawal completed',
        body: `BWP ${amount.toFixed(2)} withdrawal ${request.reference} is COMPLETED. `
          + `Confirmation reference ${confirmationReference}.` } });
      const updated = await tx.paymentRequest.findUnique({ where: { id: request.id } });
      return { request: updated, balanceBwp: num(wallet?.balanceBwp) ?? 0 };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'WITHDRAWAL_COMPLETED', 'PaymentRequest', request.id,
      { amountBwp: amount, reference: request.reference, confirmationReference });
    return res.json({ status: 'COMPLETED', deducted: true,
      request: publicPaymentRequest(result.request), balanceBwp: result.balanceBwp,
      message: 'Withdrawal completed with confirmation reference.' });
  }
  router.post('/admin/withdrawals/:id/complete', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      confirmPaid: z.literal(true).optional(),
      confirmationReference: z.string().trim().min(3).max(80).optional(),
      externalReference: z.string().trim().min(3).max(80).optional(),
      note: z.string().max(300).optional(),
    }), req.body, res); if (!body) return undefined;
    return completeWithdrawal(req, res, body);
  }));

  // Legacy /process: with confirmPaid + reference it completes (and
  // deducts if still PENDING); without them it starts processing.
  router.post('/admin/withdrawals/:id/process', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      confirmPaid: z.literal(true).optional(),
      confirmationReference: z.string().trim().min(3).max(80).optional(),
      externalReference: z.string().trim().min(3).max(80).optional(),
      note: z.string().max(300).optional(),
    }), req.body ?? {}, res); if (!body) return undefined;
    if (body.confirmPaid && (body.confirmationReference || body.externalReference)) {
      return completeWithdrawal(req, res, body);
    }
    return startWithdrawalProcessing(req, res);
  }));

  // Fail: reason required. A deducted (PROCESSING) withdrawal is
  // refunded to the wallet exactly once; a PENDING one refunds P0.
  router.post('/admin/withdrawals/:id/fail', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body, res);
    if (!body) return undefined;
    const prisma = getPrisma();
    const request = await findWithdrawal(req, res); if (!request) return undefined;
    const current = lib.normalizeWithdrawalStatus(request.status);
    if (current === 'FAILED') {
      const w = await prisma.wallet.findUnique({ where: { userId: request.userId } });
      return res.json({ duplicate: true, status: 'FAILED', refunded: Boolean(request.refundedAt),
        refundAmountBwp: num(request.refundAmountBwp) ?? 0,
        request: publicPaymentRequest(request), balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Withdrawal already failed. No additional refund was made.' });
    }
    const deducted = current === 'PROCESSING';
    const gate = lib.validateWithdrawalTransition({ from: request.status, to: 'FAILED',
      actorRole: req.admin.role, reason: body.reason, deducted });
    if (!gate.ok) return res.status(gate.httpStatus).json({ error: gate.error, status: current, message: gate.message });
    const amount = num(request.amountBwp);
    const refund = lib.failedWithdrawalRefund({ amount, deducted, alreadyRefunded: Boolean(request.refundedAt) });
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentRequest.updateMany({
        where: { id: request.id, status: { in: ['PENDING', 'PENDING_PROCESSING', 'PROCESSING'] } },
        data: { status: 'FAILED', failureReason: body.reason, failedAt: new Date(),
          processedByAdminId: req.admin.id, reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
          refundAmountBwp: refund.refundBwp,
          ...(refund.refundBwp > 0 ? { refundedAt: new Date() } : {}) } });
      if (!claimed.count) throw httpError(409, 'ALREADY_REVIEWED');
      let wallet = await tx.wallet.findUnique({ where: { userId: request.userId } });
      if (refund.refundBwp > 0) {
        wallet = await creditWallet(tx, request.userId, refund.refundBwp);
        await tx.transaction.create({ data: {
          userId: request.userId, type: 'WITHDRAWAL_REFUND', status: 'COMPLETED',
          amountBwp: refund.refundBwp, balanceAfterBwp: wallet.balanceBwp,
          reference: `${request.reference}-REFUND`,
          idempotencyKey: `withdrawal-refund:${request.id}`,
          narration: `Failed withdrawal refunded: ${body.reason}` } });
        if (request.transactionId) {
          await tx.transaction.update({ where: { id: request.transactionId },
            data: { status: 'FAILED' } });
        }
      }
      await tx.notification.create({ data: { userId: request.userId, title: 'Withdrawal failed',
        body: `BWP ${amount.toFixed(2)} withdrawal ${request.reference} FAILED: ${body.reason}. `
          + (refund.refundBwp > 0
            ? `BWP ${refund.refundBwp.toFixed(2)} has been refunded to your wallet.`
            : 'Nothing had been deducted, so no refund was due.') } });
      const updated = await tx.paymentRequest.findUnique({ where: { id: request.id } });
      return { request: updated, balanceBwp: num(wallet?.balanceBwp) ?? 0 };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'WITHDRAWAL_FAILED', 'PaymentRequest', request.id,
      { amountBwp: amount, reason: body.reason, refundAmountBwp: refund.refundBwp });
    return res.json({ status: 'FAILED', refunded: refund.refundBwp > 0,
      refundAmountBwp: refund.refundBwp,
      request: publicPaymentRequest(result.request), balanceBwp: result.balanceBwp,
      message: refund.refundBwp > 0
        ? 'Withdrawal failed and the deducted amount was refunded.'
        : 'Withdrawal failed. Nothing had been deducted, so no refund was due.' });
  }));

  router.post('/admin/withdrawals/:id/reject', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body, res);
    if (!body) return undefined;
    const prisma = getPrisma();
    const request = await findWithdrawal(req, res); if (!request) return undefined;
    const current = lib.normalizeWithdrawalStatus(request.status);
    if (current === 'REJECTED') {
      return res.json({ duplicate: true, status: 'REJECTED', request: publicPaymentRequest(request),
        deducted: false, message: 'Withdrawal already rejected. Nothing was deducted.' });
    }
    if (current === 'PROCESSING') {
      return res.status(422).json({ error: 'USE_FAIL_TO_REFUND', status: current,
        message: 'This withdrawal was already deducted. Mark it FAILED with a reason to refund the user.' });
    }
    const gate = lib.validateWithdrawalTransition({ from: request.status, to: 'REJECTED',
      actorRole: req.admin.role, reason: body.reason });
    if (!gate.ok) return res.status(gate.httpStatus).json({ error: gate.error, status: current, message: gate.message });
    const claimed = await prisma.paymentRequest.updateMany({
      where: { id: request.id, status: { in: ['PENDING', 'PENDING_PROCESSING'] } },
      data: { status: 'REJECTED', reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
        rejectionReason: body.reason } });
    if (!claimed.count) return res.status(409).json({ error: 'ALREADY_REVIEWED' });
    await notify(prisma, request.userId, 'Withdrawal not processed',
      `Your BWP ${num(request.amountBwp).toFixed(2)} withdrawal request ${request.reference} was rejected: ${body.reason}. `
      + 'Nothing was deducted.');
    await audit(prisma, 'ADMIN', req.admin.id, 'WITHDRAWAL_REJECTED', 'PaymentRequest', request.id,
      { amountBwp: num(request.amountBwp), reason: body.reason });
    const updated = await prisma.paymentRequest.findUnique({ where: { id: request.id } });
    return res.json({ status: 'REJECTED', deducted: false, request: publicPaymentRequest(updated),
      message: 'Withdrawal rejected. Nothing was deducted.' });
  }));

  // ---- admin loan workflow ----
  // PENDING_APPROVAL -> APPROVED_NOT_DISBURSED (approval reserves
  // company capital, credits NO wallet) -> DISBURSED (admin
  // confirmation, unique disbursement reference, single atomic wallet
  // credit, admin/date/amount recorded). REJECTED and ON_HOLD require
  // a reason; ON_HOLD can resume to PENDING_APPROVAL. Only SUPER_ADMIN
  // / FINANCE_ADMIN may change a status (RBAC + lib transition gate).
  router.get('/admin/loan-applications', requireAdmin(), asyncH(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const rawStatus = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const canonical = rawStatus ? lib.normalizeLoanStatus(rawStatus) : undefined;
    const status = canonical === 'PENDING_APPROVAL' ? { in: ['PENDING_APPROVAL', 'PENDING_REVIEW'] }
      : canonical === 'APPROVED_NOT_DISBURSED' ? { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] }
        : canonical || rawStatus;
    const createdAt = dateRange(req.query);
    const applications = await getPrisma().loanApplication.findMany({
      where: { ...(status ? { status } : {}), ...(createdAt ? { createdAt } : {}),
        ...(q ? { OR: [{ id: q }, { purpose: { contains: q, mode: 'insensitive' } },
          { disbursementReference: { contains: q, mode: 'insensitive' } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q } } },
          { user: { email: { contains: q, mode: 'insensitive' } } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true, email: true, status: true } },
        loan: true, transactionReferences: { orderBy: { submittedAt: 'desc' } } } });
    return res.json({ applications: applications.map(publicLoanApplication) });
  }));

  const LOAN_DB_STATUSES = {
    PENDING_APPROVAL: ['PENDING_APPROVAL', 'PENDING_REVIEW'],
    APPROVED_NOT_DISBURSED: ['APPROVED_NOT_DISBURSED', 'APPROVED'],
    ON_HOLD: ['ON_HOLD'], REJECTED: ['REJECTED', 'CANCELLED'], DISBURSED: ['DISBURSED'],
  };
  async function transitionLoan(req, res, target, { reason, note } = {}) {
    const prisma = getPrisma();
    const app = await prisma.loanApplication.findUnique({ where: { id: req.params.id } });
    if (!app) return res.status(404).json({ error: 'NOT_FOUND' });
    const gate = lib.validateLoanTransition({ from: app.status, to: target,
      actorRole: req.admin.role, reason: reason || note });
    if (!gate.ok) {
      return res.status(gate.httpStatus).json({ error: gate.error, status: gate.from,
        message: gate.message, allowed: gate.allowed });
    }
    const amount = num(app.amountBwp);
    const now = new Date();
    const data = { status: target, reviewedByAdminId: req.admin.id, reviewedAt: now,
      reviewNote: note || reason || app.reviewNote,
      feeCollectionStatus: 'NOT_COLLECTED' };
    if (target === 'APPROVED_NOT_DISBURSED') {
      Object.assign(data, { disbursementStatus: 'PENDING_DISBURSEMENT',
        approvedByAdminId: req.admin.id, approvedAt: now, reservedBwp: amount, statusReason: null });
    } else if (target === 'REJECTED') {
      Object.assign(data, { disbursementStatus: 'NOT_DISBURSED', statusReason: reason, reservedBwp: null });
    } else if (target === 'ON_HOLD') {
      Object.assign(data, { statusReason: reason, reservedBwp: null,
        disbursementStatus: gate.from === 'APPROVED_NOT_DISBURSED' ? 'NOT_DISBURSED' : app.disbursementStatus });
    } else if (target === 'PENDING_APPROVAL') {
      Object.assign(data, { statusReason: null, disbursementStatus: 'NOT_DISBURSED', reservedBwp: null });
    }
    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.loanApplication.updateMany({
          where: { id: app.id, status: { in: LOAN_DB_STATUSES[gate.from] } }, data });
        if (!claimed.count) throw httpError(409, 'ALREADY_REVIEWED');
        if (target === 'APPROVED_NOT_DISBURSED') {
          // Reservation is already counted in this position; a
          // negative available balance means insufficient capital and
          // the whole approval rolls back.
          const position = await fundingPosition(tx);
          if (position.availableBwp < 0) {
            throw httpError(422, 'INSUFFICIENT_COMPANY_FUNDS', {
              availableBwp: lib.roundMoney(position.availableBwp + amount), requiredBwp: amount });
          }
        }
        return tx.loanApplication.findUnique({ where: { id: app.id } });
      });
    } catch (e) {
      if (e && e.error === 'INSUFFICIENT_COMPANY_FUNDS') {
        return res.status(422).json({ error: e.error, availableBwp: e.availableBwp,
          requiredBwp: e.requiredBwp, credited: false,
          message: 'Insufficient available company capital to reserve for this loan. '
            + 'Set or add company capital first; nothing was approved or credited.' });
      }
      throw e;
    }
    const messages = {
      APPROVED_NOT_DISBURSED: ['Loan approved — disbursement pending',
        `Your BWP ${amount.toFixed(2)} loan was approved and capital reserved. Funds have NOT been credited yet; `
        + `total repayable is BWP ${num(app.totalRepayableBwp).toFixed(2)} including the displayed fee, which is not collected upfront.`],
      REJECTED: ['Loan application update',
        `Your loan application was rejected: ${reason}. No fee was collected and nothing was credited.`],
      ON_HOLD: ['Loan application on hold',
        `Your loan application is ON_HOLD: ${reason}. No fee was collected and nothing was credited.`],
      PENDING_APPROVAL: ['Loan application back under review',
        'Your loan application is PENDING_APPROVAL again. No fee was collected and nothing was credited.'],
    };
    const [title, body] = messages[target];
    await notify(prisma, app.userId, title, body);
    await audit(prisma, 'ADMIN', req.admin.id, `LOAN_${target}`, 'LoanApplication', app.id,
      { from: gate.from, to: target, amountBwp: amount, reason: reason || null,
        reservedBwp: target === 'APPROVED_NOT_DISBURSED' ? amount : null,
        feeCollectionStatus: 'NOT_COLLECTED', credited: false });
    const funding = target === 'APPROVED_NOT_DISBURSED' ? await fundingPosition(prisma) : undefined;
    return res.json({ application: publicLoanApplication(updated), status: target,
      disbursed: false, credited: false, feeCollected: false,
      ...(funding ? { funding: { ...funding, entries: undefined } } : {}),
      message: target === 'APPROVED_NOT_DISBURSED'
        ? 'Application approved and capital reserved. No funds have been credited; disbursement is a separate admin confirmation.'
        : `Loan application moved to ${target}. Nothing was credited and no fee was collected.` });
  }
  const reasonSchema = z.object({
    reason: z.string().trim().min(3).max(500),
    note: z.string().max(500).optional(),
  });
  router.post('/admin/loan-applications/:id/approve', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({ note: z.string().max(500).optional() }), req.body ?? {}, res);
    if (!body) return undefined;
    return transitionLoan(req, res, 'APPROVED_NOT_DISBURSED', { note: body.note });
  }));
  router.post('/admin/loan-applications/:id/reject', financeAdmin, asyncH(async (req, res) => {
    const body = parse(reasonSchema, req.body, res); if (!body) return undefined;
    return transitionLoan(req, res, 'REJECTED', body);
  }));
  router.post('/admin/loan-applications/:id/hold', financeAdmin, asyncH(async (req, res) => {
    const body = parse(reasonSchema, req.body, res); if (!body) return undefined;
    return transitionLoan(req, res, 'ON_HOLD', body);
  }));
  router.post('/admin/loan-applications/:id/resume', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({ note: z.string().max(500).optional() }), req.body ?? {}, res);
    if (!body) return undefined;
    return transitionLoan(req, res, 'PENDING_APPROVAL', { note: body.note });
  }));
  // Generic status change (DISBURSED must go through /disburse so the
  // credit, reference and loan record are created atomically).
  router.post('/admin/loan-applications/:id/status', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      status: z.string().trim().min(3).max(40),
      reason: z.string().trim().min(3).max(500).optional(),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const target = lib.normalizeLoanStatus(body.status);
    if (!target) return res.status(422).json({ error: 'UNKNOWN_LOAN_STATUS' });
    if (target === 'DISBURSED') {
      return res.status(422).json({ error: 'USE_DISBURSE_ENDPOINT',
        message: 'Use POST /admin/loan-applications/:id/disburse to confirm disbursement.' });
    }
    return transitionLoan(req, res, target, body);
  }));
  // Legacy review endpoint, extended with ON_HOLD.
  router.post('/admin/loan-applications/:id/review', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      decision: z.enum(['APPROVED', 'APPROVED_NOT_DISBURSED', 'REJECTED', 'ON_HOLD', 'PENDING_APPROVAL']),
      reason: z.string().trim().min(3).max(500).optional(),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const target = lib.normalizeLoanStatus(body.decision);
    return transitionLoan(req, res, target,
      { reason: body.reason || body.note, note: body.note });
  }));

  // Disburse: admin confirmation credits the wallet exactly once with
  // a unique disbursement reference; repeats return the original.
  router.post('/admin/loan-applications/:id/disburse', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      confirmDisbursed: z.literal(true),
      amount: z.number().positive().max(100000000).optional(),
      externalPaymentReference: z.string().trim().min(3).max(80).optional(),
      disbursementReference: z.string().trim().min(6).max(80).optional(),
      idempotencyKey: z.string().trim().min(4).max(120).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const app = await prisma.loanApplication.findUnique({
      where: { id: req.params.id }, include: { loan: true } });
    if (!app) return res.status(404).json({ error: 'NOT_FOUND' });
    const decision = lib.disbursementDecision({ status: app.status,
      disbursementStatus: app.disbursementStatus, amount: body.amount,
      principalBwp: num(app.amountBwp), alreadyDisbursed: Boolean(app.loan) });
    if (decision.duplicate) {
      const w = await prisma.wallet.findUnique({ where: { userId: app.userId } });
      return res.json({ duplicate: true, disbursed: true, credited: false,
        application: publicLoanApplication(app),
        disbursementReference: app.disbursementReference,
        disbursedByAdminId: app.disbursedByAdminId, disbursedAt: app.disbursedAt,
        disbursedAmountBwp: num(app.disbursedAmountBwp) ?? num(app.amountBwp),
        balanceBwp: num(w?.balanceBwp) ?? 0,
        message: 'Loan already disbursed once. No additional credit was made.' });
    }
    if (!decision.ok) {
      return res.status(decision.httpStatus).json({ error: decision.error,
        status: decision.status, credited: false, message: decision.message });
    }
    const reference = body.disbursementReference || lib.generateReference('ZAKA-DISB');
    if (body.disbursementReference) {
      const clash = await prisma.loanApplication.findUnique({
        where: { disbursementReference: reference } });
      if (clash && clash.id !== app.id) {
        return res.status(409).json({ error: 'DUPLICATE_DISBURSEMENT_REFERENCE',
          message: 'That disbursement reference is already used by another loan.' });
      }
    }
    const amount = decision.amountBwp;
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.loanApplication.updateMany({
        where: { id: app.id, status: { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] },
          disbursementStatus: { not: 'DISBURSED' } },
        data: { status: 'DISBURSED', disbursementStatus: 'DISBURSED',
          disbursementReference: reference,
          externalPaymentReference: body.externalPaymentReference || null,
          disbursedByAdminId: req.admin.id, disbursedAmountBwp: amount, disbursedAt: now,
          reservedBwp: null, feeCollectionStatus: 'NOT_COLLECTED' } });
      if (!claimed.count) throw httpError(409, 'ALREADY_DISBURSED');
      const position = await fundingPosition(tx);
      if (position.availableBwp < 0) throw httpError(422, 'INSUFFICIENT_COMPANY_FUNDS');
      const dueAt = new Date(now); dueAt.setMonth(dueAt.getMonth() + app.termMonths);
      const loan = await tx.loan.create({ data: { userId: app.userId, applicationId: app.id,
        principalBwp: app.amountBwp, feeBwp: app.feeBwp, totalRepayableBwp: app.totalRepayableBwp,
        outstandingBwp: app.totalRepayableBwp, termMonths: app.termMonths, dueAt, disbursedAt: now } });
      const wallet = await creditWallet(tx, app.userId, amount);
      await tx.transaction.create({ data: { userId: app.userId, type: 'LOAN_DISBURSEMENT',
        status: 'COMPLETED', amountBwp: amount, balanceAfterBwp: wallet.balanceBwp,
        reference, idempotencyKey: `loan-disburse:${app.id}`,
        narration: `Loan disbursement confirmed by admin ${req.admin.id} (reference ${reference}`
          + `${body.externalPaymentReference ? `, external ${body.externalPaymentReference}` : ''}). Fee not collected.` } });
      await tx.notification.create({ data: { userId: app.userId, title: 'Loan disbursed',
        body: `BWP ${amount.toFixed(2)} credited to your Zaka wallet. Disbursement reference ${reference}. `
          + `Total repayable BWP ${num(app.totalRepayableBwp).toFixed(2)} including the displayed fee.` } });
      const application = await tx.loanApplication.findUnique({ where: { id: app.id } });
      return { application, loan, balanceBwp: num(wallet.balanceBwp) };
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'LOAN_DISBURSED', 'LoanApplication', app.id,
      { amountBwp: amount, disbursementReference: reference,
        externalPaymentReference: body.externalPaymentReference || null, disbursedAt: now });
    return res.json({ application: publicLoanApplication(result.application),
      loan: { ...result.loan, principalBwp: num(result.loan.principalBwp),
        outstandingBwp: num(result.loan.outstandingBwp) },
      disbursed: true, credited: true, feeCollected: false,
      disbursementReference: reference, reference,
      disbursedByAdminId: req.admin.id, disbursedAt: now, disbursedAmountBwp: amount,
      balanceBwp: result.balanceBwp,
      message: 'Disbursement confirmed and credited once. The fee remains NOT_COLLECTED.' });
  }));

  // ---- admin transaction-reference review ----
  router.get('/admin/transaction-references', requireAdmin(), asyncH(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const createdAt = dateRange(req.query);
    const submissions = await getPrisma().transactionReferenceSubmission.findMany({
      where: { ...(status ? { status } : {}), ...(createdAt ? { submittedAt: createdAt } : {}),
        ...(q ? { OR: [{ transactionId: { contains: q.toUpperCase() } },
          { destinationNumber: { contains: q } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q } } },
          { user: { email: { contains: q, mode: 'insensitive' } } }] } : {}) },
      orderBy: { submittedAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true, email: true } } } });
    return res.json({ submissions: submissions.map(publicTxReference) });
  }));
  router.post('/admin/transaction-references/:id/review', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      decision: z.enum(['VERIFIED', 'REJECTED']),
      reason: z.string().trim().min(3).max(500).optional(),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const submission = await prisma.transactionReferenceSubmission.findUnique({
      where: { id: req.params.id } });
    if (!submission) return res.status(404).json({ error: 'NOT_FOUND' });
    if (body.decision === 'VERIFIED' && (submission.simulated || submission.isDemoDestination)) {
      return res.status(422).json({ error: 'DEMO_REFERENCE_CANNOT_BE_VERIFIED',
        status: submission.status, simulated: true,
        message: 'A reference submitted against the simulated demo destination 0000000000 '
          + 'is not a real payment and can never be verified. Nothing was credited and no fee was collected.' });
    }
    if (body.decision === 'REJECTED' && !(body.reason || body.note)) {
      return res.status(422).json({ error: 'REASON_REQUIRED',
        message: 'A reason is required to reject a transaction reference.' });
    }
    if (!['PENDING_REVIEW', 'SIMULATED'].includes(submission.status)) {
      return res.status(422).json({ error: 'ALREADY_REVIEWED', status: submission.status });
    }
    const claimed = await prisma.transactionReferenceSubmission.updateMany({
      where: { id: submission.id, status: submission.status },
      data: { status: body.decision, reviewedByAdminId: req.admin.id, reviewedAt: new Date(),
        reviewNote: body.reason || body.note || null } });
    if (!claimed.count) return res.status(409).json({ error: 'ALREADY_REVIEWED' });
    await notify(prisma, submission.userId, 'Transaction reference reviewed',
      `Transaction ID ${submission.transactionId} was marked ${body.decision}`
      + `${body.reason || body.note ? `: ${body.reason || body.note}` : ''}. `
      + 'This does not by itself credit your wallet or change your loan status.');
    await audit(prisma, 'ADMIN', req.admin.id, `TRANSACTION_REFERENCE_${body.decision}`,
      'TransactionReferenceSubmission', submission.id,
      { transactionId: submission.transactionId, amountBwp: num(submission.amountBwp),
        simulated: submission.simulated, reason: body.reason || body.note || null });
    const updated = await prisma.transactionReferenceSubmission.findUnique({
      where: { id: submission.id } });
    return res.json({ submission: publicTxReference(updated), status: body.decision,
      credited: false, feeCollected: false });
  }));

  // ---- admin company funding ----
  router.get('/admin/funding', requireAdmin(), asyncH(async (req, res) => {
    const funding = await fundingPosition(getPrisma());
    return res.json({ funding,
      note: 'Initial capital is admin-entered and unverified unless separately evidenced (default P0). '
        + 'Approval reserves capital; disbursement reduces available capital. Licensing status: not_verified.' });
  }));
  async function upsertFunding(prisma, data) {
    return prisma.companyFunding.upsert({ where: { id: 'company' },
      create: { id: 'company', ...data }, update: data });
  }
  router.post('/admin/funding/initial-capital', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      amount: z.number().min(0).max(999999999999),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const amount = lib.roundMoney(body.amount);
    const before = await fundingPosition(prisma);
    const funding = await prisma.$transaction(async (tx) => {
      await upsertFunding(tx, { initialCapitalBwp: amount, initialCapitalVerified: false,
        initialCapitalSetBy: req.admin.id, initialCapitalSetAt: new Date(), updatedBy: req.admin.id });
      await tx.fundingEntry.create({ data: { kind: 'INITIAL_CAPITAL_SET', amountBwp: amount,
        reference: lib.generateReference('ZAKA-FUND'), adminId: req.admin.id,
        note: body.note || `Initial capital set (was BWP ${before.initialCapitalBwp.toFixed(2)}); admin-entered, unverified` } });
      return fundingPosition(tx);
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'FUNDING_INITIAL_CAPITAL_SET', 'CompanyFunding', 'company',
      { amountBwp: amount, previousBwp: before.initialCapitalBwp, verified: false });
    return res.json({ funding, message: 'Initial capital recorded as admin-entered and unverified. '
      + 'It is not evidence of funds held and makes no licensing claim.' });
  }));
  router.post('/admin/funding/add-capital', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      amount: z.number().positive().max(999999999999),
      reference: z.string().trim().min(3).max(80).optional(),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const amount = lib.roundMoney(body.amount);
    const entry = await prisma.fundingEntry.create({ data: { kind: 'CAPITAL_ADDED',
      amountBwp: amount, reference: body.reference || lib.generateReference('ZAKA-FUND'),
      adminId: req.admin.id, note: body.note || null } });
    await audit(prisma, 'ADMIN', req.admin.id, 'FUNDING_CAPITAL_ADDED', 'FundingEntry', entry.id,
      { amountBwp: amount, reference: entry.reference });
    return res.status(201).json({ entry: { ...entry, amountBwp: num(entry.amountBwp) },
      funding: await fundingPosition(prisma) });
  }));
  router.post('/admin/funding/withdraw', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      amount: z.number().positive().max(999999999999),
      reason: z.string().trim().min(3).max(500),
      reference: z.string().trim().min(3).max(80).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const amount = lib.roundMoney(body.amount);
    let entry;
    try {
      entry = await prisma.$transaction(async (tx) => {
        const position = await fundingPosition(tx);
        const decision = lib.fundingWithdrawalDecision({ amount, availableBwp: position.availableBwp });
        if (!decision.ok) throw httpError(422, decision.error, { availableBwp: position.availableBwp });
        return tx.fundingEntry.create({ data: { kind: 'FUNDING_WITHDRAWAL',
          amountBwp: -amount, reference: body.reference || lib.generateReference('ZAKA-FUND'),
          adminId: req.admin.id, note: body.reason } });
      });
    } catch (e) {
      if (e && e.error === 'INSUFFICIENT_AVAILABLE_CAPITAL') {
        return res.status(422).json({ error: e.error, availableBwp: e.availableBwp,
          message: 'Funding withdrawal exceeds available capital. Reserved, disbursed and reserve amounts are not available.' });
      }
      throw e;
    }
    await audit(prisma, 'ADMIN', req.admin.id, 'FUNDING_WITHDRAWAL', 'FundingEntry', entry.id,
      { amountBwp: amount, reference: entry.reference, reason: body.reason });
    return res.status(201).json({ entry: { ...entry, amountBwp: num(entry.amountBwp) },
      funding: await fundingPosition(prisma) });
  }));
  router.put('/admin/funding/reserves', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      reserveBwp: z.number().min(0).max(999999999999),
      note: z.string().max(500).optional(),
    }), req.body, res); if (!body) return undefined;
    const prisma = getPrisma();
    const reserveBwp = lib.roundMoney(body.reserveBwp);
    const funding = await prisma.$transaction(async (tx) => {
      await upsertFunding(tx, { reserveBwp, updatedBy: req.admin.id });
      await tx.fundingEntry.create({ data: { kind: 'RESERVE_SET', amountBwp: reserveBwp,
        reference: lib.generateReference('ZAKA-FUND'), adminId: req.admin.id,
        note: body.note || 'Reserves updated' } });
      return fundingPosition(tx);
    });
    await audit(prisma, 'ADMIN', req.admin.id, 'FUNDING_RESERVES_SET', 'CompanyFunding', 'company',
      { reserveBwp });
    return res.json({ funding });
  }));

  // ---- admin configuration ----
  router.get('/admin/config', requireAdmin(), asyncH(async (req, res) => {
    return res.json(await publicConfig(getPrisma()));
  }));

  async function setConfig(prisma, req, key, value) {
    await prisma.appConfig.upsert({ where: { key },
      create: { key, value: String(value), updatedBy: req.admin.id },
      update: { value: String(value), updatedBy: req.admin.id } });
    await audit(prisma, 'ADMIN', req.admin.id, 'CONFIG_UPDATED', 'AppConfig', key, { value: String(value) });
  }

  router.put('/admin/config/loan-fee', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ loanFeePercent: z.number().min(0).max(100) }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    await setConfig(prisma, req, 'loan_fee_percent', body.loanFeePercent);
    return res.json({ ok: true, loanFeePercent: body.loanFeePercent,
      feeCollectionEnabled: false, feeCollectionStatus: 'NOT_COLLECTED',
      note: 'Display/calculation only for new applications. Fee collection remains disabled and unauthorised.' });
  }));

  router.put('/admin/config/wallet', financeAdmin, asyncH(async (req, res) => {
    const body = parse(z.object({
      minWithdrawalBwp: z.number().min(lib.ZAKA.minWithdrawalBwp).max(1000000).optional(),
      // null or 0 clears the maximum; otherwise it must cover the minimum.
      maxWithdrawalBwp: z.number().min(0).max(100000000).nullable().optional(),
    }).refine((b) => b.minWithdrawalBwp !== undefined || b.maxWithdrawalBwp !== undefined,
      { message: 'Provide minWithdrawalBwp and/or maxWithdrawalBwp.' }), req.body, res);
    if (!body) return undefined;
    const prisma = getPrisma();
    const min = body.minWithdrawalBwp ?? await getWithdrawalMin(prisma);
    if (body.maxWithdrawalBwp && body.maxWithdrawalBwp < min) {
      return res.status(422).json({ error: 'MAX_BELOW_MIN_WITHDRAWAL',
        message: 'Maximum withdrawal cannot be below the minimum withdrawal.' });
    }
    if (body.minWithdrawalBwp !== undefined) {
      await setConfig(prisma, req, 'min_withdrawal_bwp', body.minWithdrawalBwp);
    }
    if (body.maxWithdrawalBwp !== undefined) {
      await setConfig(prisma, req, 'max_withdrawal_bwp', body.maxWithdrawalBwp || 0);
    }
    return res.json({ ok: true, minWithdrawalBwp: await getWithdrawalMin(prisma),
      maxWithdrawalBwp: await getWithdrawalMax(prisma),
      note: 'Minimum withdrawal cannot be set below P200. A null maximum means no admin-configured maximum.' });
  }));

  router.put('/admin/config/promo', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({
      enabled: z.boolean().optional(),
      funded: z.boolean().optional(),
      amountBwp: z.number().min(0).max(100000).optional(),
    }).refine((b) => b.enabled !== undefined || b.funded !== undefined || b.amountBwp !== undefined,
      { message: 'Provide enabled, funded and/or amountBwp.' }), req.body, res); if (!body) return;
    const prisma = getPrisma();
    const current = await getPromo(prisma);
    const next = {
      enabled: body.enabled ?? current.enabled,
      funded: body.funded ?? current.funded,
      amountBwp: body.amountBwp ?? current.amountBwp,
    };
    const row = await prisma.promoConfig.upsert({ where: { id: 'joining-reward' },
      create: { id: 'joining-reward', ...next, updatedBy: req.admin.id },
      update: { ...next, updatedBy: req.admin.id } });
    await audit(prisma, 'ADMIN', req.admin.id, 'PROMO_CONFIG_UPDATED', 'PromoConfig', row.id, next);
    return res.json({ ok: true, joiningReward: {
      amountBwp: num(row.amountBwp), enabled: row.enabled, funded: row.funded,
      available: lib.joiningRewardEligible({ enabled: row.enabled, funded: row.funded, amountBwp: num(row.amountBwp) }),
    }, note: 'The joining reward is credited to new registrations only when enabled AND funded are both true.' });
  }));

  router.put('/admin/config/orange-money-receiving', requireAdmin('SUPER_ADMIN', 'FINANCE_ADMIN'), asyncH(async (req, res) => {
    const body = parse(z.object({ number: z.string().min(8).max(20) }), req.body, res); if (!body) return;
    const raw = body.number.replace(/[\s()-]/g, '');
    const number = raw === lib.ZAKA.defaultOrangeMoneyReceivingNumber
      ? lib.ZAKA.defaultOrangeMoneyReceivingNumber
      : lib.normalizeBotswanaPhone(body.number);
    if (!number) {
      return res.status(400).json({ error: 'INVALID_PHONE',
        message: 'Enter the 8 digits after +267, or 00000000 to restore the flagged test destination.' });
    }
    const prisma = getPrisma();
    await setConfig(prisma, req, 'orange_money_receiving_number', number);
    return res.json({ ok: true, orangeMoneyReceiving: lib.receivingDestination(number) });
  }));

  router.get('/admin/transactions', requireAdmin(), asyncH(async (req, res) => {
    const type = req.query.type ? String(req.query.type) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const q = String(req.query.q || '').trim();
    const createdAt = dateRange(req.query);
    const transactions = await getPrisma().transaction.findMany({
      where: { ...(type ? { type } : {}), ...(status ? { status } : {}),
        ...(createdAt ? { createdAt } : {}),
        ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
          { narration: { contains: q, mode: 'insensitive' } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q } } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300,
      include: { user: { select: { id: true, fullName: true, phone: true } } } });
    return res.json({ transactions: transactions.map((t) => ({
      ...t, amountBwp: num(t.amountBwp), balanceAfterBwp: num(t.balanceAfterBwp),
      category: lib.categoryForTxType(t.type) })),
      categories: lib.TRANSACTION_CATEGORIES,
      note: 'Completed ledger entries only; pending requests are under /admin/deposits and /admin/withdrawals.' });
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
    await notify(prisma, conv.userId, 'Support reply', 'Zaka support replied to your conversation.');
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

  // CSV export for admin review datasets. Every export is audit-logged.
  router.get('/admin/export/:dataset', requireAdmin(), asyncH(async (req, res) => {
    const prisma = getPrisma();
    const dataset = String(req.params.dataset).replace(/\.csv$/i, '');
    const q = String(req.query.q || '').trim();
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const createdAt = dateRange(req.query);
    let rows; let columns;
    if (dataset === 'loan-applications') {
      const canonical = status ? lib.normalizeLoanStatus(status) : undefined;
      const apps = await prisma.loanApplication.findMany({
        where: { ...(canonical ? { status: canonical === 'PENDING_APPROVAL'
            ? { in: ['PENDING_APPROVAL', 'PENDING_REVIEW'] }
            : canonical === 'APPROVED_NOT_DISBURSED'
              ? { in: ['APPROVED_NOT_DISBURSED', 'APPROVED'] } : canonical } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(q ? { OR: [{ purpose: { contains: q, mode: 'insensitive' } },
            { user: { fullName: { contains: q, mode: 'insensitive' } } },
            { user: { phone: { contains: q } } }] } : {}) },
        orderBy: { createdAt: 'desc' }, take: 5000,
        include: { user: { select: { fullName: true, phone: true, email: true } } } });
      columns = ['id', 'userName', 'userPhone', 'userEmail', 'amountBwp', 'feeBwp', 'feeCollectionStatus',
        'totalRepayableBwp', 'termMonths', 'purpose', 'status', 'statusReason',
        'approvedByAdminId', 'approvedAt', 'disbursementReference', 'disbursedByAdminId',
        'disbursedAmountBwp', 'disbursedAt', 'createdAt'];
      rows = apps.map((a) => ({ id: a.id, userName: a.user.fullName, userPhone: a.user.phone,
        userEmail: a.user.email, amountBwp: num(a.amountBwp), feeBwp: num(a.feeBwp),
        feeCollectionStatus: a.feeCollectionStatus, totalRepayableBwp: num(a.totalRepayableBwp),
        termMonths: a.termMonths, purpose: a.purpose,
        status: lib.normalizeLoanStatus(a.status, a.disbursementStatus),
        statusReason: a.statusReason, approvedByAdminId: a.approvedByAdminId,
        approvedAt: a.approvedAt, disbursementReference: a.disbursementReference,
        disbursedByAdminId: a.disbursedByAdminId, disbursedAmountBwp: num(a.disbursedAmountBwp),
        disbursedAt: a.disbursedAt, createdAt: a.createdAt }));
    } else if (dataset === 'transaction-references') {
      const subs = await prisma.transactionReferenceSubmission.findMany({
        where: { ...(status ? { status } : {}), ...(createdAt ? { submittedAt: createdAt } : {}),
          ...(q ? { OR: [{ transactionId: { contains: q.toUpperCase() } },
            { user: { fullName: { contains: q, mode: 'insensitive' } } },
            { user: { phone: { contains: q } } }] } : {}) },
        orderBy: { submittedAt: 'desc' }, take: 5000,
        include: { user: { select: { fullName: true, phone: true, email: true } } } });
      columns = ['id', 'userName', 'userPhone', 'loanApplicationId', 'transactionId', 'amountBwp',
        'destinationNumber', 'isDemoDestination', 'simulated', 'status', 'submittedAt',
        'reviewedByAdminId', 'reviewedAt', 'reviewNote'];
      rows = subs.map((x) => ({ id: x.id, userName: x.user.fullName, userPhone: x.user.phone,
        loanApplicationId: x.loanApplicationId, transactionId: x.transactionId,
        amountBwp: num(x.amountBwp), destinationNumber: x.destinationNumber,
        isDemoDestination: x.isDemoDestination, simulated: x.simulated, status: x.status,
        submittedAt: x.submittedAt, reviewedByAdminId: x.reviewedByAdminId,
        reviewedAt: x.reviewedAt, reviewNote: x.reviewNote }));
    } else if (dataset === 'wallets' || dataset === 'users') {
      const users = await prisma.user.findMany({
        where: q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q } }, { email: { contains: q, mode: 'insensitive' } }] } : {},
        orderBy: { createdAt: 'desc' }, take: 5000,
        include: { wallet: { select: { balanceBwp: true } } } });
      columns = ['id', 'fullName', 'phone', 'email', 'status', 'verificationStatus',
        'balanceBwp', 'createdAt'];
      rows = users.map((u) => ({ id: u.id, fullName: u.fullName, phone: u.phone, email: u.email,
        status: u.status, verificationStatus: u.verificationStatus,
        balanceBwp: num(u.wallet?.balanceBwp) ?? 0, createdAt: u.createdAt }));
    } else if (dataset === 'withdrawals' || dataset === 'deposits') {
      const kind = dataset === 'withdrawals' ? 'WITHDRAWAL' : 'DEPOSIT';
      const requests = await prisma.paymentRequest.findMany({
        where: { kind, ...(status ? { status: kind === 'WITHDRAWAL' && status === 'PENDING'
            ? { in: ['PENDING', 'PENDING_PROCESSING'] } : status } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(q ? { OR: [{ reference: { contains: q, mode: 'insensitive' } },
            { user: { fullName: { contains: q, mode: 'insensitive' } } },
            { user: { phone: { contains: q } } }] } : {}) },
        orderBy: { createdAt: 'desc' }, take: 5000,
        include: { user: { select: { fullName: true, phone: true } } } });
      columns = ['id', 'userName', 'userPhone', 'kind', 'status', 'amountBwp', 'reference',
        'confirmationReference', 'deductedAt', 'completedAt', 'failedAt', 'failureReason',
        'refundAmountBwp', 'refundedAt', 'rejectionReason', 'createdAt'];
      rows = requests.map((r) => ({ id: r.id, userName: r.user.fullName, userPhone: r.user.phone,
        kind: r.kind, status: r.kind === 'WITHDRAWAL'
          ? lib.normalizeWithdrawalStatus(r.status) : r.status,
        amountBwp: num(r.amountBwp), reference: r.reference,
        confirmationReference: r.confirmationReference, deductedAt: r.deductedAt,
        completedAt: r.completedAt, failedAt: r.failedAt, failureReason: r.failureReason,
        refundAmountBwp: num(r.refundAmountBwp), refundedAt: r.refundedAt,
        rejectionReason: r.rejectionReason, createdAt: r.createdAt }));
    } else if (dataset === 'funding') {
      const funding = await fundingPosition(prisma);
      columns = ['kind', 'amountBwp', 'reference', 'note', 'adminId', 'createdAt'];
      rows = funding.entries.map((e) => ({ kind: e.kind, amountBwp: e.amountBwp,
        reference: e.reference, note: e.note, adminId: e.adminId, createdAt: e.createdAt }));
    } else if (dataset === 'transactions') {
      const txs = await prisma.transaction.findMany({
        where: { ...(status ? { status } : {}), ...(createdAt ? { createdAt } : {}),
          ...(q ? { reference: { contains: q, mode: 'insensitive' } } : {}) },
        orderBy: { createdAt: 'desc' }, take: 5000,
        include: { user: { select: { fullName: true, phone: true } } } });
      columns = ['id', 'userName', 'userPhone', 'type', 'status', 'amountBwp',
        'balanceAfterBwp', 'reference', 'narration', 'createdAt'];
      rows = txs.map((t) => ({ id: t.id, userName: t.user.fullName, userPhone: t.user.phone,
        type: t.type, status: t.status, amountBwp: num(t.amountBwp),
        balanceAfterBwp: num(t.balanceAfterBwp), reference: t.reference,
        narration: t.narration, createdAt: t.createdAt }));
    } else if (dataset === 'audit-logs') {
      if (req.admin.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'FORBIDDEN',
          message: 'Only a Super Admin may export the audit log.' });
      }
      const logs = await prisma.auditLog.findMany({
        where: { ...(createdAt ? { createdAt } : {}),
          ...(q ? { OR: [{ action: { contains: q, mode: 'insensitive' } },
            { actorId: { contains: q } }] } : {}) },
        orderBy: { createdAt: 'desc' }, take: 5000 });
      columns = ['id', 'actorType', 'actorId', 'action', 'entityType', 'entityId', 'createdAt'];
      rows = logs;
    } else {
      return res.status(404).json({ error: 'UNKNOWN_DATASET',
        datasets: ['loan-applications', 'transaction-references', 'wallets', 'withdrawals',
          'deposits', 'funding', 'transactions', 'audit-logs'] });
    }
    await audit(prisma, 'ADMIN', req.admin.id, 'CSV_EXPORTED', 'Export', dataset,
      { rows: rows.length, q: q || null, status: status || null });
    return sendCsv(res, `zaka-${dataset}.csv`, rows, columns);
  }));

  router.get('/admin/audit-logs', requireAdmin('SUPER_ADMIN'), asyncH(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const action = req.query.action ? String(req.query.action) : undefined;
    const createdAt = dateRange(req.query);
    const logs = await getPrisma().auditLog.findMany({
      where: { ...(action ? { action } : {}), ...(createdAt ? { createdAt } : {}),
        ...(q ? { OR: [{ action: { contains: q, mode: 'insensitive' } },
          { actorId: { contains: q } }, { entityId: { contains: q } }] } : {}) },
      orderBy: { createdAt: 'desc' }, take: 500 });
    return res.json({ logs });
  }));

  return router;
}

module.exports = { createRouter };
