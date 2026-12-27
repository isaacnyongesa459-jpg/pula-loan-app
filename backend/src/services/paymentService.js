'use strict';
/**
 * PaymentService abstraction for Pula Finance.
 *
 * Money in/out of Pula Finance is manual-verification based:
 *  - Deposits: the user pays the admin-configured Orange Money receiving
 *    number and submits a deposit request. It stays PENDING_VERIFICATION
 *    and credits nothing until an admin verifies receipt of real funds.
 *  - Withdrawals: requests stay PENDING_PROCESSING; an admin processes
 *    the payout externally and the wallet deduction happens atomically
 *    at processing time.
 *
 * There is no live Orange Money / bank API integration in this codebase.
 * A real provider may only be used when merchant credentials are present
 * in server environment variables (never in code or the frontend), and
 * only after the operator holds the required licences/partnerships.
 * Without merchant credentials this service refuses a real provider and
 * every external send returns PROVIDER_NOT_CONFIGURED — never a success.
 */
const { generateReference, normalizeBotswanaPhone, receivingDestination } = require('../lib');

/** Merchant credentials must come from server env vars only. */
function merchantCredentialsConfigured(env = process.env) {
  return Boolean(env.ORANGE_MONEY_MERCHANT_ID && env.ORANGE_MONEY_API_KEY);
}

class ManualVerificationProvider {
  constructor() {
    this.name = 'manual-verification';
    this.isReal = false; // no external payment network is contacted
    this.externalPaymentsConfigured = false;
  }

  /** External sends cannot succeed without a configured real provider. */
  async send({ recipientPhone, reference } = {}) {
    return {
      ok: false,
      status: 'PROVIDER_NOT_CONFIGURED',
      reason: 'PROVIDER_NOT_CONFIGURED',
      provider: this.name,
      reference: reference || generateReference('ZAKA-OM'),
      recipientPhone: normalizeBotswanaPhone(recipientPhone || '') || null,
      message: 'External Orange Money sending is not configured. No money was sent and nothing was deducted.',
    };
  }

  /** A top-up is a deposit request: pending verification, never credited. */
  async topUp({ reference } = {}) {
    return {
      ok: false,
      status: 'PENDING_VERIFICATION',
      reason: 'MANUAL_VERIFICATION_REQUIRED',
      provider: this.name,
      reference: reference || generateReference('ZAKA-DEP'),
      message: 'Submit a deposit request after paying the configured receiving number. '
        + 'Your wallet is credited only after an admin verifies receipt.',
    };
  }
}

class PaymentService {
  /**
   * @param provider  defaults to manual verification.
   * @param options.credentialsConfigured  required true for a real
   *   (external-network) provider; defaults to checking server env vars.
   */
  constructor(provider = new ManualVerificationProvider(), options = {}) {
    const credentialsConfigured = options.credentialsConfigured !== undefined
      ? Boolean(options.credentialsConfigured)
      : merchantCredentialsConfigured(options.env || process.env);
    if (provider && provider.isReal === true && !credentialsConfigured) {
      throw Object.assign(
        new Error('PROVIDER_CREDENTIALS_REQUIRED: a real payment provider requires merchant '
          + 'credentials in server environment variables (ORANGE_MONEY_MERCHANT_ID, ORANGE_MONEY_API_KEY).'),
        { code: 'PROVIDER_CREDENTIALS_REQUIRED' });
    }
    this.provider = provider;
    this.credentialsConfigured = credentialsConfigured;
  }

  send(args) { return this.provider.send(args); }
  topUp(args) { return this.provider.topUp(args); }

  /** Deposit instructions for the admin-configured receiving number. */
  depositInstructions(receivingNumber) {
    return {
      method: 'ORANGE_MONEY_MANUAL_VERIFICATION',
      receiving: receivingDestination(receivingNumber),
      crediting: 'PENDING_VERIFICATION_UNTIL_ADMIN_VERIFIES',
    };
  }

  describe() {
    return {
      provider: this.provider.name,
      externalPaymentsConfigured: this.provider.isReal === true && this.credentialsConfigured,
      merchantCredentialsConfigured: this.credentialsConfigured,
      depositCrediting: 'manual_admin_verification_only',
      withdrawalProcessing: 'manual_admin_processing_only',
      feeCollectionEnabled: false,
    };
  }
}

module.exports = { PaymentService, ManualVerificationProvider, merchantCredentialsConfigured };
