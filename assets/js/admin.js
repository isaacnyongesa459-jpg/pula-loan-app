'use strict';
/* Zaka Admin — Your Money. Your Opportunities.
   Local admin for this device until server role-based admin authentication
   is deployed. Loan workflow: PENDING_APPROVAL -> APPROVED_NOT_DISBURSED
   (approval reserves company capital, credits NO wallet) -> DISBURSED
   (admin confirmation, unique disbursement reference, single wallet
   credit); REJECTED / ON_HOLD require a reason. Withdrawals: PENDING ->
   PROCESSING (deducted) -> COMPLETED (confirmation reference required)
   or FAILED (deducted amount refunded). Deposits stay Pending
   Verification until verified. The fee is shown, never collected.
   Company funding is admin-entered (initial capital defaults to P0, an
   unverified placeholder); licensing status is not verified.
   Helpers from logic.js are used defensively (typeof checks): this file
   implements the workflow/funding logic itself so it works whether or
   not the parallel customer-app update has landed. */
const L = window.ZakaLogic;
const KEY = 'zaka_v1';
const LEGACY_KEYS = ['pula_sandbox_v1']; // read once, for continuity, then removed
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
let entered = sessionStorage.getItem('zaka_admin') === '1', selectedLoan = null;
let appQuery = '', appStatusFilter = '', txRefQuery = '', txRefStatusFilter = '';

const LOAN_LABELS = {PENDING_APPROVAL:'Pending Approval', APPROVED_NOT_DISBURSED:'Approved — Not Disbursed',
  DISBURSED:'Disbursed', REJECTED:'Rejected', ON_HOLD:'On Hold'};
const WITHDRAWAL_LABELS = {PENDING:'Pending', PROCESSING:'Processing', COMPLETED:'Completed',
  FAILED:'Failed', REJECTED:'Rejected'};
/* Map any current/legacy/parallel-frontend loan status onto the
   canonical workflow codes, without depending on logic.js names. */
function canonicalLoanStatus(l){
  const raw = String((l && l.status) || '').trim();
  const code = raw.toUpperCase().replace(/[\s-]+/g,'_').replace(/—/g,'_').replace(/__+/g,'_');
  if (typeof L.normalizeLoanStatus === 'function'){
    try { const v = L.normalizeLoanStatus(raw, l && l.disbursementStatus);
      if (v && LOAN_LABELS[v]) return v; } catch { /* fall through to local mapping */ }
  }
  if (LOAN_LABELS[code]) return code;
  if (/disbursed/i.test(raw) && !/not/i.test(raw)) return 'DISBURSED';
  if (/approved/i.test(raw))
    return (l && (l.disbursedAt || l.disbursementStatus === 'DISBURSED')) ? 'DISBURSED' : 'APPROVED_NOT_DISBURSED';
  if (/reject|cancel/i.test(raw)) return 'REJECTED';
  if (/hold/i.test(raw)) return 'ON_HOLD';
  return 'PENDING_APPROVAL'; // Submitted / Under Review / Pending Review / unknown
}
function canonicalWithdrawalStatus(t){
  const raw = String((t && t.status) || '').trim();
  const code = raw.toUpperCase().replace(/[\s-]+/g,'_');
  if (typeof L.normalizeWithdrawalStatus === 'function'){
    try { const v = L.normalizeWithdrawalStatus(raw);
      if (v && WITHDRAWAL_LABELS[v]) return v; } catch { /* local mapping below */ }
  }
  if (WITHDRAWAL_LABELS[code]) return code;
  if (/processing/i.test(raw) && !/pending/i.test(raw)) return 'PROCESSING';
  if (/complet/i.test(raw)) return 'COMPLETED';
  if (/fail/i.test(raw)) return 'FAILED';
  if (/reject/i.test(raw)) return 'REJECTED';
  return 'PENDING'; // Pending / Pending Processing
}
const isDemoDestination = n => {
  if (typeof L.isDemoDestination === 'function'){ try { return !!L.isDemoDestination(n); } catch { /* local */ } }
  const d = String(n ?? '').replace(/\D/g,'');
  return d === '' || d === '00000000' || d === '0000000000';
};
const validTxId = id => {
  if (typeof L.validateTransactionId === 'function'){
    try { const v = L.validateTransactionId(id);
      if (v && typeof v.ok === 'boolean') return v.ok; } catch { /* local */ }
  }
  const s = String(id ?? '').trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{5,63}$/.test(s) && /\d/.test(s);
};

function defaults(){return {id:null,user:null,goals:[],accounts:[],favourites:[],settings:{theme:'light'},permissionsSeen:false,wallet:0,loanBalance:0,savings:0,transactions:[],loans:[],
  notifications:[],support:[],dataRequests:[],transactionReferences:[],config:{...L.DEFAULT_CONFIG},suspended:false,
  rewards:{code:'',points:0,history:[],invited:0}};}
function normaliseFunding(config){
  const existing = (config && typeof config.companyFunding === 'object' && config.companyFunding) || {};
  const funding = {
    initialCapital: round2(existing.initialCapital ?? existing.initialCapitalBwp ??
      config.initialCapital ?? config.companyCapital ?? 0),
    initialCapitalVerified: false, // admin-entered placeholder, never auto-verified
    initialCapitalSetBy: existing.initialCapitalSetBy || null,
    initialCapitalSetAt: existing.initialCapitalSetAt || null,
    reserve: round2(existing.reserve ?? existing.reserveBwp ?? config.companyReserve ?? 0),
    entries: Array.isArray(existing.entries) ? existing.entries
      : (Array.isArray(config.fundingEntries) ? config.fundingEntries : []),
  };
  config.companyFunding = funding;
  if (!Array.isArray(config.auditLog)) config.auditLog = [];
  if (config.withdrawalMax === undefined) config.withdrawalMax = config.maxWithdrawal ?? null;
  return config;
}
function normaliseState(x){
  const d=defaults(),out=Object.assign(d,x||{});
  out.config=normaliseFunding(Object.assign({},L.DEFAULT_CONFIG,(x&&x.config)||{}));
  if(x&&x.config&&x.config.promoAmount==null&&x.config.welcomeBonus!=null)
    out.config.promoAmount=Number(x.config.welcomeBonus)||100;
  if(!out.config.orangeReceivingNumber)out.config.orangeReceivingNumber='00000000';
  out.config.promoEnabled=out.config.promoEnabled===true;
  for(const k of['transactions','loans','notifications','support','dataRequests','goals','transactionReferences'])
    if(!Array.isArray(out[k]))out[k]=[];
  if(!out.rewards||typeof out.rewards!=='object')out.rewards=d.rewards;
  out.transactions.forEach(t=>{
    const c=String(t.category||'');
    if(/deposit/i.test(c))t.category='Deposits';
    else if(/withdrawal/i.test(c))t.category='Withdrawals';
    else if(/fee|payment/i.test(c)&&!/disbursement|repayment/i.test(t.type||''))t.category='Loan Fees';
    else if(/disbursement|repayment/i.test(c)||/disbursement|repayment/i.test(t.type||''))t.category='Loans';
    else if(/welcome|bonus/i.test(c))t.category='Joining Reward';
    if(t.category==='Withdrawals'){
      t.status=canonicalWithdrawalStatus(t); t.statusLabel=WITHDRAWAL_LABELS[t.status];
    } else {
      if(/withdrawal completed/i.test(t.status||''))t.status='Completed';
      if(t.status==='Pending')t.status='Pending Verification';
    }});
  out.loans.forEach(l=>{
    // Preserve every workflow/reference field (transactionId,
    // disbursementReference, reasons, admin/date/amount records).
    l.status=canonicalLoanStatus(l); l.statusLabel=LOAN_LABELS[l.status];
  });
  return out;
}
/* Multi-account store shared with the customer app: each person who
   registers on this device has an isolated account. Admin selects which
   account to manage; config (incl. company funding + audit log) is
   global. No default/seeded account. */
