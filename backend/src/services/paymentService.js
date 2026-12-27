'use strict';
/**
 * PaymentService abstraction — SANDBOX ONLY.
 *
 * A provider must implement:
 *   async send({ amount, recipientPhone, reference, narration })
 *     -> { ok, status, reason, reference, provider, simulated }
 *   async topUp({ amount, phone, reference }) -> same shape
 *
 * SimulatedOrangeMoneyProvider is the ONLY provider in this codebase.
 * It does not contact Orange Money, any bank, or any real network, and
 * no real money moves. A future real provider may only be added after
 * the operator holds the required Botswana licences/partnerships
 * (e.g. Bank of Botswana / NBFIRA authorisation and a signed Orange
 * Money merchant/API agreement), with credentials in server env vars.
 */
const { decideSimulatedPayment, generateReference, normalizeBotswanaPhone } = require('../lib');

class SimulatedOrangeMoneyProvider {
  constructor() {
    this.name = 'simulated-orange-money';
    this.mode = 'sandbox';
    this.simulated = true;
  }

  async send({ amount, recipientPhone, balance, reference } = {}) {
    const decision = decideSimulatedPayment({ amount, balance, recipientPhone });
    return {
      ...decision,
      provider: this.name,
      reference: reference || generateReference('SIM-OM'),
      recipientPhone: normalizeBotswanaPhone(recipientPhone || '') || null,
      message: decision.ok
        ? 'Simulated Orange Money transfer succeeded. No real money moved.'
        : `Simulated transfer failed (${decision.reason}). No real money moved.`,
    };
  }

  async topUp({ amount, phone, reference } = {}) {
    const decision = decideSimulatedPayment({ amount, recipientPhone: phone });
    return {
      ...decision,
      provider: this.name,
      reference: reference || generateReference('SIM-TOPUP'),
      message: decision.ok
        ? 'Simulated top-up succeeded. No real money moved.'
        : `Simulated top-up failed (${decision.reason}). No real money moved.`,
    };
  }
}

class PaymentService {
  constructor(provider = new SimulatedOrangeMoneyProvider()) {
    if (!provider || provider.simulated !== true) {
      // Hard guard: this sandbox build refuses non-simulated providers.
      throw new Error('Sandbox build: only a simulated payment provider may be used.');
    }
    this.provider = provider;
  }
  send(args) { return this.provider.send(args); }
  topUp(args) { return this.provider.topUp(args); }
  describe() { return { provider: this.provider.name, mode: 'sandbox', simulated: true, realPayments: false }; }
}

module.exports = { PaymentService, SimulatedOrangeMoneyProvider };
