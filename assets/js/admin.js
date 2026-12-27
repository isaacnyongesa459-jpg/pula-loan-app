'use strict';
/* Zaka Admin — Your Money. Your Opportunities.
   Local admin for this device until server role-based admin authentication
   is deployed. This is where pending items become real: verifying a
   deposit credits the balance, processing a withdrawal deducts it, and
   loan decisions are recorded as Approved/Rejected. Nothing here credits
   money on a customer action alone. */
const L = window.ZakaLogic;
const KEY = 'zaka_v1';
const LEGACY_KEYS = ['pula_sandbox_v1']; // read once, for continuity, then removed
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let entered = sessionStorage.getItem('zaka_admin') === '1', selectedLoan = null;

function defaults(){return {id:null,user:null,goals:[],accounts:[],favourites:[],settings:{theme:'light'},permissionsSeen:false,wallet:0,loanBalance:0,savings:0,transactions:[],loans:[],
  notifications:[],support:[],dataRequests:[],config:{...L.DEFAULT_CONFIG},suspended:false,
  rewards:{code:'',points:0,history:[],invited:0}};}
function normaliseState(x){
  const d=defaults(),out=Object.assign(d,x||{});
  out.config=Object.assign({},L.DEFAULT_CONFIG,(x&&x.config)||{});
  if(x&&x.config&&x.config.promoAmount==null&&x.config.welcomeBonus!=null)
    out.config.promoAmount=Number(x.config.welcomeBonus)||100;
  if(!out.config.orangeReceivingNumber)out.config.orangeReceivingNumber='00000000';
  out.config.promoEnabled=out.config.promoEnabled===true;
  for(const k of['transactions','loans','notifications','support','dataRequests','goals'])
    if(!Array.isArray(out[k]))out[k]=[];
  if(!out.rewards||typeof out.rewards!=='object')out.rewards=d.rewards;
  // Normalise any earlier record labels carried over by the migration.
  out.transactions.forEach(t=>{
    const c=String(t.category||'');
    if(/deposit/i.test(c))t.category='Deposits';
    else if(/withdrawal/i.test(c))t.category='Withdrawals';
    else if(/fee|payment/i.test(c))t.category='Loan Fees';
    else if(/disbursement/i.test(c))t.category='Loans';
    else if(/welcome|bonus/i.test(c))t.category='Joining Reward';
    if(/withdrawal completed/i.test(t.status||''))t.status='Completed';
    if(t.status==='Pending')t.status='Pending Verification';});
  out.loans.forEach(l=>{
    if(/payment completed/i.test(l.status||''))l.status='Under Review';
    else if(l.status==='Pending')l.status='Submitted';
    else l.status=String(l.status||'Submitted').replace(/\s*\(.*\)$/,'');
    Object.keys(l).forEach(k=>{if(/paym/i.test(k))delete l[k];});});
  return out;
}
/* Multi-account store shared with the customer app: each person who
   registers on this device has an isolated account. Admin selects which
   account to manage; config is global. No default/seeded account. */