let DB=null, selectedAccountId=sessionStorage.getItem('zaka_admin_account')||null;
function normaliseStore(parsed){
  if(parsed&&Array.isArray(parsed.accounts)){
    const store=L.createAccountStore(parsed.config,parsed.settings);
    store.config=normaliseFunding(store.config);
    store.accounts=parsed.accounts.filter(a=>a&&a.user).map(a=>normaliseState(a));
    store.accounts.forEach(a=>{if(!a.id)a.id=L.reference('ZK-ACC');a.user.id=a.id;a.config=store.config;});
    store.session=parsed.session&&store.accounts.some(a=>a.id===parsed.session.accountId)
      ?{accountId:parsed.session.accountId,locked:parsed.session.locked===true}:null;
    return store;
  }
  const single=normaliseState(parsed||{});
  const store=L.createAccountStore(single.config,single.settings);
  store.config=normaliseFunding(store.config);
  if(single.user){single.id=single.id||L.reference('ZK-ACC');single.user.id=single.id;
    single.config=store.config;store.accounts=[single];}
  store.session=null;
  return store;
}
function loadStore(){
  try{
    let raw=localStorage.getItem(KEY);
    if(raw==null){
      const legacyKey=LEGACY_KEYS.find(k=>localStorage.getItem(k)!=null);
      const legacy=legacyKey?localStorage.getItem(legacyKey):null;
      if(legacy!=null){
        const store=normaliseStore(JSON.parse(legacy));
        localStorage.setItem(KEY,JSON.stringify(store));
        LEGACY_KEYS.forEach(k=>localStorage.removeItem(k));
        return store;
      }
      const fresh=L.createAccountStore(); fresh.config=normaliseFunding(fresh.config); return fresh;
    }
    return normaliseStore(JSON.parse(raw));
  }catch{const fresh=L.createAccountStore(); fresh.config=normaliseFunding(fresh.config); return fresh;}
}
function load(){DB=loadStore();
  let a=DB.accounts.find(x=>x.id===selectedAccountId)||DB.accounts[0]||null;
  if(a){selectedAccountId=a.id;a.config=DB.config;return a;}
  const g=defaults();g.config=DB.config;return g;}
let S = load();
const save = () => {
  if(S&&S.id&&S.user){const i=DB.accounts.findIndex(a=>a.id===S.id);
    if(i>=0)DB.accounts[i]=S;else DB.accounts.push(S);}
  if(S)DB.config=S.config;
  localStorage.setItem(KEY, JSON.stringify(DB));
};
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3400);}
function pill(s){const label=LOAN_LABELS[s]||WITHDRAWAL_LABELS[s]||s;
  const c=/approved|verified|completed|credited|active|disbursed/i.test(label)?'ok'
    :/reject|fail|suspend/i.test(label)?'bad':/pending|review|submitted|hold|processing/i.test(label)?'warn':'';
  return `<span class="pill ${c}">${esc(label)}</span>`;}
function notifyAccount(account,t,b){if(!account)return;
  if(!Array.isArray(account.notifications))account.notifications=[];
  account.notifications.unshift({id:L.reference('ZK-N'),title:t,body:b,read:false,date:new Date().toISOString()});}
function notify(t,b){notifyAccount(S,t,b);}
function auditAdmin(action,entity,detail){
  const log=S.config.auditLog||(S.config.auditLog=[]);
  log.unshift({id:L.reference('ZK-AUD'),actor:'local-admin',action,entity:String(entity||''),
    detail:detail||'',date:new Date().toISOString()});
  S.config.auditLog=log.slice(0,500);
}
const fmtDate=d=>{const x=new Date(d);return Number.isNaN(x.getTime())?'—':x.toLocaleString();};
const sectionHead=(title,sub)=>`<h2>${esc(title)}</h2>${sub?`<p class="muted small">${esc(sub)}</p>`:''}`;
function walletAdapter(){return {get balance(){return S.wallet;},set balance(v){S.wallet=v;},
  joiningRewardGranted:!!S.user?.joiningRewardGranted,transactions:S.transactions,seenKeys:{}};}
const loanAmount=l=>round2(l.amount??l.amountBwp??l.principal??l.principalBwp??0);
const allLoans=()=>DB.accounts.flatMap(a=>(a.loans||[]).map((l,i)=>({account:a,loan:l,index:i})));
const allTx=()=>DB.accounts.flatMap(a=>(a.transactions||[]).map(t=>({account:a,tx:t})));
const isDoneTx=t=>/verified|completed|credited/i.test(String(t.status||''));
function totalReceived(account){
  return round2((account.transactions||[]).filter(t=>isDoneTx(t)&&Number(t.amount)>0)
    .reduce((a,t)=>a+Number(t.amount),0));
}
/* Company funding position across every account on this device.
   Approval reserves capital (allocated); disbursement spends it;
   repayments return cash. Available = capital + repayments
   - allocated - disbursed - reserves. */
function fundingPosition(){
  const funding=S.config.companyFunding||{initialCapital:0,reserve:0,entries:[]};
  const entries=funding.entries||[];
  const capitalAdded=round2(entries.filter(e=>e.kind==='CAPITAL_ADDED')
    .reduce((a,e)=>a+(Number(e.amount)||0),0));
  const fundingWithdrawals=round2(entries.filter(e=>e.kind==='FUNDING_WITHDRAWAL')
    .reduce((a,e)=>a+Math.abs(Number(e.amount)||0),0));
  const totalCapital=round2((Number(funding.initialCapital)||0)+capitalAdded-fundingWithdrawals);
  const loans=allLoans().map(x=>x.loan);
  const sumStatus=st=>round2(loans.filter(l=>canonicalLoanStatus(l)===st)
    .reduce((a,l)=>a+loanAmount(l),0));
  const allocated=sumStatus('APPROVED_NOT_DISBURSED'), disbursed=sumStatus('DISBURSED');
  const pendingApproval=sumStatus('PENDING_APPROVAL'), onHold=sumStatus('ON_HOLD');
  const repayments=round2(allTx().filter(({tx})=>tx.category==='Loans'&&/repayment/i.test(tx.type||'')&&isDoneTx(tx))
    .reduce((a,{tx})=>a+Math.abs(Number(tx.amount)||0),0));
  const disbursedTotalRepayable=round2(loans.filter(l=>canonicalLoanStatus(l)==='DISBURSED')
    .reduce((a,l)=>a+(Number(l.totalRepayable??l.totalRepayableBwp)||loanAmount(l)),0));
  const outstanding=Math.max(0,round2(disbursedTotalRepayable-repayments));
  const pendingWithdrawals=round2(allTx()
    .filter(({tx})=>tx.category==='Withdrawals'&&['PENDING','PROCESSING'].includes(canonicalWithdrawalStatus(tx)))
    .reduce((a,{tx})=>a+Math.abs(Number(tx.amount)||0),0));
  const reserves=round2(funding.reserve);
  const available=round2(totalCapital+repayments-allocated-disbursed-reserves);
  return {initialCapital:round2(funding.initialCapital),initialCapitalVerified:false,
    capitalAdded,fundingWithdrawals,totalCapital,available,allocated,reserved:allocated,
    approved:round2(allocated+disbursed),disbursed,outstanding,repayments,
    pendingApproval,onHold,pending:round2(pendingApproval+onHold),pendingWithdrawals,
    reserves,entries};
}
/* Transaction references from wherever the customer app stored them:
   dedicated arrays, or a transactionId field on a loan application. */
