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
  var TX_CATEGORIES=['Welcome Bonus','Demo Deposits','Demo Withdrawals','Loan Fee Simulations','Loan Disbursement Simulations','Transfers','Rewards'];
  function round2(n){return Math.round((Number(n)||0)*100)/100;}
  function walletBreakdown(transactions){
    var out={welcomeBonus:0,deposits:0,withdrawals:0,loanFees:0,disbursements:0,transfers:0,rewards:0};
    (transactions||[]).forEach(function(t){if(/fail/i.test(t.status||''))return;var a=Math.abs(Number(t.amount)||0);
      if(t.category==='Welcome Bonus')out.welcomeBonus=round2(out.welcomeBonus+a);
      else if(t.category==='Demo Deposits')out.deposits=round2(out.deposits+a);
      else if(t.category==='Demo Withdrawals')out.withdrawals=round2(out.withdrawals+a);
      else if(t.category==='Loan Fee Simulations'||t.category==='Demo Payment')out.loanFees=round2(out.loanFees+a);
      else if(t.category==='Loan Disbursement Simulations')out.disbursements=round2(out.disbursements+a);
      else if(t.category==='Transfers')out.transfers=round2(out.transfers+a);
      else if(t.category==='Rewards')out.rewards=round2(out.rewards+a);});
    return out;}
  function validateWithdrawal(amount,balance,min){
    var a=Number(amount),m=min==null?200:Number(min);
    if(!Number.isFinite(a)||a<=0)return{ok:false,error:'Enter a valid demo withdrawal amount.'};
    if(a<m)return{ok:false,error:'Minimum demo withdrawal is '+formatBWP(m)+'.'};
    if(round2(a)>round2(balance))return{ok:false,error:'Amount exceeds your available DEMO BWP balance.'};
    return{ok:true,amount:round2(a)};}
  /* Pure demo-wallet journey mirror. Server is authority when deployed;
     localStorage sandbox can be edited by the device owner and is not secure. */
  function createDemoWallet(){return{balance:0,welcomeBonusGranted:false,transactions:[],seenKeys:{}};}
  function walletTx(w,key,type,category,amount,status){
    if(key&&w.seenKeys[key])return{duplicate:true,transaction:w.seenKeys[key],balance:w.balance};
    var t={id:reference('DEMO',key||undefined),type:type,category:category,amount:round2(amount),status:status||'Success',date:new Date().toISOString()};
    w.balance=round2(w.balance+Number(amount));w.transactions.unshift(t);if(key)w.seenKeys[key]=t;
    return{duplicate:false,transaction:t,balance:w.balance};}
  function grantWelcomeBonus(w,amount){
    if(w.welcomeBonusGranted)return{duplicate:true,balance:w.balance};
    w.welcomeBonusGranted=true;return walletTx(w,'welcome-bonus','Welcome Bonus','Welcome Bonus',amount==null?100:amount,'Success');}
  function demoDeposit(w,amount,key){
    var a=Number(amount);if(!Number.isFinite(a)||a<=0)return{ok:false,error:'Enter a valid demo deposit amount.'};
    return Object.assign({ok:true},walletTx(w,key,'Demo Deposit','Demo Deposits',round2(a),'Success'));}
  function payLoanFeeFromWallet(w,fee,key){
    var f=round2(fee);if(f<0)return{ok:false,error:'Invalid simulated fee.'};
    if(key&&w.seenKeys[key])return{ok:true,duplicate:true,transaction:w.seenKeys[key],balance:w.balance};
    if(f>w.balance)return{ok:false,error:'Insufficient DEMO BWP balance for the simulated loan fee.',shortfall:round2(f-w.balance)};
    return Object.assign({ok:true},walletTx(w,key,'Loan Fee Simulation','Loan Fee Simulations',-f,'Success'));}
  function demoWithdraw(w,amount,key,min){
    if(key&&w.seenKeys[key])return{ok:true,duplicate:true,transaction:w.seenKeys[key],balance:w.balance};
    var v=validateWithdrawal(amount,w.balance,min);if(!v.ok)return v;
    return Object.assign({ok:true},walletTx(w,key,'Demo Withdrawal','Demo Withdrawals',-v.amount,'Demo Withdrawal Completed'));}
  return { feeBreakdown, mask, maskPhone, reference, isValidPin, pinHashFormat, parsePinHash, isBotswanaPhone, normalisePhone, transferOutcome, formatBWP, savingsProjection, TX_CATEGORIES, walletBreakdown, validateWithdrawal, createDemoWallet, grantWelcomeBonus, demoDeposit, payLoanFeeFromWallet, demoWithdraw };
});