let DB=null, selectedAccountId=sessionStorage.getItem('zaka_admin_account')||null;
function normaliseStore(parsed){
  if(parsed&&Array.isArray(parsed.accounts)){
    const store=L.createAccountStore(parsed.config,parsed.settings);
    store.accounts=parsed.accounts.filter(a=>a&&a.user).map(a=>normaliseState(a));
    store.accounts.forEach(a=>{if(!a.id)a.id=L.reference('ZK-ACC');a.user.id=a.id;a.config=store.config;});
    store.session=parsed.session&&store.accounts.some(a=>a.id===parsed.session.accountId)
      ?{accountId:parsed.session.accountId,locked:parsed.session.locked===true}:null;
    return store;
  }
  const single=normaliseState(parsed||{});
  const store=L.createAccountStore(single.config,single.settings);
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
      return L.createAccountStore();
    }
    return normaliseStore(JSON.parse(raw));
  }catch{return L.createAccountStore();}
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
function pill(s){const c=/^approved$|verified|completed|credited|active/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/pending|review|submitted/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
function notify(t,b){S.notifications.unshift({id:L.reference('ZK-N'),title:t,body:b,read:false,date:new Date().toISOString()});}
const fmtDate=d=>{const x=new Date(d);return Number.isNaN(x.getTime())?'—':x.toLocaleString();};
const sectionHead=(title,sub)=>`<h2>${esc(title)}</h2>${sub?`<p class="muted small">${esc(sub)}</p>`:''}`;
function walletAdapter(){return {get balance(){return S.wallet;},set balance(v){S.wallet=v;},
  joiningRewardGranted:!!S.user?.joiningRewardGranted,transactions:S.transactions,seenKeys:{}};}
function txRowAdmin(t,actions){
  return `<div class="listitem"><div><strong>${esc(t.type)}</strong>
  <div class="muted small">${esc(t.id)} · ${esc(t.category)}${t.date?' · '+esc(fmtDate(t.date)):''}${t.desc?'<br>'+esc(t.desc):''}</div></div>
  <span style="text-align:right"><strong>${esc(L.formatBWP(t.amount))}</strong> ${pill(t.status)}${actions||''}</span></div>`;}

function render(){S=load();const app=$('#app');
  if(!entered){
    app.innerHTML=`<div class="card wallet"><div class="logo"><div class="logo-mark">Z</div>
    <div><strong style="color:#fff">Zaka Admin</strong><div class="small muted">Your Money. Your Opportunities.</div></div></div>
    <p class="small muted">Zaka (operated by Zaka Company Limited) · Republic of Botswana · <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a></p><h1>Admin access</h1><p class="small">Review users and loans, verify payments, process withdrawals, and configure the receiving number, fees and promotions.</p></div>
    <div class="notice">This local admin works on the account data stored in this browser and has no server login yet. Server role-based admin authentication must be in place before public launch — do not treat this screen as production access control. Verifying and processing here do change the local balance, exactly as recorded.</div>
    <button class="btn" id="enter">Enter Zaka admin</button>
    <a class="btn secondary" href="index.html">Back to customer app</a>`;
    $('#enter').onclick=()=>{entered=true;sessionStorage.setItem('zaka_admin','1');render();};
    return;
  }
  const loans=S.loans,count=st=>loans.filter(l=>l.status===st).length;
  const outstanding=loans.filter(l=>l.status==='Approved')
    .reduce((a,l)=>a+Number(l.amount||0),0);
  const pendingPayments=S.transactions.filter(t=>t.status==='Pending Verification');
  const pendingWithdrawals=S.transactions.filter(t=>t.status==='Pending Processing');
  const byCat=c=>S.transactions.filter(t=>t.category===c);
  const sumAbs=list=>list.reduce((a,t)=>a+Math.abs(Number(t.amount||0)),0);
  const testDest=L.isTestDestination(S.config.orangeReceivingNumber);
  const stats=[
    ['Users (this device)',DB.accounts.length,'Separate accounts registered here'],
    ['Loans',loans.length,'All applications'],
    ['Submitted',count('Submitted'),'Awaiting review'],
    ['Under Review',count('Under Review'),'Being assessed'],
    ['Approved',count('Approved'),'Recorded decisions'],
    ['Rejected',count('Rejected'),'Recorded decisions'],
    ['Approved total',L.formatBWP(outstanding),'Approved applications'],
    ['Pending Verification',pendingPayments.length,L.formatBWP(sumAbs(pendingPayments))+' awaiting verification'],
    ['Pending Processing',pendingWithdrawals.length,L.formatBWP(sumAbs(pendingWithdrawals))+' withdrawals awaiting processing'],
    ['Deposits (verified)',byCat('Deposits').filter(t=>t.status==='Verified').length,
      L.formatBWP(sumAbs(byCat('Deposits').filter(t=>t.status==='Verified')))+' credited'],
    ['Withdrawals (completed)',byCat('Withdrawals').filter(t=>t.status==='Completed').length,
      L.formatBWP(sumAbs(byCat('Withdrawals').filter(t=>t.status==='Completed')))+' paid out'],
    ['Selected user wallet',L.formatBWP(S.wallet),S.user?S.user.name:'No account selected'],
    ['Transactions',S.transactions.length,'All records'],
    ['Receiving number',S.config.orangeReceivingNumber,testDest?'Test destination — do not send real money':'Configured receiving number'],
  ];
  app.innerHTML=`<div class="header"><div class="logo"><div class="logo-mark">Z</div>
  <div><strong>Zaka Admin</strong><div class="muted small">Your Money. Your Opportunities.</div></div></div>
  <span><a class="btn smallbtn secondary" href="index.html">Customer app</a>
  <button class="btn smallbtn danger" id="exit">Exit admin</button></span></div>

  <div class="card wallet"><span class="muted">Approved loans total</span>
  <h1 style="margin-top:2px">${esc(L.formatBWP(outstanding))}</h1>
  <p class="small">${loans.length} application(s) · ${count('Submitted')} submitted · ${count('Under Review')} under review ·
  ${pendingPayments.length} payment(s) pending verification · ${pendingWithdrawals.length} withdrawal(s) pending processing<br>
  Loan fee ${esc(S.config.feePercent)}% is shown to customers and <strong>not collected</strong> — fee collection is disabled pending authorisation.</p></div>
  ${testDest?`<div class="notice"><strong>Test destination:</strong> the Orange Money receiving number is <strong>${esc(S.config.orangeReceivingNumber)}</strong>, a test destination. <strong>Do not send real money to this test number.</strong> Configure a verified receiving number below before accepting deposits.</div>`:''}

  <h2>Overview</h2><p class="muted small">Counts below are for the selected account; users list shows every separate account on this device.</p>
  <div class="grid">${stats.map(([k,v,sub])=>`<div class="card" style="margin:0">
  <div class="muted small">${esc(k)}</div><h2>${esc(v)}</h2><div class="muted small">${esc(sub)}</div></div>`).join('')}</div>

  <div class="card">${sectionHead('Users','Every separate account registered on this device. Select an account to manage its loans, payments, withdrawals and support. Identity stays Unverified until verification is completed.')}
  ${DB.accounts.length?DB.accounts.map(a=>`<div class="listitem"><div><strong>${esc(a.user.name)}</strong> <span class="pill warn">Identity Unverified</span>${a.id===S.id?' <span class="pill ok">Selected</span>':''}
  <div class="muted small">${esc(L.maskPhone(a.user.phone))} · ${esc(a.user.email||'no email')} · Wallet ${esc(L.formatBWP(a.wallet))}${a.user.orangeNumber?' · Orange '+esc(L.maskPhone(a.user.orangeNumber)):''}</div></div>
  <span>${a.suspended?pill('Suspended'):pill('Active')}
  <button class="btn smallbtn secondary" data-account="${esc(a.id)}">Manage</button>
  ${a.id===S.id?`<button class="btn smallbtn ${S.suspended?'':'danger'}" id="suspend">${S.suspended?'Unsuspend':'Suspend'} user</button>`:''}</span></div>`).join('')
  :'<p class="muted">No registered users yet on this device. Accounts appear here when people create them in the customer app.</p>'}</div>

  <div class="card">${sectionHead('Loan review','Approve, reject, or move applications to Under Review. Decisions are recorded locally; approval does not credit the wallet or disburse money by itself.')}
  ${loans.length?loans.map((l,i)=>`<div class="listitem"><div><strong>${esc(L.formatBWP(l.amount))}</strong> · ${esc(l.name||'')} · ${esc(l.purpose||'')}
  <div class="muted small">${esc(l.id)} · ${esc(fmtDate(l.date))} · fee ${esc(l.feePercent)}% shown, not collected</div></div>
  <span>${pill(l.status)}<button class="btn smallbtn" data-loan="${i}">Review</button></span></div>`).join('')
  :'<p class="muted">No loan applications.</p>'}
  <div id="loanDetail">${selectedLoan!=null&&loans[selectedLoan]?loanDetail(loans[selectedLoan],selectedLoan):''}</div></div>

  <div class="card">${sectionHead('Payments to verify','Deposits, transfers, bills, airtime, savings moves, repayments and rewards awaiting verification. Verifying applies the amount to the balance exactly once; rejecting changes nothing.')}
  ${pendingPayments.length?pendingPayments.map(t=>txRowAdmin(t,
    `<br><button class="btn smallbtn" data-verify="${esc(t.id)}">Verify</button>
     <button class="btn smallbtn danger" data-reject="${esc(t.id)}">Reject</button>`)).join('')
  :'<p class="muted">Nothing pending verification.</p>'}</div>

  <div class="card">${sectionHead('Withdrawals to process','Pending Processing requests. Processing deducts the balance (only if it still covers the amount); rejecting changes nothing. No money is sent by this screen itself — pay out through your verified channel, then process.')}
  ${pendingWithdrawals.length?pendingWithdrawals.map(t=>txRowAdmin(t,
    `<br><button class="btn smallbtn" data-process="${esc(t.id)}">Process withdrawal</button>
     <button class="btn smallbtn danger" data-reject="${esc(t.id)}">Reject</button>`)).join('')
  :'<p class="muted">No withdrawals pending processing.</p>'}</div>

  <div class="card">${sectionHead('Configuration','Receiving number, loan fee, joining-reward promotion and withdrawal minimum. Changes apply to the customer app on this device.')}
  <form id="configForm">
  <label>Orange Money receiving number<span class="hint">Shown to customers for deposits. Enter the 8 digits after +267 (267XXXXXXXX and +267XXXXXXXX are also accepted). 00000000 is a test destination — do not send real money to it.</span>
  <span class="phone-input"><span class="phone-prefix" aria-hidden="true">+267</span><input name="orangeReceivingNumber" type="tel" value="${esc(L.phoneLocalDigits(S.config.orangeReceivingNumber))}" inputmode="tel" autocomplete="tel-national" placeholder="71 092 161" maxlength="16" data-botswana-phone="1" aria-label="Orange Money receiving number, Botswana country code +267" required></span></label>
  <label>Loan fee % (shown transparently, not collected)<input name="feePercent" type="number" min="0" max="100" step="0.5" value="${esc(S.config.feePercent)}"></label>
  <div class="switch"><span>Joining reward promotion enabled<span class="hint" style="display:block">Off by default. When on, new accounts are credited the amount below at registration.</span></span>
  <input type="checkbox" name="promoEnabled" ${S.config.promoEnabled?'checked':''}></div>
  <label>Joining reward amount (P)<input name="promoAmount" type="number" min="0" step="1" value="${esc(S.config.promoAmount)}"></label>
  <label>Minimum withdrawal (P)<input name="withdrawalMin" type="number" min="0" step="1" value="${esc(S.config.withdrawalMin)}"></label>
  <label>Reward points per verified invite/code<input name="rewardAmount" type="number" min="0" step="1" value="${esc(S.config.rewardAmount)}"></label>
  <button class="btn">Save configuration</button></form></div>

  <div class="card">${sectionHead('Support inbox','Customer messages. Replies appear in the customer app thread.')}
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

  <div class="card">${sectionHead('Transaction history','All recorded requests and verified movements on this device.')}
  ${S.transactions.slice(0,50).map(t=>txRowAdmin(t)).join('')||'<p class="muted">No transactions found</p>'}</div>`;
  bind();
}

function loanDetail(l,i){
  const b=L.feeBreakdown(l.amount,l.feePercent);
  const rows=Object.entries(l).filter(([k])=>k!=='adminNote')
    .map(([k,v])=>`<tr><th>${esc(k)}</th><td>${esc(k==='omang'?L.mask(v):v)}</td></tr>`).join('');
  return `<div class="card" style="margin-bottom:0"><div class="header"><h3>Loan ${esc(l.id)}</h3>
  <span>${pill(l.status)}<button class="btn smallbtn secondary" data-close-loan="1">Close</button></span></div>
  <div class="notice">Fee ${esc(b.feePercent)}% = ${esc(L.formatBWP(b.fee))} — <strong>shown to the customer, not collected</strong>. Fee collection is disabled pending authorisation. Approving records the decision only; it does not credit the wallet or disburse funds.</div>
  <div style="overflow:auto"><table>${rows}</table></div>
  <form id="loanAction" data-i="${i}"><label>Status<select name="status">
  ${L.LOAN_STATUSES.map(s=>`<option ${l.status===s?'selected':''}>${s}</option>`).join('')}</select></label>
  <label>Admin note<textarea name="note" rows="2">${esc(l.adminNote||'')}</textarea></label>
  <button class="btn">Save status / note</button></form>
  <div class="row"><button class="btn" data-quick="Approved" data-i="${i}">Approve</button>
  <button class="btn secondary" data-quick="Under Review" data-i="${i}">Under Review</button>
  <button class="btn danger" data-quick="Rejected" data-i="${i}">Reject</button></div></div>`;
}
function setLoanStatus(i,status,note){
  const l=S.loans[i];if(!l)return;
  l.status=status;if(note!=null)l.adminNote=note;
  if(status==='Approved'&&!l.countedInLoanBalance){
    l.countedInLoanBalance=true;S.loanBalance=Math.round((S.loanBalance+Number(l.amount||0))*100)/100;}
  notify('Loan status updated',`${l.id}: ${status}`+
    (status==='Approved'?'. Disbursement is arranged separately after verification.':''));
  save();render();toast('Loan '+status);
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
    save();render();};
  document.querySelectorAll('[data-loan]').forEach(b=>b.onclick=()=>{selectedLoan=Number(b.dataset.loan);render();});
  document.querySelectorAll('[data-close-loan]').forEach(b=>b.onclick=()=>{selectedLoan=null;render();});
  document.querySelectorAll('[data-quick]').forEach(b=>b.onclick=()=>setLoanStatus(Number(b.dataset.i),b.dataset.quick));
  const la=$('#loanAction');
  if(la)la.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(la));
    setLoanStatus(Number(la.dataset.i),d.status,d.note);};
  document.querySelectorAll('[data-verify]').forEach(b=>b.onclick=()=>{
    const w=walletAdapter(),r=L.verifyTransaction(w,b.dataset.verify);
    if(!r.ok)return toast(r.error);
    applyVerifiedEffects(r.transaction);
    notify('Payment verified',`${r.transaction.type} · ${L.formatBWP(r.transaction.amount)} · Reference ${r.transaction.id}. New balance ${L.formatBWP(S.wallet)}.`);
    save();render();toast('Verified — balance '+L.formatBWP(S.wallet));});
  document.querySelectorAll('[data-process]').forEach(b=>b.onclick=()=>{
    const w=walletAdapter(),r=L.processWithdrawal(w,b.dataset.process);
    if(!r.ok)return toast(r.error);
    notify('Withdrawal processed',`${L.formatBWP(Math.abs(r.transaction.amount))} · Reference ${r.transaction.id}. New balance ${L.formatBWP(S.wallet)}.`);
    save();render();toast('Withdrawal processed — balance '+L.formatBWP(S.wallet));});
  document.querySelectorAll('[data-reject]').forEach(b=>b.onclick=()=>{
    const w=walletAdapter(),r=L.rejectTransaction(w,b.dataset.reject);
    if(!r.ok)return toast(r.error);
    notify('Request rejected',`${r.transaction.type} · Reference ${r.transaction.id}. Your balance was not changed.`);
    save();render();toast('Rejected — balance unchanged');});
  $('#replyForm').onsubmit=e=>{e.preventDefault();const text=new FormData(e.target).get('text');
    S.support.push({from:'admin',text,date:new Date().toISOString()});
    notify('Support reply',text);save();render();};
  $('#configForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));
    const receiving=String(d.orangeReceivingNumber||'00000000').trim()||'00000000';
    if(!L.isTestDestination(receiving)&&!L.isBotswanaPhone(receiving))
      return toast('Enter the 8 digits after +267, or 00000000 for the test destination.');
    S.config.orangeReceivingNumber=L.isTestDestination(receiving)?'00000000':L.normalisePhone(receiving);
    S.config.feePercent=Number(d.feePercent);
    S.config.promoEnabled=d.promoEnabled==='on';
    S.config.promoAmount=Number(d.promoAmount);
    S.config.withdrawalMin=Number(d.withdrawalMin);
    S.config.rewardAmount=Number(d.rewardAmount);
    save();render();toast('Configuration saved');};
  $('#broadcastForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));
    notify(d.title,d.body);save();render();toast('Notification sent');};
  document.querySelectorAll('[data-del]').forEach(sel=>sel.onchange=()=>{
    S.dataRequests[Number(sel.dataset.del)].status=sel.value;save();render();});
}
if('serviceWorker' in navigator){
  // Reload once when a new worker takes control so users never stay on a
  // stale cached build; skip the reload on first-ever install.
  const hadController=!!navigator.serviceWorker.controller;let swReloaded=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(hadController&&!swReloaded){swReloaded=true;window.location.reload();}
  });
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('service-worker.js?v=9',{updateViaCache:'none'})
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