function collectTxRefs(){
  const out=[];
  DB.accounts.forEach(account=>{
    const arrays=['transactionReferences','transactionReferenceSubmissions','paymentReferences'];
    arrays.forEach(key=>{(account[key]||[]).forEach((r,i)=>out.push({account,ref:r,source:key,index:i,
      transactionId:r.transactionId||r.txId||r.reference||'',amount:r.amount??r.amountBwp,
      destination:r.destinationNumber||r.destination||r.paidTo||'',
      status:r.status||(r.simulated?'SIMULATED':'PENDING_REVIEW'),
      date:r.submittedAt||r.date||r.createdAt,loanId:r.loanApplicationId||r.loanId||null}));});
    (account.loans||[]).forEach((l,i)=>{
      const txId=l.transactionId||l.paymentTransactionId||l.txId;
      if(txId&&!out.some(x=>x.transactionId===txId))
        out.push({account,ref:l,source:'loan',index:i,transactionId:txId,
          amount:l.transactionAmount??l.fee??loanAmount(l),
          destination:l.transactionDestination||l.paidTo||'',
          status:l.transactionReferenceStatus||(isDemoDestination(l.transactionDestination)?'SIMULATED':'PENDING_REVIEW'),
          date:l.transactionDate||l.date,loanId:l.id});
    });
  });
  return out;
}
function csvEscape(v){const s=v==null?'':String(v);
  return /[",\n\r]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}
function downloadCsv(filename,rows,columns){
  const lines=[columns.join(',')].concat(rows.map(r=>columns.map(c=>csvEscape(r[c])).join(',')));
  const blob=new Blob([lines.join('\n')+'\n'],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function exportCsv(dataset){
  auditAdmin('CSV_EXPORTED',dataset,'');
  let rows=[],columns=[];
  if(dataset==='loan-applications'){
    columns=['id','user','phone','amountBwp','feeBwp','feeCollectionStatus','totalRepayableBwp','purpose','status','statusReason','approvedAt','disbursementReference','disbursedByAdmin','disbursedAmountBwp','disbursedAt','date'];
    rows=allLoans().map(({account,loan:l})=>({id:l.id,user:account.user.name,phone:account.user.phone,
      amountBwp:loanAmount(l),feeBwp:l.fee??'',feeCollectionStatus:'NOT_COLLECTED',
      totalRepayableBwp:l.totalRepayable??'',purpose:l.purpose||'',status:canonicalLoanStatus(l),
      statusReason:l.statusReason||l.adminNote||'',approvedAt:l.approvedAt||'',
      disbursementReference:l.disbursementReference||'',disbursedByAdmin:l.disbursedByAdmin||'',
      disbursedAmountBwp:l.disbursedAmount??'',disbursedAt:l.disbursedAt||'',date:l.date||''}));
  }else if(dataset==='transaction-references'){
    columns=['transactionId','user','phone','loanId','amountBwp','destinationNumber','simulated','status','date','reviewNote'];
    rows=collectTxRefs().map(x=>({transactionId:x.transactionId,user:x.account.user.name,
      phone:x.account.user.phone,loanId:x.loanId||'',amountBwp:x.amount??'',
      destinationNumber:x.destination,simulated:isDemoDestination(x.destination)?'yes':'no',
      status:x.status,date:x.date||'',reviewNote:x.ref.reviewNote||''}));
  }else if(dataset==='wallets'){
    columns=['user','phone','email','balanceBwp','totalReceivedBwp','pendingDisbursementsBwp','withdrawals'];
    rows=DB.accounts.map(a=>({user:a.user.name,phone:a.user.phone,email:a.user.email||'',
      balanceBwp:a.wallet,totalReceivedBwp:totalReceived(a),
      pendingDisbursementsBwp:round2((a.loans||[]).filter(l=>canonicalLoanStatus(l)==='APPROVED_NOT_DISBURSED')
        .reduce((x,l)=>x+loanAmount(l),0)),
      withdrawals:(a.transactions||[]).filter(t=>t.category==='Withdrawals').length}));
  }else if(dataset==='withdrawals'){
    columns=['id','user','phone','amountBwp','status','confirmationReference','deductedAt','completedAt','failedAt','failureReason','refundAmountBwp','date'];
    rows=allTx().filter(({tx})=>tx.category==='Withdrawals').map(({account,tx:t})=>({id:t.id,
      user:account.user.name,phone:account.user.phone,amountBwp:Math.abs(Number(t.amount)||0),
      status:canonicalWithdrawalStatus(t),confirmationReference:t.confirmationReference||'',
      deductedAt:t.deductedAt||'',completedAt:t.completedAt||'',failedAt:t.failedAt||'',
      failureReason:t.failureReason||'',refundAmountBwp:t.refundAmount??'',date:t.date||''}));
  }else if(dataset==='funding'){
    columns=['kind','amountBwp','reference','note','admin','date'];
    rows=(S.config.companyFunding.entries||[]).map(e=>({kind:e.kind,amountBwp:e.amount,
      reference:e.reference,note:e.note||'',admin:e.admin||'local-admin',date:e.date||''}));
  }else if(dataset==='audit-log'){
    columns=['id','actor','action','entity','detail','date'];
    rows=(S.config.auditLog||[]).map(e=>({id:e.id,actor:e.actor,action:e.action,
      entity:e.entity,detail:e.detail,date:e.date}));
  }
  save();downloadCsv(`zaka-${dataset}.csv`,rows,columns);
  toast(`Exported ${rows.length} row(s) to zaka-${dataset}.csv`);
}
function txRowAdmin(t,actions){
  const label=t.category==='Withdrawals'?WITHDRAWAL_LABELS[canonicalWithdrawalStatus(t)]:t.status;
  return `<div class="listitem"><div><strong>${esc(t.type)}</strong>
  <div class="muted small">${esc(t.id)} · ${esc(t.category)}${t.date?' · '+esc(fmtDate(t.date)):''}${t.desc?'<br>'+esc(t.desc):''}
  ${t.confirmationReference?'<br>Confirmation: '+esc(t.confirmationReference):''}
  ${t.failureReason?'<br>Failure: '+esc(t.failureReason):''}
  ${t.refundAmount?'<br>Refunded: '+esc(L.formatBWP(t.refundAmount)):''}</div></div>
  <span style="text-align:right"><strong>${esc(L.formatBWP(t.amount))}</strong> ${pill(label)}${actions||''}</span></div>`;}

function render(){S=load();const app=$('#app');
  if(!entered){
    app.innerHTML=`<div class="card wallet"><div class="logo"><div class="logo-mark">Z</div>
    <div><strong style="color:#fff">Zaka Admin</strong><div class="small muted">Your Money. Your Opportunities.</div></div></div>
    <p class="small muted">Zaka (operated by Zaka Company Limited) · Republic of Botswana · <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a></p><h1>Admin access</h1><p class="small">Review applications, approve/reject/hold/disburse loans, review transaction references, process withdrawals, and manage company funding.</p></div>
    <div class="notice">This local admin works on the account data stored in this browser and has no server login yet. Server role-based admin authentication must be in place before public launch — do not treat this screen as production access control. Approving a loan reserves capital and credits nothing; only confirmed disbursement credits a wallet.</div>
    <button class="btn" id="enter">Enter Zaka admin</button>
    <a class="btn secondary" href="index.html">Back to customer app</a>`;
    $('#enter').onclick=()=>{entered=true;sessionStorage.setItem('zaka_admin','1');render();};
    return;
  }
  const loans=S.loans,count=st=>loans.filter(l=>canonicalLoanStatus(l)===st).length;
  const funding=fundingPosition();
  const pendingPayments=S.transactions.filter(t=>t.status==='Pending Verification');
  const withdrawals=S.transactions.filter(t=>t.category==='Withdrawals');
  const pendingWithdrawals=withdrawals.filter(t=>canonicalWithdrawalStatus(t)==='PENDING');
  const processingWithdrawals=withdrawals.filter(t=>canonicalWithdrawalStatus(t)==='PROCESSING');
  const byCat=c=>S.transactions.filter(t=>t.category===c);
  const sumAbs=list=>list.reduce((a,t)=>a+Math.abs(Number(t.amount||0)),0);
  const testDest=L.isTestDestination(S.config.orangeReceivingNumber);
  const txRefs=collectTxRefs();
  const filteredApps=allLoans().filter(({account,loan:l})=>{
    if(appStatusFilter&&canonicalLoanStatus(l)!==appStatusFilter)return false;
    if(!appQuery)return true;
    const hay=[l.id,l.purpose,account.user.name,account.user.phone,account.user.email,
      l.disbursementReference,l.transactionId].join(' ').toLowerCase();
    return hay.includes(appQuery.toLowerCase());});
  const filteredTxRefs=txRefs.filter(x=>{
    if(txRefStatusFilter&&String(x.status)!==txRefStatusFilter)return false;
    if(!txRefQuery)return true;
    return [x.transactionId,x.account.user.name,x.account.user.phone,x.destination]
      .join(' ').toLowerCase().includes(txRefQuery.toLowerCase());});
  const stats=[
    ['Users (this device)',DB.accounts.length,'Separate accounts registered here'],
    ['Pending Approval',count('PENDING_APPROVAL'),'Selected account, awaiting decision'],
    ['Approved — Not Disbursed',count('APPROVED_NOT_DISBURSED'),'Capital reserved, nothing credited'],
    ['Disbursed',count('DISBURSED'),'Credited once on confirmation'],
    ['On Hold',count('ON_HOLD'),'Reason recorded'],
    ['Rejected',count('REJECTED'),'Reason recorded'],
    ['Available capital',L.formatBWP(funding.available),'Company-wide, after reserves'],
    ['Allocated (reserved)',L.formatBWP(funding.allocated),'Approved, not disbursed'],
    ['Pending Verification',pendingPayments.length,L.formatBWP(sumAbs(pendingPayments))+' awaiting verification'],
    ['Withdrawals pending',pendingWithdrawals.length,L.formatBWP(sumAbs(pendingWithdrawals))+' not deducted'],
    ['Withdrawals processing',processingWithdrawals.length,L.formatBWP(sumAbs(processingWithdrawals))+' deducted, unconfirmed'],
    ['Tx references to review',txRefs.filter(x=>x.status==='PENDING_REVIEW').length,
      txRefs.filter(x=>x.status==='SIMULATED').length+' simulated (demo destination)'],
    ['Selected user wallet',L.formatBWP(S.wallet),S.user?S.user.name:'No account selected'],
    ['Selected total received',L.formatBWP(totalReceived(S)),'Verified/completed credits only'],
    ['Receiving number',S.config.orangeReceivingNumber,testDest?'Test destination — do not send real money':'Configured receiving number'],
  ];
  const fundingCards=[
    ['Initial capital',funding.initialCapital,'Admin-entered — unverified placeholder'],
    ['Capital added',funding.capitalAdded,'Funding entries'],
    ['Funding withdrawals',funding.fundingWithdrawals,'Recorded withdrawals of capital'],
    ['Total capital',funding.totalCapital,'Initial + added − withdrawn'],
    ['Available',funding.available,'For new approvals'],
    ['Allocated / reserved',funding.allocated,'Approved — not disbursed'],
    ['Approved total',funding.approved,'Allocated + disbursed'],
    ['Disbursed',funding.disbursed,'Credited to wallets'],
    ['Outstanding',funding.outstanding,'Total repayable − repayments'],
    ['Repayments',funding.repayments,'Verified/completed repayments'],
    ['Pending applications',funding.pending,'Pending approval + on hold'],
    ['Pending withdrawals',funding.pendingWithdrawals,'Pending + processing'],
    ['Reserves',funding.reserves,'Held back from lending'],
  ];
  app.innerHTML=`<div class="header"><div class="logo"><div class="logo-mark">Z</div>
  <div><strong>Zaka Admin</strong><div class="muted small">Your Money. Your Opportunities.</div></div></div>
  <span><a class="btn smallbtn secondary" href="index.html">Customer app</a>
  <button class="btn smallbtn danger" id="exit">Exit admin</button></span></div>

  <div class="card wallet"><span class="muted">Available company capital</span>
  <h1 style="margin-top:2px">${esc(L.formatBWP(funding.available))}</h1>
  <p class="small">Total capital ${esc(L.formatBWP(funding.totalCapital))} · allocated ${esc(L.formatBWP(funding.allocated))} ·
  disbursed ${esc(L.formatBWP(funding.disbursed))} · reserves ${esc(L.formatBWP(funding.reserves))}<br>
  Initial capital is admin-entered and <strong>unverified</strong> (default P0). Loan fee ${esc(S.config.feePercent)}% is shown to customers and <strong>not collected</strong>. Licensing status: not verified.</p></div>
  ${testDest?`<div class="notice"><strong>Test destination:</strong> the Orange Money receiving number is <strong>${esc(S.config.orangeReceivingNumber)}</strong>, a test destination. <strong>Do not send real money to this test number.</strong> The simulated demo destination <strong>0000000000</strong> likewise never receives real money; references against it are SIMULATED and can never be verified.</div>`:''}
  ${funding.totalCapital<=0?`<div class="notice"><strong>No company capital recorded.</strong> Approvals reserve capital and will be blocked as insufficient funds until initial capital is set below.</div>`:''}

  <h2>Overview</h2><p class="muted small">Loan counts are for the selected account; funding is company-wide across this device.</p>
  <div class="grid">${stats.map(([k,v,sub])=>`<div class="card" style="margin:0">
  <div class="muted small">${esc(k)}</div><h2>${esc(v)}</h2><div class="muted small">${esc(sub)}</div></div>`).join('')}</div>

  <div class="card">${sectionHead('Company funding','Approval reserves capital; disbursement reduces available capital; repayments return cash. Initial capital is an admin-entered, unverified placeholder (supports amounts above P1,000,000) and is not evidence of funds held or of any licence.')}
  <div class="grid">${fundingCards.map(([k,v,sub])=>`<div class="card" style="margin:0">
  <div class="muted small">${esc(k)}</div><h2>${esc(L.formatBWP(v))}</h2><div class="muted small">${esc(sub)}</div></div>`).join('')}</div>
  <form id="initialCapitalForm"><label>Set initial capital (P)<span class="hint" style="display:block">Admin-entered, unverified. Default P0.</span>
  <input name="amount" type="number" min="0" step="0.01" value="${esc(funding.initialCapital)}" required></label>
  <label>Note<input name="note" placeholder="Source / evidence note (optional)"></label>
  <button class="btn secondary">Save initial capital</button></form>
  <form id="addCapitalForm"><label>Add capital (P)<input name="amount" type="number" min="0.01" step="0.01" required></label>
  <label>Reference / note<input name="note" placeholder="Optional"></label>
  <button class="btn secondary">Record capital added</button></form>
  <form id="fundingWithdrawForm"><label>Funding withdrawal (P)<span class="hint" style="display:block">Cannot exceed available capital (${esc(L.formatBWP(funding.available))}); reserved, disbursed and reserve amounts are not available.</span>
  <input name="amount" type="number" min="0.01" step="0.01" required></label>
  <label>Reason<input name="reason" required placeholder="Reason for withdrawing capital"></label>
  <button class="btn danger">Record funding withdrawal</button></form>
  <form id="reserveForm"><label>Reserves held back (P)<input name="reserve" type="number" min="0" step="0.01" value="${esc(funding.reserves)}" required></label>
  <button class="btn secondary">Save reserves</button></form>
  <h3>Funding entries</h3>
  ${funding.entries.length?funding.entries.slice(0,30).map(e=>`<div class="listitem"><div>
  <strong>${esc(e.kind)}</strong><div class="muted small">${esc(e.reference)} · ${esc(fmtDate(e.date))}${e.note?'<br>'+esc(e.note):''}</div></div>
  <strong>${esc(L.formatBWP(e.amount))}</strong></div>`).join(''):'<p class="muted">No funding entries yet.</p>'}
  <button class="btn smallbtn secondary" data-export="funding">Export funding CSV</button></div>

  <div class="card">${sectionHead('Users','Every separate account registered on this device. Select an account to manage it. Identity stays Unverified until verification is completed.')}
  ${DB.accounts.length?DB.accounts.map(a=>`<div class="listitem"><div><strong>${esc(a.user.name)}</strong> <span class="pill warn">Identity Unverified</span>${a.id===S.id?' <span class="pill ok">Selected</span>':''}
  <div class="muted small">${esc(L.maskPhone(a.user.phone))} · ${esc(a.user.email||'no email')} · Wallet ${esc(L.formatBWP(a.wallet))}${a.user.orangeNumber?' · Orange '+esc(L.maskPhone(a.user.orangeNumber)):''}</div></div>
  <span>${a.suspended?pill('Suspended'):pill('Active')}
  <button class="btn smallbtn secondary" data-account="${esc(a.id)}">Manage</button>
  ${a.id===S.id?`<button class="btn smallbtn ${S.suspended?'':'danger'}" id="suspend">${S.suspended?'Unsuspend':'Suspend'} user</button>`:''}</span></div>`).join('')
  :'<p class="muted">No registered users yet on this device.</p>'}</div>

  <div class="card">${sectionHead('Wallets','Balance, total received (verified/completed only), pending disbursements and withdrawal history per account.')}
  ${DB.accounts.length?DB.accounts.map(a=>{
    const wd=(a.transactions||[]).filter(t=>t.category==='Withdrawals');
    const pend=(a.loans||[]).filter(l=>canonicalLoanStatus(l)==='APPROVED_NOT_DISBURSED');
    return `<div class="listitem"><div><strong>${esc(a.user.name)}</strong>
    <div class="muted small">Balance ${esc(L.formatBWP(a.wallet))} · total received ${esc(L.formatBWP(totalReceived(a)))} ·
    pending disbursements ${pend.length} (${esc(L.formatBWP(pend.reduce((x,l)=>x+loanAmount(l),0)))}) ·
    withdrawals ${wd.length}${wd.length?' · latest '+esc(WITHDRAWAL_LABELS[canonicalWithdrawalStatus(wd[0])])+' '+esc(L.formatBWP(Math.abs(Number(wd[0].amount)||0))):''}</div></div>
    <button class="btn smallbtn secondary" data-account="${esc(a.id)}">Manage</button></div>`;}).join('')
  :'<p class="muted">No wallets yet.</p>'}
  <button class="btn smallbtn secondary" data-export="wallets">Export wallets CSV</button></div>

  <div class="card">${sectionHead('Loan applications','Search and filter across all accounts. Approve reserves capital and credits nothing; reject/hold require a reason; disburse credits the wallet exactly once.')}
  <form id="appFilterForm"><div class="row">
  <label>Search<input name="q" value="${esc(appQuery)}" placeholder="Name, phone, email, purpose, ID"></label>
  <label>Status<select name="status"><option value="">All statuses</option>
  ${Object.entries(LOAN_LABELS).map(([code,label])=>`<option value="${code}" ${appStatusFilter===code?'selected':''}>${label}</option>`).join('')}
  </select></label></div><button class="btn secondary">Search / filter</button></form>
  ${filteredApps.length?filteredApps.map(({account,loan:l,index:i})=>`<div class="listitem"><div>
  <strong>${esc(L.formatBWP(loanAmount(l)))}</strong> · ${esc(account.user.name)} · ${esc(l.purpose||'')}
  <div class="muted small">${esc(l.id)} · ${esc(fmtDate(l.date))} · fee ${esc(l.feePercent??S.config.feePercent)}% shown, not collected
  ${l.statusReason?'<br>Reason: '+esc(l.statusReason):''}
  ${l.disbursementReference?'<br>Disbursement: '+esc(l.disbursementReference):''}</div></div>
  <span>${pill(canonicalLoanStatus(l))}
  <button class="btn smallbtn" data-app-account="${esc(account.id)}" data-app-index="${i}">Review</button></span></div>`).join('')
  :'<p class="muted">No applications match.</p>'}
  <button class="btn smallbtn secondary" data-export="loan-applications">Export applications CSV</button>
  <div id="loanDetail">${selectedLoan!=null&&loans[selectedLoan]?loanDetail(loans[selectedLoan],selectedLoan):''}</div></div>

  <div class="card">${sectionHead('Transaction references','User-submitted transaction IDs with amount, destination and date. References against the simulated demo destination 0000000000 (or test number 00000000) are SIMULATED, are not real payments, and can never be verified. Verifying a real reference credits nothing by itself and collects no fee.')}
  <form id="txRefFilterForm"><div class="row">
  <label>Search<input name="q" value="${esc(txRefQuery)}" placeholder="Transaction ID, name, phone"></label>
  <label>Status<select name="status"><option value="">All statuses</option>
  ${['PENDING_REVIEW','SIMULATED','VERIFIED','REJECTED'].map(st=>`<option ${txRefStatusFilter===st?'selected':''}>${st}</option>`).join('')}
  </select></label></div><button class="btn secondary">Search / filter</button></form>
  ${filteredTxRefs.length?filteredTxRefs.map(x=>{
    const demo=isDemoDestination(x.destination)||x.status==='SIMULATED';
    const key=`${x.account.id}|${x.source}|${x.index}`;
    return `<div class="listitem"><div><strong>${esc(x.transactionId||'—')}</strong>
    ${demo?' <span class="pill warn">Simulated demo</span>':''}${validTxId(x.transactionId)?'':' <span class="pill bad">Invalid format</span>'}
    <div class="muted small">${esc(x.account.user.name)} · ${esc(L.maskPhone(x.account.user.phone))} ·
    ${esc(L.formatBWP(Number(x.amount)||0))} · to ${esc(x.destination||'—')} · ${esc(fmtDate(x.date))}
    ${x.loanId?' · loan '+esc(x.loanId):''}${x.ref.reviewNote?'<br>Review: '+esc(x.ref.reviewNote):''}</div></div>
    <span>${pill(x.status)}
    ${['PENDING_REVIEW','SIMULATED'].includes(String(x.status))?`
    <button class="btn smallbtn" data-txref-verify="${esc(key)}" ${demo?'disabled title="Simulated references can never be verified"':''}>Verify</button>
    <button class="btn smallbtn danger" data-txref-reject="${esc(key)}">Reject</button>`:''}</span></div>`;}).join('')
  :'<p class="muted">No transaction references match.</p>'}
  <button class="btn smallbtn secondary" data-export="transaction-references">Export transaction references CSV</button></div>

  <div class="card">${sectionHead('Payments to verify','Deposits and other payments awaiting verification on the selected account. Verifying applies the amount exactly once; rejecting changes nothing.')}
  ${pendingPayments.length?pendingPayments.map(t=>txRowAdmin(t,
    `<br><button class="btn smallbtn" data-verify="${esc(t.id)}">Verify</button>
     <button class="btn smallbtn danger" data-reject="${esc(t.id)}">Reject</button>`)).join('')
  :'<p class="muted">Nothing pending verification.</p>'}</div>

  <div class="card">${sectionHead('Withdrawals','Selected account. PENDING is not deducted. Start processing deducts exactly once; COMPLETED requires a provider/admin confirmation reference; FAILED refunds a deducted amount. Pay out through your verified channel — this screen sends no money itself.')}
  ${withdrawals.length?withdrawals.map(t=>{
    const st=canonicalWithdrawalStatus(t);
    const actions=st==='PENDING'
      ?`<br><button class="btn smallbtn" data-wd-start="${esc(t.id)}">Start processing (deduct)</button>
        <button class="btn smallbtn danger" data-wd-reject="${esc(t.id)}">Reject</button>`
      :st==='PROCESSING'
      ?`<br><button class="btn smallbtn" data-wd-complete="${esc(t.id)}">Complete with confirmation</button>
        <button class="btn smallbtn danger" data-wd-fail="${esc(t.id)}">Fail &amp; refund</button>`:'';
    return txRowAdmin(t,actions);}).join('')
  :'<p class="muted">No withdrawals on the selected account.</p>'}
  <button class="btn smallbtn secondary" data-export="withdrawals">Export withdrawals CSV</button></div>

  <div class="card">${sectionHead('Configuration','Receiving number, loan fee, joining-reward promotion and withdrawal minimum/maximum. Changes apply to the customer app on this device.')}
  <form id="configForm">
  <label>Orange Money receiving number<span class="hint">Shown to customers for deposits. Enter the 8 digits after +267. 00000000 is a test destination — do not send real money to it.</span>
  <span class="phone-input"><span class="phone-prefix" aria-hidden="true">+267</span><input name="orangeReceivingNumber" type="tel" value="${esc(L.phoneLocalDigits(S.config.orangeReceivingNumber))}" inputmode="tel" autocomplete="tel-national" placeholder="71 092 161" maxlength="16" data-botswana-phone="1" aria-label="Orange Money receiving number, Botswana country code +267" required></span></label>
  <label>Loan fee % (shown transparently, not collected)<input name="feePercent" type="number" min="0" max="100" step="0.5" value="${esc(S.config.feePercent)}"></label>
  <div class="switch"><span>Joining reward promotion enabled<span class="hint" style="display:block">Off by default. When on, new accounts are credited the amount below at registration.</span></span>
  <input type="checkbox" name="promoEnabled" ${S.config.promoEnabled?'checked':''}></div>
  <label>Joining reward amount (P)<input name="promoAmount" type="number" min="0" step="1" value="${esc(S.config.promoAmount)}"></label>
  <label>Minimum withdrawal (P)<span class="hint" style="display:block">Floor is P200.</span>
  <input name="withdrawalMin" type="number" min="200" step="1" value="${esc(Math.max(200,Number(S.config.withdrawalMin)||200))}"></label>
  <label>Maximum withdrawal (P)<span class="hint" style="display:block">Leave blank for no maximum.</span>
  <input name="withdrawalMax" type="number" min="0" step="1" value="${S.config.withdrawalMax==null?'':esc(S.config.withdrawalMax)}"></label>
  <label>Reward points per verified invite/code<input name="rewardAmount" type="number" min="0" step="1" value="${esc(S.config.rewardAmount)}"></label>
  <button class="btn">Save configuration</button></form></div>

  <div class="card">${sectionHead('Support inbox','Customer messages on the selected account. Replies appear in the customer app thread.')}
  <div>${S.support.length?S.support.map(m=>`<div class="listitem"><div>
  <strong>${m.from==='admin'?'Zaka Support':'Customer'}</strong><div class="muted">${esc(m.text)}</div>
  <div class="muted small">${esc(fmtDate(m.date))}</div></div></div>`).join('')
  :'<p class="muted">No support messages.</p>'}</div>
  <form id="replyForm"><label>Reply as Zaka Support<input name="text" required placeholder="Support reply"></label>
  <button class="btn">Send reply</button></form></div>

  <div class="card">${sectionHead('Broadcast notification','Sends an in-app notification to the selected customer account.')}
  <form id="broadcastForm"><label>Title<input name="title" required value="Zaka update"></label>
  <label>Message<input name="body" required placeholder="Announcement"></label>
  <button class="btn">Send notification</button></form></div>

  <div class="card">${sectionHead('Data deletion requests','Privacy requests from the customer.')}
  ${S.dataRequests.length?S.dataRequests.map((r,i)=>`<div class="listitem"><span>${esc(r.id)} · ${esc(fmtDate(r.date))}</span>
  <span>${pill(r.status)}<select data-del="${i}">${['Pending Verification','Under Review','Approved','Rejected']
    .map(s=>`<option ${r.status===s?'selected':''}>${s}</option>`).join('')}</select></span></div>`).join('')
  :'<p class="muted">None.</p>'}</div>

  <div class="card">${sectionHead('Audit log','Every sensitive admin action on this device is recorded here.')}
  ${(S.config.auditLog||[]).length?(S.config.auditLog||[]).slice(0,50).map(e=>`<div class="listitem">
  <div><strong>${esc(e.action)}</strong><div class="muted small">${esc(e.entity)}${e.detail?' · '+esc(e.detail):''} · ${esc(fmtDate(e.date))}</div></div>
  <span class="muted small">${esc(e.actor)}</span></div>`).join('')
  :'<p class="muted">No admin actions recorded yet.</p>'}
  <button class="btn smallbtn secondary" data-export="audit-log">Export audit log CSV</button></div>

  <div class="card">${sectionHead('Transaction history','All recorded requests and verified movements on the selected account.')}
  ${S.transactions.slice(0,50).map(t=>txRowAdmin(t)).join('')||'<p class="muted">No transactions found</p>'}</div>`;
  bind();
}

function loanDetail(l,i){
  const b=L.feeBreakdown(loanAmount(l),l.feePercent);
  const st=canonicalLoanStatus(l), funding=fundingPosition();
  const rows=Object.entries(l).filter(([k])=>k!=='adminNote')
    .map(([k,v])=>`<tr><th>${esc(k)}</th><td>${esc(k==='omang'?L.mask(v):typeof v==='object'?JSON.stringify(v):v)}</td></tr>`).join('');
  const canDecide=['PENDING_APPROVAL','ON_HOLD'].includes(st);
  return `<div class="card" style="margin-bottom:0"><div class="header"><h3>Loan ${esc(l.id)}</h3>
  <span>${pill(st)}<button class="btn smallbtn secondary" data-close-loan="1">Close</button></span></div>
  <div class="notice">Fee ${esc(b.feePercent)}% = ${esc(L.formatBWP(b.fee))} — <strong>shown to the customer, not collected</strong>.
  Approving reserves ${esc(L.formatBWP(loanAmount(l)))} of company capital (available ${esc(L.formatBWP(funding.available))}) and credits <strong>nothing</strong>.
  Only confirmed disbursement credits the wallet, exactly once.</div>
  <div style="overflow:auto"><table>${rows}</table></div>
  <label>Reason (required to reject or hold)<textarea id="loanReason" rows="2" placeholder="Reason recorded and sent to the customer">${esc(l.statusReason||'')}</textarea></label>
  <label>External payment reference (optional, for disbursement)<input id="loanExternalRef" value="${esc(l.externalPaymentReference||'')}"></label>
  <div class="switch"><span>Confirm disbursement<span class="hint" style="display:block">Tick only when the payout is genuinely confirmed. This credits the wallet once.</span></span>
  <input type="checkbox" id="loanConfirmDisburse"></div>
  <div class="row">
  ${canDecide?`<button class="btn" data-loan-action="approve" data-i="${i}">Approve (reserve capital)</button>`:''}
  ${st==='ON_HOLD'?`<button class="btn secondary" data-loan-action="resume" data-i="${i}">Resume review</button>`:''}
  ${st==='APPROVED_NOT_DISBURSED'?`<button class="btn" data-loan-action="disburse" data-i="${i}">Confirm disbursement</button>`:''}
  </div><div class="row">
  ${!['DISBURSED','REJECTED'].includes(st)?`<button class="btn secondary" data-loan-action="hold" data-i="${i}">Put on hold</button>
  <button class="btn danger" data-loan-action="reject" data-i="${i}">Reject</button>`:''}
  </div></div>`;
}
function setLoanFields(l,status){
  l.status=status;l.statusLabel=LOAN_LABELS[status];
}
function loanAction(i,action){
  const l=S.loans[i];if(!l)return;
  const st=canonicalLoanStatus(l), amount=loanAmount(l);
  const reason=($('#loanReason')||{}).value?.trim()||'';
  if(action==='approve'){
    if(!['PENDING_APPROVAL','ON_HOLD'].includes(st))return toast('Only a pending or on-hold loan can be approved.');
    const funding=fundingPosition();
    if(amount>funding.available)
      return toast(`Insufficient company funds: available ${L.formatBWP(funding.available)}, required ${L.formatBWP(amount)}. Set or add capital first.`);
    setLoanFields(l,'APPROVED_NOT_DISBURSED');
    l.approvedAt=new Date().toISOString();l.approvedByAdmin='local-admin';
    l.reservedBwp=amount;l.statusReason=null;l.disbursementStatus='PENDING_DISBURSEMENT';
    notify('Loan approved — disbursement pending',
      `${l.id}: ${L.formatBWP(amount)} approved and capital reserved. Funds have NOT been credited yet.`);
    auditAdmin('LOAN_APPROVED_NOT_DISBURSED',l.id,`reserved ${L.formatBWP(amount)}; wallet not credited`);
    save();render();toast('Approved — capital reserved, wallet not credited');return;
  }
  if(action==='reject'||action==='hold'){
    if(['DISBURSED','REJECTED'].includes(st))return toast('This loan is already final.');
    if(!reason)return toast('Enter a reason first — it is required and sent to the customer.');
    const target=action==='reject'?'REJECTED':'ON_HOLD';
    setLoanFields(l,target);l.statusReason=reason;l.adminNote=reason;
    l.reservedBwp=null;if(target==='REJECTED')l.disbursementStatus='NOT_DISBURSED';
    notify(action==='reject'?'Loan application update':'Loan application on hold',
      `${l.id}: ${LOAN_LABELS[target]} — ${reason}. No fee was collected and nothing was credited.`);
    auditAdmin('LOAN_'+target,l.id,reason);
    save();render();toast('Loan '+LOAN_LABELS[target]);return;
  }
  if(action==='resume'){
    if(st!=='ON_HOLD')return toast('Only an on-hold loan can resume review.');
    setLoanFields(l,'PENDING_APPROVAL');l.statusReason=null;
    notify('Loan application back under review',`${l.id} is Pending Approval again.`);
    auditAdmin('LOAN_PENDING_APPROVAL',l.id,'resumed from ON_HOLD');
    save();render();toast('Loan back to Pending Approval');return;
  }
  if(action==='disburse'){
    if(st==='DISBURSED'||l.disbursementReference&&l.disbursedAt)
      return toast('Already disbursed once ('+(l.disbursementReference||'')+'). No additional credit was made.');
    if(st!=='APPROVED_NOT_DISBURSED')
      return toast('Only an Approved — Not Disbursed loan can be disbursed. Nothing was credited.');
    if(!$('#loanConfirmDisburse')?.checked)
      return toast('Tick “Confirm disbursement” only when the payout is genuinely confirmed.');
    let reference=L.reference('ZAKA-DISB');
    while(allLoans().some(({loan:x})=>x.disbursementReference===reference))
      reference=L.reference('ZAKA-DISB');
    const now=new Date().toISOString();
    setLoanFields(l,'DISBURSED');
    l.disbursementStatus='DISBURSED';l.disbursementReference=reference;
    l.externalPaymentReference=($('#loanExternalRef')||{}).value?.trim()||null;
    l.disbursedByAdmin='local-admin';l.disbursedAt=now;l.disbursedAmount=amount;l.reservedBwp=null;
    S.wallet=round2(S.wallet+amount);
    S.loanBalance=round2((Number(S.loanBalance)||0)+amount);
    S.transactions.unshift({id:reference,type:'Loan disbursement',category:'Loans',amount,
      status:'Completed',date:now,
      desc:`Loan disbursement confirmed by admin. Reference ${reference}. Fee shown, not collected.`});
    notify('Loan disbursed',`${L.formatBWP(amount)} credited to your Zaka wallet. Disbursement reference ${reference}.`);
    auditAdmin('LOAN_DISBURSED',l.id,`${L.formatBWP(amount)} ref ${reference} at ${now}`);
    save();render();toast('Disbursed once — balance '+L.formatBWP(S.wallet));return;
  }
}
/* Side effects that follow a verified payment, beyond the wallet itself. */
function applyVerifiedEffects(t){
  const a=Math.abs(Number(t.amount)||0);
  if(t.category==='Savings'){
    if(t.type==='Savings withdrawal')S.savings=Math.max(0,Math.round((S.savings-a)*100)/100);
    else{S.savings=Math.round((S.savings+a)*100)/100;
      if(t.type.startsWith('Goal saving: ')){
        const g=(S.goals||[]).find(x=>x.name===t.type.slice('Goal saving: '.length));
        if(g)g.saved=Math.round((g.saved+a)*100)/100;}}
  }
  if(t.category==='Loans'&&t.type==='Loan repayment')
    S.loanBalance=Math.max(0,Math.round((S.loanBalance-a)*100)/100);
  if(t.category==='Rewards'){
    const pts=Number(S.config.rewardAmount)||0;
    S.rewards.points=(Number(S.rewards.points)||0)+pts;
    if(t.type==='Invite submitted')S.rewards.invited=(Number(S.rewards.invited)||0)+1;
    S.rewards.history.unshift({label:t.type+' verified',points:pts,status:'Verified',date:new Date().toISOString()});
  }
}
function fundingEntry(kind,amount,note){
  const funding=S.config.companyFunding;
  const entry={kind,amount:round2(amount),reference:L.reference('ZAKA-FUND'),
    note:note||'',admin:'local-admin',date:new Date().toISOString()};
  funding.entries.unshift(entry);return entry;
}
function bind(){
  document.querySelectorAll('[data-botswana-phone]').forEach(input=>{
    const clean=()=>{
      let digits=input.value.trim().replace(/[\s().-]/g,'');
      if(digits.startsWith('+267'))digits=digits.slice(4);
      else if(digits.startsWith('267')&&digits.length>8)digits=digits.slice(3);
      digits=digits.replace(/\D/g,'');
      if(input.value!==digits)input.value=digits;
    };
    input.addEventListener('input',clean);
    clean();
  });
  $('#exit').onclick=()=>{entered=false;sessionStorage.removeItem('zaka_admin');render();};
  document.querySelectorAll('[data-account]').forEach(b=>b.onclick=()=>{
    selectedAccountId=b.dataset.account;sessionStorage.setItem('zaka_admin_account',selectedAccountId);
    selectedLoan=null;render();});
  const sp=$('#suspend');
  if(sp)sp.onclick=()=>{S.suspended=!S.suspended;
    notify(S.suspended?'Account suspended':'Account unsuspended','Please contact support via Help if you need assistance.');
    auditAdmin(S.suspended?'USER_SUSPENDED':'USER_ACTIVATED',S.id,'');
    save();render();};
  document.querySelectorAll('[data-app-account]').forEach(b=>b.onclick=()=>{
    selectedAccountId=b.dataset.appAccount;sessionStorage.setItem('zaka_admin_account',selectedAccountId);
    selectedLoan=Number(b.dataset.appIndex);render();
    document.getElementById('loanDetail')?.scrollIntoView({behavior:'smooth'});});
  document.querySelectorAll('[data-close-loan]').forEach(b=>b.onclick=()=>{selectedLoan=null;render();});
  document.querySelectorAll('[data-loan-action]').forEach(b=>b.onclick=()=>
    loanAction(Number(b.dataset.i),b.dataset.loanAction));
  const af=$('#appFilterForm');
  if(af)af.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(af));
    appQuery=String(d.q||'').trim();appStatusFilter=String(d.status||'');render();};
  const tf=$('#txRefFilterForm');
  if(tf)tf.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(tf));
    txRefQuery=String(d.q||'').trim();txRefStatusFilter=String(d.status||'');render();};
  document.querySelectorAll('[data-export]').forEach(b=>b.onclick=()=>exportCsv(b.dataset.export));
  const reviewTxRef=(key,decision)=>{
    const [accountId,source,index]=key.split('|');
    const account=DB.accounts.find(a=>a.id===accountId);if(!account)return toast('Account not found.');
    const x=collectTxRefs().find(r=>r.account.id===accountId&&r.source===source&&r.index===Number(index));
    if(!x)return toast('Transaction reference not found.');
    const demo=isDemoDestination(x.destination)||x.status==='SIMULATED';
    if(decision==='VERIFIED'&&demo)
      return toast('Simulated demo references can never be verified. Nothing was credited.');
    let reason='';
    if(decision==='REJECTED'){
      reason=(window.prompt('Reason for rejecting this transaction reference (sent to the customer):')||'').trim();
      if(!reason)return toast('A reason is required to reject.');
    }
    if(source==='loan'){x.ref.transactionReferenceStatus=decision;x.ref.transactionReviewNote=reason||null;}
    else{x.ref.status=decision;x.ref.reviewNote=reason||x.ref.reviewNote||null;
      x.ref.reviewedAt=new Date().toISOString();x.ref.reviewedByAdmin='local-admin';}
    notifyAccount(account,'Transaction reference reviewed',
      `Transaction ID ${x.transactionId} was marked ${decision}${reason?': '+reason:''}. This does not by itself credit your wallet or change your loan status.`);
    auditAdmin('TRANSACTION_REFERENCE_'+decision,x.transactionId,reason);
    save();render();toast('Transaction reference '+decision);
  };
  document.querySelectorAll('[data-txref-verify]').forEach(b=>b.onclick=()=>reviewTxRef(b.dataset.txrefVerify,'VERIFIED'));
  document.querySelectorAll('[data-txref-reject]').forEach(b=>b.onclick=()=>reviewTxRef(b.dataset.txrefReject,'REJECTED'));
  document.querySelectorAll('[data-verify]').forEach(b=>b.onclick=()=>{
    const w=walletAdapter(),r=L.verifyTransaction(w,b.dataset.verify);
    if(!r.ok)return toast(r.error);
    applyVerifiedEffects(r.transaction);
    notify('Payment verified',`${r.transaction.type} · ${L.formatBWP(r.transaction.amount)} · Reference ${r.transaction.id}. New balance ${L.formatBWP(S.wallet)}.`);
    auditAdmin('PAYMENT_VERIFIED',r.transaction.id,L.formatBWP(r.transaction.amount));
    save();render();toast('Verified — balance '+L.formatBWP(S.wallet));});
  /* Withdrawal lifecycle, implemented here (not dependent on logic.js):
     start deducts once, complete needs a confirmation reference,
     fail refunds a deducted amount once. */
  const findWd=id=>S.transactions.find(t=>t.id===id&&t.category==='Withdrawals');
  document.querySelectorAll('[data-wd-start]').forEach(b=>b.onclick=()=>{
    const t=findWd(b.dataset.wdStart);if(!t)return toast('Withdrawal not found.');
    const st=canonicalWithdrawalStatus(t),amount=Math.abs(Number(t.amount)||0);
    if(st==='PROCESSING')return toast('Already processing and deducted once.');
    if(st!=='PENDING')return toast('Only a Pending withdrawal can start processing.');
    if(amount>round2(S.wallet))return toast('Insufficient balance to process this withdrawal. Nothing was deducted.');
    S.wallet=round2(S.wallet-amount);
    t.status='PROCESSING';t.statusLabel='Processing';t.deductedAt=new Date().toISOString();
    t.processedByAdmin='local-admin';
    notify('Withdrawal processing',`${L.formatBWP(amount)} withdrawal ${t.id} is Processing and has been deducted. It completes only when the payout is confirmed.`);
    auditAdmin('WITHDRAWAL_PROCESSING_STARTED',t.id,L.formatBWP(amount)+' deducted');
    save();render();toast('Processing — deducted, balance '+L.formatBWP(S.wallet));});
  document.querySelectorAll('[data-wd-complete]').forEach(b=>b.onclick=()=>{
    const t=findWd(b.dataset.wdComplete);if(!t)return toast('Withdrawal not found.');
    if(canonicalWithdrawalStatus(t)==='COMPLETED')return toast('Already completed once.');
    if(canonicalWithdrawalStatus(t)!=='PROCESSING')return toast('Start processing first.');
    const ref=(window.prompt('Provider/admin confirmation reference (required to complete):')||'').trim();
    if(ref.length<3)return toast('A confirmation reference is required to mark a withdrawal Completed.');
    t.status='COMPLETED';t.statusLabel='Completed';t.confirmationReference=ref;
    t.completedAt=new Date().toISOString();t.processedByAdmin='local-admin';
    notify('Withdrawal completed',`${L.formatBWP(Math.abs(Number(t.amount)||0))} withdrawal ${t.id} is Completed. Confirmation reference ${ref}.`);
    auditAdmin('WITHDRAWAL_COMPLETED',t.id,'confirmation '+ref);
    save();render();toast('Withdrawal completed');});
  document.querySelectorAll('[data-wd-fail]').forEach(b=>b.onclick=()=>{
    const t=findWd(b.dataset.wdFail);if(!t)return toast('Withdrawal not found.');
    const st=canonicalWithdrawalStatus(t),amount=Math.abs(Number(t.amount)||0);
    if(st==='FAILED')return toast('Already failed. No additional refund was made.');
    if(!['PENDING','PROCESSING'].includes(st))return toast('This withdrawal cannot be failed now.');
    const reason=(window.prompt('Reason this withdrawal failed (sent to the customer):')||'').trim();
    if(!reason)return toast('A reason is required to fail a withdrawal.');
    const refund=st==='PROCESSING'&&!t.refundedAt?amount:0;
    if(refund>0){S.wallet=round2(S.wallet+refund);t.refundedAt=new Date().toISOString();t.refundAmount=refund;}
    t.status='FAILED';t.statusLabel='Failed';t.failureReason=reason;
    t.failedAt=new Date().toISOString();t.processedByAdmin='local-admin';
    notify('Withdrawal failed',`${L.formatBWP(amount)} withdrawal ${t.id} failed: ${reason}. `+
      (refund>0?`${L.formatBWP(refund)} has been refunded to your wallet.`:'Nothing had been deducted, so no refund was due.'));
    auditAdmin('WITHDRAWAL_FAILED',t.id,reason+(refund>0?` refunded ${L.formatBWP(refund)}`:''));
    save();render();toast(refund>0?'Failed — refunded '+L.formatBWP(refund):'Failed — nothing deducted');});
  document.querySelectorAll('[data-wd-reject]').forEach(b=>b.onclick=()=>{
    const t=findWd(b.dataset.wdReject);if(!t)return toast('Withdrawal not found.');
    if(canonicalWithdrawalStatus(t)==='PROCESSING')
      return toast('Already deducted — use Fail & refund so the customer is repaid.');
    if(canonicalWithdrawalStatus(t)!=='PENDING')return toast('Only a Pending withdrawal can be rejected.');
    const reason=(window.prompt('Reason for rejecting this withdrawal (sent to the customer):')||'').trim();
    if(!reason)return toast('A reason is required to reject.');
    t.status='REJECTED';t.statusLabel='Rejected';t.rejectionReason=reason;
    notify('Withdrawal not processed',`${L.formatBWP(Math.abs(Number(t.amount)||0))} withdrawal ${t.id} was rejected: ${reason}. Nothing was deducted.`);
    auditAdmin('WITHDRAWAL_REJECTED',t.id,reason);
    save();render();toast('Rejected — balance unchanged');});
  document.querySelectorAll('[data-reject]').forEach(b=>b.onclick=()=>{
    const w=walletAdapter(),r=L.rejectTransaction(w,b.dataset.reject);
    if(!r.ok)return toast(r.error);
    notify('Request rejected',`${r.transaction.type} · Reference ${r.transaction.id}. Your balance was not changed.`);
    auditAdmin('PAYMENT_REJECTED',r.transaction.id,'');
    save();render();toast('Rejected — balance unchanged');});
  const ic=$('#initialCapitalForm');
  if(ic)ic.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(ic));
    const amount=round2(d.amount);if(!(amount>=0))return toast('Enter a valid initial capital amount.');
    const funding=S.config.companyFunding,before=funding.initialCapital;
    funding.initialCapital=amount;funding.initialCapitalVerified=false;
    funding.initialCapitalSetBy='local-admin';funding.initialCapitalSetAt=new Date().toISOString();
    fundingEntry('INITIAL_CAPITAL_SET',amount,
      String(d.note||`Initial capital set (was ${L.formatBWP(before)}); admin-entered, unverified`));
    auditAdmin('FUNDING_INITIAL_CAPITAL_SET','company',L.formatBWP(amount)+' unverified');
    save();render();toast('Initial capital saved (admin-entered, unverified)');};
  const ac=$('#addCapitalForm');
  if(ac)ac.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(ac));
    const amount=round2(d.amount);if(!(amount>0))return toast('Enter an amount above P0.');
    const entry=fundingEntry('CAPITAL_ADDED',amount,String(d.note||''));
    auditAdmin('FUNDING_CAPITAL_ADDED',entry.reference,L.formatBWP(amount));
    save();render();toast('Capital added — available '+L.formatBWP(fundingPosition().available));};
  const fw=$('#fundingWithdrawForm');
  if(fw)fw.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(fw));
    const amount=round2(d.amount),reason=String(d.reason||'').trim();
    if(!(amount>0))return toast('Enter an amount above P0.');
    if(!reason)return toast('A reason is required for a funding withdrawal.');
    const available=fundingPosition().available;
    if(amount>available)
      return toast(`Exceeds available capital ${L.formatBWP(available)}. Reserved, disbursed and reserve amounts are not available.`);
    const entry=fundingEntry('FUNDING_WITHDRAWAL',-amount,reason);
    auditAdmin('FUNDING_WITHDRAWAL',entry.reference,L.formatBWP(amount)+' — '+reason);
    save();render();toast('Funding withdrawal recorded');};
  const rf=$('#reserveForm');
  if(rf)rf.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(rf));
    const reserve=round2(d.reserve);if(!(reserve>=0))return toast('Enter a valid reserve amount.');
    S.config.companyFunding.reserve=reserve;
    fundingEntry('RESERVE_SET',reserve,'Reserves updated');
    auditAdmin('FUNDING_RESERVES_SET','company',L.formatBWP(reserve));
    save();render();toast('Reserves saved');};
  $('#replyForm').onsubmit=e=>{e.preventDefault();const text=new FormData(e.target).get('text');
    S.support.push({from:'admin',text,date:new Date().toISOString()});
    notify('Support reply',text);auditAdmin('SUPPORT_REPLY',S.id,'');save();render();};
  $('#configForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));
    const receiving=String(d.orangeReceivingNumber||'00000000').trim()||'00000000';
    if(!L.isTestDestination(receiving)&&!L.isBotswanaPhone(receiving))
      return toast('Enter the 8 digits after +267, or 00000000 for the test destination.');
    const min=Math.max(200,Number(d.withdrawalMin)||200);
    const maxRaw=String(d.withdrawalMax||'').trim();
    const max=maxRaw===''?null:Number(maxRaw);
    if(max!==null&&(!(max>0)||max<min))
      return toast('Maximum withdrawal must be blank (none) or at least the minimum.');
    S.config.orangeReceivingNumber=L.isTestDestination(receiving)?'00000000':L.normalisePhone(receiving);
    S.config.feePercent=Number(d.feePercent);
    S.config.promoEnabled=d.promoEnabled==='on';
    S.config.promoAmount=Number(d.promoAmount);
    S.config.withdrawalMin=min;
    S.config.withdrawalMax=max;
    S.config.rewardAmount=Number(d.rewardAmount);
    auditAdmin('CONFIG_UPDATED','config',`min withdrawal ${L.formatBWP(min)}, max ${max===null?'none':L.formatBWP(max)}`);
    save();render();toast('Configuration saved');};
  $('#broadcastForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));
    notify(d.title,d.body);auditAdmin('BROADCAST_NOTIFICATION',S.id,String(d.title));save();render();toast('Notification sent');};
  document.querySelectorAll('[data-del]').forEach(sel=>sel.onchange=()=>{
    S.dataRequests[Number(sel.dataset.del)].status=sel.value;
    auditAdmin('DATA_REQUEST_STATUS',S.dataRequests[Number(sel.dataset.del)].id,sel.value);
    save();render();});
}
if('serviceWorker' in navigator){
  const hadController=!!navigator.serviceWorker.controller;let swReloaded=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(hadController&&!swReloaded){swReloaded=true;window.location.reload();}
  });
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('service-worker.js?v=10',{updateViaCache:'none'})
      .then(reg=>reg.update()).catch(()=>{});
  });
}
/* Copy/paste protection (same as customer app). */
(function(){const sensitive=el=>!!(el&&el.closest&&el.closest('input[type="password"],.pinbox,[data-sensitive]'));
 const editable=el=>!!(el&&el.closest&&el.closest('input,textarea,select,[contenteditable="true"]'));
 const block=e=>e.preventDefault();
 document.addEventListener('copy',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
 document.addEventListener('cut',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
 document.addEventListener('paste',e=>{if(sensitive(e.target))block(e);});
 document.addEventListener('contextmenu',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
 document.addEventListener('selectstart',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
 document.addEventListener('dragstart',e=>{if(!editable(e.target))block(e);});})();
render();
