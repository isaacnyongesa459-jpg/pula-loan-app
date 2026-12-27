/* Pula Finance — SANDBOX / TEST MODE pure logic. Simulated money only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PulaLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function feeBreakdown(amount, feePercent) {
    var a = Math.max(0, Number(amount) || 0);
    var pct = feePercent == null ? 20 : Math.max(0, Number(feePercent) || 0);
    var fee = Math.round(a * pct) / 100; // a*pct/100 rounded to 2dp
    fee = Math.round(fee * 100) / 100;
    return { amount: a, feePercent: pct, fee: fee, net: Math.round((a - fee) * 100) / 100, totalRepayable: a };
  }
  function mask(value, visible) {
    var s = String(value == null ? '' : value).replace(/\s+/g, '');
    var v = visible == null ? 3 : visible;
    if (!s) return '—';
    if (s.length <= v) return '•'.repeat(s.length);
    return '•'.repeat(Math.max(3, s.length - v)) + s.slice(-v);
  }
  function maskPhone(p) { var s=String(p||''); return s.length>6 ? s.slice(0,4)+' ••• '+s.slice(-3) : mask(s,3); }
  function reference(prefix, seed) {
    var base = seed != null ? String(seed) : (Date.now().toString(36) + Math.random().toString(36).slice(2,8));
    return (prefix || 'PF') + '-' + base.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,12);
  }
  function isValidPin(pin) { return /^\d{4}$/.test(String(pin||'')); }
  function pinHashFormat(hash, salt) { return 'sha256$' + salt + '$' + hash; }
  function parsePinHash(stored) {
    var p = String(stored||'').split('$');
    return p.length===3 && p[0]==='sha256' ? { algo:p[0], salt:p[1], hash:p[2] } : null;
  }
  function isBotswanaPhone(p) { return /^(\+267)?[27]\d{7}$/.test(String(p||'').replace(/[\s-]/g,'')); }
  function normalisePhone(p) { var s=String(p||'').replace(/[\s-]/g,''); return s.startsWith('+267')?s:'+267'+s.replace(/^267/,''); }
  function transferOutcome(amount, balance) {
    var a=Number(amount)||0;
    if (a<=0) return 'failed';
    if (a > (Number(balance)||0)) return 'failed';
    if (a > 5000) return 'pending';
    return 'success';
  }
  function formatBWP(n) { return 'BWP ' + (Number(n)||0).toLocaleString('en-BW',{minimumFractionDigits:2,maximumFractionDigits:2}); }
  function savingsProjection(principal, monthly, months, annualRatePct) {
    var bal=Number(principal)||0, m=Number(monthly)||0, r=(Number(annualRatePct)||0)/100/12;
    for (var i=0;i<(Number(months)||0);i++) bal = bal*(1+r)+m;
    var contributed=(Number(principal)||0)+m*(Number(months)||0);
    return { projected: Math.round(bal*100)/100, contributed: contributed, growth: Math.round((bal-contributed)*100)/100 };
  }
  return { feeBreakdown, mask, maskPhone, reference, isValidPin, pinHashFormat, parsePinHash, isBotswanaPhone, normalisePhone, transferOutcome, formatBWP, savingsProjection };
});
