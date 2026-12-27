'use strict';
/* Pula Finance Botswana — TEST MODE / SANDBOX. Simulated money only.
   No real lending, Orange Money, banking licence or payments. PIN hashing here
   is a local demo only and is NOT production authentication. */
const L = window.PulaLogic;
const KEY = 'pula_sandbox_v1';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let view = 'welcome', showBalance = true, txFilter = 'All', transferDraft = {}, loanDraft = null, loanStep = 1, loanData = {}, currentLoanId = null, depositDraft = null, withdrawDraft = null;

function defaults(){return {user:null,pin:null,locked:false,suspended:false,wallet:0,loanBalance:0,savings:0,
 transactions:[],loans:[],goals:[],accounts:[],favourites:[],notifications:[],support:[],dataRequests:[],
 rewards:{code:'',points:0,history:[],invited:0},config:{feePercent:20,rewardAmount:50,welcomeBonus:100,withdrawalMin:200},
 settings:{language:'English',notifications:true,contacts:false,marketing:false,hideBalance:false},permissionsSeen:false};}
function load(){try{const d=defaults(),x=JSON.parse(localStorage.getItem(KEY))||{};const out=Object.assign(d,x);out.config=Object.assign(d.config,x.config||{});out.settings=Object.assign(d.settings,x.settings||{});return out;}catch{return defaults();}}
let S = load();
function save(){localStorage.setItem(KEY,JSON.stringify(S));}
function reload(){S=load();}
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3400);}
function modal(html){$('#modalRoot').innerHTML=`<div class="modal-back" data-action="modal-back"><div class="modal" role="dialog" aria-modal="true">${html}<button class="btn secondary" data-action="close-modal">Close</button></div></div>`;}
function closeModal(){$('#modalRoot').innerHTML='';}
function notify(title,body){S.notifications.unshift({id:L.reference('N'),title,body,read:false,date:new Date().toISOString()});}
function addTx(type,category,amount,status,desc,idempotencyKey){
 if(idempotencyKey){const old=S.transactions.find(t=>t.idempotencyKey===idempotencyKey);if(old)return old;}
 const t={id:L.reference(category&&category.startsWith('Demo')?'DEMO':'PF'),type,category,amount:Number(amount)||0,status:status||'Success',desc:desc||type,date:new Date().toISOString(),idempotencyKey:idempotencyKey||null};S.transactions.unshift(t);return t;}
function registeredOrange(){const a=S.accounts.find(x=>x.primary)||S.accounts[0];
 if(a)return{number:a.number,holder:a.holder||S.user?.name||''};
 return S.user?.orangeNumber?{number:S.user.orangeNumber,holder:S.user.orangeHolder||S.user.name}:null;}
function demoNotice(){return '<div class="notice"><strong>DEMO MODE:</strong> DEMO BWP balances, bonuses, deposits, withdrawals and fees are simulated, have no cash value, and are not redeemable or transferable as real money.</div>';}
async function hashPin(pin,salt){const data=new TextEncoder().encode(salt+':'+pin);const buf=await crypto.subtle.digest('SHA-256',data);return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');}
function initials(n){return String(n||'P F').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()||'PF';}
function statusPill(s){const c=/approved|success|disbursed|repaid|active|completed/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/pending|review|submitted/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
function logo(){return `<div class="logo"><div class="logo-mark">P</div><div><strong>Pula Finance</strong><div class="muted small">Botswana · TEST MODE</div></div></div>`;}
function field(label,name,type='text',val='',attrs=''){return `<label>${label}<input name="${name}" type="${type}" value="${esc(val)}" ${attrs}></label>`;}
function formData(form){return Object.fromEntries(new FormData(form).entries());}

const NAV=[['home','⌂','Home'],['transfer','⇄','Transfer'],['loans','▣','Loans'],['investments','↗','Investments'],['rewards','★','Rewards']];
function renderNav(){
  const nav=$('#bottomNav'); const show=S.user&&!S.locked&&!['welcome','register','login','forgot'].includes(view);
  nav.hidden=!show;
  nav.innerHTML=NAV.map(([v,ic,label])=>`<button class="${view===v?'active':''}" data-action="nav" data-view="${v}"><span>${ic}</span>${label}</button>`).join('');
}
function go(v){view=v;render();window.scrollTo(0,0);}
function render(){reload();renderNav();const app=$('#app');
  const views={welcome:vWelcome,register:vRegister,login:vLogin,forgot:vForgot,home:vHome,transfer:vTransfer,loans:vLoans,loanApply:vLoanApply,loanPay:vLoanPay,loanStatus:vLoanStatus,investments:vInvest,rewards:vRewards,profile:vProfile,accounts:vAccounts,transactions:vTx,notifications:vNotifications,help:vHelp,settings:vSettings,wallet:vWallet,deposit:vDeposit,withdraw:vWithdraw};
  if(S.user&&S.locked&&!['login','forgot'].includes(view)) view='login';
  app.innerHTML=(views[view]||vWelcome)(); bindForms();
}

/* ---------- Auth ---------- */
function vWelcome(){return `<div style="padding-top:36px">${logo()}
 <h1>Money, made simple in Botswana.</h1><p class="muted">Welcome to the Pula Finance <strong>TEST MODE sandbox</strong>. Explore simulated wallet, loans, savings and rewards with dummy data.</p>
 <div class="notice"><strong>Sandbox only:</strong> simulated money, no real lending, no Orange Money connection, no banking licence, and no upfront fee is ever collected here.</div>
 ${S.user?`<button class="btn" data-action="nav" data-view="login">Login with PIN</button>`:`<button class="btn" data-action="nav" data-view="register">Get Started</button><button class="btn secondary" data-action="nav" data-view="login">Login</button>`}
 <button class="btn ghost" data-action="load-demo">Load demo data (simulated)</button>
 <p class="muted small">Unverified sandbox profile — nothing here is shown as verified. Admin demo is separate at <a href="admin.html">admin.html</a>.</p></div>`;}
function vRegister(){return `${logo()}<h1>Create sandbox account</h1><p class="muted">Use dummy details. Phone format +267 followed by 8 digits.</p>
 <form id="registerForm">${field('Full name','name','text','','required placeholder="e.g. Demo User"')}
 ${field('Phone (+267)','phone','tel','+267','required inputmode="tel"')}
 ${field('Email (optional)','email','email')}
 ${field('Registered Orange Money number (+267)','orangeNumber','tel','+267','required inputmode="tel"')}
 ${field('Orange Money account holder name','orangeHolder','text','','required placeholder="Account holder (dummy accepted)"')}
 <div class="notice">New sandbox accounts receive a one-time <strong>P100.00 Welcome Bonus in DEMO BWP</strong>. It is fictional, has no cash value and cannot be withdrawn as real money.</div>
 <label>Create 4-digit PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
 <label>Confirm 4-digit PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
 <p class="muted small">PIN is hashed locally with SHA-256 + salt for this demo. This is not production authentication.</p>
 <button class="btn">Create TEST MODE account</button></form>
 <button class="btn secondary" data-action="nav" data-view="welcome">Back</button>`;}
function vLogin(){if(!S.user)return `${logo()}<h1>Login</h1><p class="muted">No sandbox account on this device yet.</p><button class="btn" data-action="nav" data-view="register">Get Started</button><button class="btn ghost" data-action="load-demo">Load demo data</button>`;
 return `${logo()}<h1>Welcome back, ${esc(S.user.name.split(' ')[0])}</h1><p class="muted">Enter your 4-digit PIN (TEST MODE). ${esc(L.maskPhone(S.user.phone))}</p>
 <form id="loginForm"><div class="pinrow">${[0,1,2,3].map(i=>`<input class="pinbox" name="p${i}" type="password" inputmode="numeric" maxlength="1" autocomplete="one-time-code" aria-label="PIN digit ${i+1}">`).join('')}</div>
 <button class="btn">Unlock</button></form>
 <button class="btn ghost" data-action="nav" data-view="forgot">Forgot PIN?</button>
 <button class="btn secondary" data-action="logout">Logout / use another account</button>`;}
function vForgot(){return `${logo()}<h1>Forgot PIN — demo recovery</h1><div class="notice">Sandbox recovery only. No SMS is sent and no identity is verified.</div>
 <form id="forgotForm">${field('Phone (+267)','phone','tel',S.user?.phone||'+267','required')}
 <label>New 4-digit PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
 <label>Confirm new PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
 <button class="btn">Reset PIN (simulated)</button></form><button class="btn secondary" data-action="nav" data-view="login">Back to login</button>`;}

/* ---------- Home ---------- */
function header(){const unread=S.notifications.filter(n=>!n.read).length;return `<div class="header">${logo()}<div class="row" style="flex:0 0 auto">
 <button class="iconbtn" data-action="nav" data-view="notifications" aria-label="Notifications">🔔${unread?`<span class="badge">${unread}</span>`:''}</button>
 <button class="avatar" data-action="nav" data-view="profile" aria-label="Profile">${esc(initials(S.user.name))}</button></div></div>`;}
function vHome(){const u=S.user;const latest=S.loans[0];const dateStr=new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
 const hour=new Date().getHours();const greet=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
 return `${header()}
 <p class="muted small" style="margin:16px 0 2px">${esc(dateStr)}</p>
 <h1 style="margin-top:2px">${greet}, ${esc(u.name.split(' ')[0])}</h1>
 <p class="muted" style="margin-top:0">Dumela · <span class="pill warn">Unverified sandbox</span></p>
 ${S.suspended?'<div class="notice">This sandbox account is suspended by the demo admin. Actions are simulated and may be blocked.</div>':''}
 <div class="card wallet"><div class="row"><span class="muted">Wallet balance · DEMO BWP (simulated, no cash value)</span><button class="btn smallbtn secondary" data-action="toggle-balance" aria-label="Show or hide balance">${showBalance&&!S.settings.hideBalance?'Hide':'Show'}</button></div>
 <div class="balance">${showBalance&&!S.settings.hideBalance?L.formatBWP(S.wallet):'BWP ••••••'}</div>
 <p class="muted small" style="margin-top:0">TEST MODE — demo balance from this browser only, not real money.</p>
 <div class="row"><button class="btn" data-action="add-money">Add Money</button><button class="btn secondary" data-action="nav" data-view="withdraw">Withdraw</button></div>
 <div class="row"><button class="btn secondary" data-action="nav" data-view="wallet">Wallet Details</button><button class="btn secondary" data-action="nav" data-view="transfer">Send Money</button></div>
 <button class="btn ghost" data-action="nav" data-view="transactions">Transaction history</button></div>
 <h2>Quick actions</h2><div class="grid4">
 ${[['orange','🟠','Orange Money'],['bills','🧾','Pay Bills'],['airtime','📱','Buy Airtime'],['accounts-nav','🏦','Financial Accounts']].map(([a,i,t])=>`<button class="quick" data-action="${a}"><b>${i}</b>${t}</button>`).join('')}</div>
 <h2 style="margin-top:22px">Financial overview</h2>
 <div class="overview">
  <div class="card stat"><div class="muted small">Outstanding loan (simulated)</div><h2>${L.formatBWP(S.loanBalance)}</h2></div>
  <div class="card stat"><div class="muted small">Loan application status</div><p>${latest?statusPill(displayStatus(latest.status)):'<span class="muted">No application yet</span>'}</p>${latest?`<button class="btn smallbtn secondary" data-action="loan-status" data-id="${esc(latest.id)}">View status</button>`:''}</div>
  <div class="card stat"><div class="muted small">Savings (simulated)</div><h2>${L.formatBWP(S.savings)}</h2></div>
  <div class="card stat"><div class="muted small">Total rewards (simulated)</div><h2>${Number(S.rewards.points||0).toLocaleString()} pts</h2></div>
 </div>
 <div class="card offer"><div class="eyebrow muted small">SIMULATED LOAN OFFER · TEST MODE</div>
 <h2>Need a boost this month?</h2><p class="muted">Explore a simulated loan of up to <strong style="color:#fff">BWP 10,000.00</strong> in the sandbox. This is not a real offer, approval or disbursement, and no fee is collected.</p>
 <button class="btn" data-action="nav" data-view="loanApply">Apply for Loan</button></div>
 <div class="card"><h3>Recent activity</h3>${S.transactions.slice(0,4).map(txRow).join('')||'<div class="empty"><span class="big">🧾</span>No transactions found</div>'}
 <button class="btn secondary" data-action="nav" data-view="transactions">View all transactions</button></div>`;}
function displayStatus(st){return st==='Pending'?'Submitted':st==='Approved'?'Approved (simulated)':st==='Rejected'?'Rejected (simulated)':st;}
function txRow(t){return `<div class="listitem"><div><strong>${esc(t.type)}</strong><div class="muted small">${esc(t.desc)} · ${new Date(t.date).toLocaleString()}<br>${esc(t.id)} · ${esc(t.category)}</div></div><div style="text-align:right"><strong>${L.formatBWP(t.amount)}</strong><br>${statusPill(t.status)}</div></div>`;}

/* ---------- Demo wallet ---------- */
function vWallet(){const b=L.walletBreakdown(S.transactions);const rows=[
 ['Available demo balance',S.wallet],['Welcome Bonus',b.welcomeBonus],['Demo deposits',b.deposits],
 ['Demo withdrawals',b.withdrawals],['Loan fee simulations',b.loanFees],['Loan disbursement simulations',b.disbursements]];
 return `<h1>Demo Wallet</h1>${demoNotice()}
 <div class="card wallet"><span class="muted">Available balance · DEMO BWP</span><div class="balance">${L.formatBWP(S.wallet)}</div>
 <div class="row"><button class="btn" data-action="add-money">Add Money</button><button class="btn secondary" data-action="nav" data-view="withdraw">Withdraw</button></div></div>
 <div class="card"><h2>Wallet breakdown</h2>${rows.map(([k,v])=>`<div class="listitem"><span>${k}</span><strong>${L.formatBWP(v)}</strong></div>`).join('')}
 <button class="btn secondary" data-action="nav" data-view="transactions">Transaction history</button></div>`;}
function vDeposit(){if(!depositDraft)depositDraft={reference:L.reference('DEMO-DEP'),amount:''};
 return `<h1>Add Money — Demo Deposit</h1>${demoNotice()}
 <div class="demo-pay"><div class="orange-brand"><div class="orange-mark">O</div><div><strong>Orange Money</strong><div class="muted small">Demo instruction screen · Pula Finance TEST MODE</div></div></div>
 <h2 style="text-align:center">DEMO MODE: This is a fictional payment destination. Do not send real money. No actual Orange Money transaction will occur.</h2>
 <div class="muted small" style="text-align:center">Demo recipient placeholder</div><div class="recipient">00000000</div>
 <div class="listitem"><span class="muted">Unique demo deposit reference</span><strong>${esc(depositDraft.reference)}</strong></div>
 <form id="depositForm">${field('Deposit amount (DEMO BWP)','amount','number',depositDraft.amount,'required min="1" step="0.01" inputmode="decimal"')}
 <p class="muted"><strong>Instructions:</strong> do not open Orange Money and do not send money anywhere. Confirming only credits simulated DEMO BWP inside this sandbox.</p>
 <button class="btn" id="depositBtn">Confirm Demo Deposit</button></form>
 <button class="btn secondary" data-action="nav" data-view="wallet">Back to Wallet</button></div>`;}
function vWithdraw(){const reg=registeredOrange();const min=S.config.withdrawalMin||200;
 return `<h1>Demo Withdrawal</h1>${demoNotice()}
 <div class="card"><h2>Withdraw to Orange Money (simulated)</h2>
 ${reg?`<div class="listitem"><span>Registered Orange Money number</span><strong>${esc(L.maskPhone(reg.number))}</strong></div>
 <div class="listitem"><span>Account holder</span><strong>${esc(reg.holder)}</strong></div>`
 :'<div class="notice">No registered Orange Money number yet. Add one in Financial Accounts first.</div>'}
 <div class="listitem"><span>Available DEMO BWP balance</span><strong>${L.formatBWP(S.wallet)}</strong></div>
 <p class="muted">Minimum withdrawal amount: <strong>${L.formatBWP(min)}</strong>. Only your registered Orange Money number can be selected.</p>
 <form id="withdrawForm"><label>Destination<select name="destination" ${reg?'':'disabled'}><option value="registered">Orange Money · ${reg?esc(L.maskPhone(reg.number)):'none registered'}</option></select></label>
 ${field('Withdrawal amount (DEMO BWP)','amount','number','','required min="'+min+'" step="0.01" inputmode="decimal"')}
 <button class="btn" ${reg?'':'disabled'}>Review demo withdrawal</button></form>
 <p class="muted"><strong>Not redeemable for cash:</strong> demo withdrawals are simulated only. No money will be sent to the registered phone number and Orange Money is not connected.</p>
 <button class="btn secondary" data-action="nav" data-view="accounts">Manage registered number</button></div>`;}
function reviewWithdraw(amount){const reg=registeredOrange();withdrawDraft={amount:Number(amount),reference:L.reference('DEMO-WD')};
 modal(`<h2>Review demo withdrawal</h2>${demoNotice()}
 <div class="listitem"><span>Destination</span><strong>Orange Money · ${esc(L.maskPhone(reg.number))}</strong></div>
 <div class="listitem"><span>Amount</span><strong>${L.formatBWP(withdrawDraft.amount)} DEMO BWP</strong></div>
 <div class="listitem"><span>Transaction reference</span><strong>${esc(withdrawDraft.reference)}</strong></div>
 <p class="muted">Simulated only — not redeemable for cash and no money will be sent to ${esc(L.maskPhone(reg.number))}.</p>
 <button class="btn" data-action="confirm-withdraw">Confirm Demo Withdrawal</button>`);}

/* ---------- Transfer ---------- */
function vTransfer(){
 if(!S.permissionsSeen)return `<h1>Permissions</h1><div class="card"><h3>Contacts & notifications</h3>
 <p class="muted">In this sandbox we do not access your real contacts. Permission choices are stored only in this browser. Notifications are simulated in-app only.</p>
 <div class="switch"><span>Contacts (simulated choice)</span><input type="checkbox" id="permContacts"></div>
 <div class="switch"><span>Notifications (simulated)</span><input type="checkbox" id="permNotif" checked></div>
 <button class="btn" data-action="perm-continue">Continue</button><button class="btn secondary" data-action="perm-skip">Skip</button>
 <p class="muted small">Privacy: dummy data stays in localStorage on this device in TEST MODE.</p></div>`;
 const favs=S.favourites.map((f,i)=>`<option value="${esc(f.number)}">${esc(f.name)} — ${esc(L.maskPhone(f.number))}</option>`).join('');
 return `<h1>Transfer</h1><p class="muted">Simulated Orange Money-style transfer. No real money moves and no Orange Money connection exists.</p>
 <div class="card"><p>Wallet: <strong>${L.formatBWP(S.wallet)}</strong> (simulated)</p>
 <form id="transferForm"><label>Saved beneficiary<select name="beneficiary"><option value="">Choose saved beneficiary…</option>${favs}</select></label>
 ${field('Recipient Orange Money number (+267)','number','tel',transferDraft.number||'+267','required')}
 ${field('Amount (BWP)','amount','number',transferDraft.amount||'','required min="1" step="0.01"')}
 ${field('Description','description','text',transferDraft.description||'','placeholder="Optional"')}
 <p class="muted small">Sandbox outcome rule: insufficient balance = failed · amount over BWP 5,000 = pending · otherwise success.</p>
 <button class="btn">Review transfer</button></form></div>`;}
function reviewTransfer(d){transferDraft=d;modal(`<h2>Review transfer</h2><p class="muted">TEST MODE simulation — confirm to simulate.</p>
 <div class="listitem"><span>To</span><strong>${esc(L.normalisePhone(d.beneficiary||d.number))}</strong></div>
 <div class="listitem"><span>Amount</span><strong>${L.formatBWP(d.amount)}</strong></div>
 <div class="listitem"><span>Description</span><span>${esc(d.description||'—')}</span></div>
 <button class="btn" data-action="confirm-transfer">Confirm simulated transfer</button>`);}

/* ---------- Loans ---------- */
function vLoans(){const prev=S.loans[0];return `<h1>Loans</h1><p class="muted">TEST MODE simulated lending only. No real loan, disbursement or fee collection.</p>
 <div class="card wallet"><span>Loan balance (simulated)</span><h1>${L.formatBWP(S.loanBalance)}</h1>
 <p>Indicative sandbox offer: up to <strong>BWP 10,000.00</strong> (not a real offer or approval)</p>
 <button class="btn secondary" data-action="nav" data-view="loanApply">${prev?'Apply Again':'Apply Now'}</button></div>
 <div class="card"><h3>Previous loans & repayment</h3>${S.loans.length?S.loans.map(loanRow).join(''):'<p class="muted">No previous simulated loans yet.</p>'}
 ${S.loanBalance>0?`<form id="repayForm">${field('Repay amount (BWP, simulated)','amount','number','','required min="1" step="0.01"')}<button class="btn">Simulate repayment</button></form>`:''}</div>
 <div class="card"><h3>Statuses explained</h3><p>${['Submitted','Under Review','Demo Payment Completed','Approved (simulated)','Rejected (simulated)'].map(statusPill).join(' ')}</p>
 <p class="muted small">Demo admin can change status in admin.html. “Disbursed” here only credits the simulated wallet.</p></div>`;}
function loanRow(l){const b=L.feeBreakdown(l.amount,l.feePercent);return `<div class="listitem"><div><strong>${L.formatBWP(l.amount)}</strong> · ${esc(l.purpose||'General')}
 <div class="muted small">${esc(l.id)} · ${new Date(l.date).toLocaleDateString()} · ${esc(l.period||'')} · demo fee ${b.feePercent}% (${L.formatBWP(b.fee)}, simulation only)</div>
 ${l.adminNote?`<div class="small">Admin note: ${esc(l.adminNote)}</div>`:''}</div>
 <span style="text-align:right">${statusPill(displayStatus(l.status))}<br><button class="btn smallbtn secondary" data-action="loan-status" data-id="${esc(l.id)}">Status</button></span></div>`;}
const LOAN_STEPS=['Personal information','Omang information','Employment & income','Orange Money details','Loan amount & period','Review application','Submit application'];
function loanField(label,name,type,val,hint,attrs){return `<label>${label}${hint?`<span class="hint">${hint}</span>`:''}<input name="${name}" type="${type||'text'}" value="${esc(val??'')}" ${attrs||''}></label>`;}
function vLoanApply(){const pct=S.config.feePercent,d=loanData,u=S.user;
 const stepsBar=`<div class="steps" aria-hidden="true">${LOAN_STEPS.map((_,i)=>`<i class="${i<loanStep?'done':''}"></i>`).join('')}</div>
 <p class="muted small">Step ${loanStep} of 7 · ${LOAN_STEPS[loanStep-1]}</p>
 <div class="progress" role="progressbar" aria-valuenow="${loanStep}" aria-valuemin="1" aria-valuemax="7"><i style="width:${loanStep/7*100}%"></i></div>`;
 let body='';
 if(loanStep===1)body=`<h2>Personal information</h2><p class="muted">Dummy details are accepted in TEST MODE and stay unverified.</p>
  ${loanField('Full name *','name','text',d.name??u.name,'Required for the demo record','required')}
  ${loanField('Date of birth','dob','date',d.dob??u.dob??'')}
  <label>Gender<select name="gender">${['Prefer not to say','Female','Male','Other'].map(o=>`<option ${d.gender===o?'selected':''}>${o}</option>`).join('')}</select></label>
  ${loanField('Phone *','phone','tel',d.phone??u.phone,'Botswana +267 — dummy numbers accepted in sandbox','required inputmode="tel"')}
  ${loanField('Alternative phone','altPhone','tel',d.altPhone||'','','inputmode="tel"')}
  ${loanField('Email address','email','email',d.email??u.email??'')}
  ${loanField('Residential address','address','text',d.address||'')}
  ${loanField('City / village','city','text',d.city||'')}
  <label>Marital status<select name="marital">${['Single','Married','Divorced','Widowed','Prefer not to say'].map(o=>`<option ${d.marital===o?'selected':''}>${o}</option>`).join('')}</select></label>`;
 else if(loanStep===2)body=`<h2>Omang information</h2><div class="notice"><strong>Unverified test data.</strong> Enter any dummy Omang number for testing — incomplete or incorrect values are accepted in the sandbox and are never shown as verified identity.</div>
  ${loanField('Omang number (dummy accepted)','omang','text',d.omang??u.omang??'','Stored masked in profile views','inputmode="numeric" autocomplete="off"')}`;
 else if(loanStep===3)body=`<h2>Employment & income</h2><p class="muted">Used only for this simulated application record.</p>
  <label>Employment status<select name="employmentStatus">${['Employed','Self-employed','Unemployed','Student','Other'].map(o=>`<option ${d.employmentStatus===o?'selected':''}>${o}</option>`).join('')}</select></label>
  ${loanField('Employer name','employer','text',d.employer||'')}
  ${loanField('Monthly income (BWP)','income','number',d.income||'','','min="0" step="0.01" inputmode="decimal"')}
  ${loanField('Occupation','occupation','text',d.occupation||'')}
  ${loanField('Employment duration','duration','text',d.duration||'','e.g. 2 years')}
  ${loanField('Source of income','incomeSource','text',d.incomeSource||'')}`;
 else if(loanStep===4)body=`<h2>Orange Money details</h2><div class="info">Simulated only — Pula Finance is <strong>not connected to Orange Money</strong> in this demo and no real account is checked.</div>
  ${loanField('Orange Money phone number','mmNumber','tel',d.mmNumber??u.phone,'Dummy numbers accepted in sandbox','inputmode="tel"')}
  ${loanField('Account holder name','mmHolder','text',d.mmHolder??u.name)}`;
 else if(loanStep===5)body=`<h2>Loan amount & repayment period</h2>
  ${loanField('Requested loan amount (BWP) *','amount','number',d.amount||'','Minimum BWP 50 in this demo','required min="50" step="0.01" inputmode="decimal" id="loanAmount"')}
  <label>Loan purpose<select name="purpose">${['Personal','Business','Education','Medical','Home','Other'].map(o=>`<option ${d.purpose===o?'selected':''}>${o}</option>`).join('')}</select></label>
  <label>Preferred repayment period<select name="period">${['1 month','3 months','6 months','12 months'].map(o=>`<option ${d.period===o?'selected':''}>${o}</option>`).join('')}</select></label>
  <div id="feeBox" class="notice">${d.amount?feeText(d.amount):`Enter an amount to see the transparent ${pct}% demo fee simulation. Simulation only — no real money is required or collected.`}</div>`;
 else if(loanStep===6){const b=L.feeBreakdown(d.amount,pct);body=`<h2>Review application</h2><p class="muted">Check your demo application before submitting. Identity remains <strong>unverified test data</strong>.</p>
  ${[['Full name',d.name],['Phone',d.phone],['Omang (masked)',L.mask(d.omang)],['City / village',d.city||'—'],['Employment',d.employmentStatus||'—'],['Monthly income',d.income?L.formatBWP(d.income):'—'],['Orange Money number',d.mmNumber||'—'],['Purpose',d.purpose||'Personal'],['Repayment period',d.period||'1 month']].map(([k,v])=>`<div class="listitem"><span class="muted">${k}</span><strong>${esc(v||'—')}</strong></div>`).join('')}
  <div class="notice" style="margin-top:14px">Requested loan: <strong>${L.formatBWP(b.amount)}</strong><br>Demo processing fee: <strong>${b.feePercent}%</strong> · Demo fee amount: <strong>${L.formatBWP(b.fee)}</strong><br>Total requested loan: <strong>${L.formatBWP(b.amount)}</strong><br><span class="small">Fee is a simulation display only. No real payment will be requested.</span></div>`;}
 else body=`<h2>Submit application</h2><div class="info">Submitting creates a <strong>simulated</strong> application record in this browser with status <strong>Submitted</strong>. It is not a real loan application, approval or disbursement, and no fee is collected.</div>
  <p class="muted">Next you will see the application summary and a clearly labelled demo payment simulation screen. Completing it does <strong>not</strong> guarantee approval.</p>`;
 const last=loanStep===7;
 return `<h1>Loan application</h1><div class="notice"><strong>TEST MODE / DEMO:</strong> simulated lending only. Dummy or incomplete Omang and phone details are accepted and marked unverified.</div>
 ${stepsBar}<form id="loanStepForm" novalidate><div class="card">${body}<p class="field-error" id="loanError" role="alert"></p></div>
 <div class="row">${loanStep>1?'<button type="button" class="btn secondary" data-action="loan-prev">Previous</button>':'<button type="button" class="btn secondary" data-action="nav" data-view="loans">Back to Loans</button>'}
 <button class="btn" id="loanNextBtn">${last?'Submit application':loanStep===6?'Continue to submit':'Continue'}</button></div></form>`;}
function feeText(amount){const b=L.feeBreakdown(amount,S.config.feePercent);
 return `Requested loan <strong>${L.formatBWP(b.amount)}</strong> · Demo fee ${b.feePercent}% = <strong>${L.formatBWP(b.fee)}</strong> · Total requested loan <strong>${L.formatBWP(b.amount)}</strong>.<br><strong>Simulation only — DEMO PAYMENT, no real money required.</strong>`;}
function currentLoan(){return S.loans.find(l=>l.id===currentLoanId)||S.loans[0];}
function vLoanPay(){const l=currentLoan();if(!l)return `<h1>Demo payment</h1><div class="card empty"><span class="big">🧾</span>No application found.<button class="btn" data-action="nav" data-view="loanApply">Apply for Loan</button></div>`;
 const b=L.feeBreakdown(l.amount,l.feePercent);const done=l.demoPayment&&l.demoPayment.status==='Completed (simulated)';
 return `<h1>Application summary</h1>
 <div class="card"><div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
 <div class="listitem"><span class="muted">Requested loan</span><strong>${L.formatBWP(b.amount)}</strong></div>
 <div class="listitem"><span class="muted">Demo processing fee</span><strong>${b.feePercent}%</strong></div>
 <div class="listitem"><span class="muted">Demo fee amount</span><strong>${L.formatBWP(b.fee)}</strong></div>
 <div class="listitem"><span class="muted">Total requested loan</span><strong>${L.formatBWP(b.amount)}</strong></div>
 <div class="listitem"><span class="muted">Status</span>${statusPill(displayStatus(l.status))}</div></div>
 <div class="demo-pay"><div class="orange-brand"><div class="orange-mark">O</div><div><strong>Orange Money</strong><div class="muted small">Demo instruction screen · Pula Finance TEST MODE</div></div></div>
 <h2 style="text-align:center;margin-top:18px">DEMO PAYMENT — NO REAL MONEY REQUIRED</h2>
 <p style="text-align:center"><strong>Test recipient only. This number is not an active Orange Money account. Do not send actual money.</strong></p>
 <div class="muted small" style="text-align:center">Demo recipient number</div><div class="recipient">00000000</div>
 <div class="listitem"><span class="muted">Payment amount (simulated)</span><strong>${L.formatBWP(b.fee)}</strong></div>
 <div class="listitem"><span class="muted">Payment reference</span><strong>${esc(l.id)}</strong></div>
 <div class="listitem"><span class="muted">Available DEMO BWP wallet balance</span><strong>${L.formatBWP(S.wallet)}</strong></div>
 <p class="muted"><strong>Pay from demo wallet:</strong> confirming deducts the simulated fee from your DEMO BWP wallet balance only. It is not a real payment and not a condition for obtaining an actual loan. Do not open Orange Money and do not send money anywhere. This does not guarantee loan approval.</p>
 ${!done&&S.wallet<b.fee?`<div class="notice"><strong>Insufficient DEMO BWP balance.</strong> You need ${L.formatBWP(b.fee-S.wallet)} more simulated DEMO BWP. Add a demo deposit first — no real money is required.</div>
 <button class="btn" data-action="add-money">Add Money (demo deposit)</button>`:''}
 ${done?`<div class="info">Demo payment already simulated. Reference <strong>${esc(l.demoPayment.reference)}</strong>.</div>
 <button class="btn" data-action="loan-status" data-id="${esc(l.id)}">View application status</button>`
 :`<button class="btn" data-action="confirm-demo-payment" id="demoPayBtn" ${S.wallet<b.fee?'disabled':''}>Confirm Demo Payment from Wallet</button>`}
 <button class="btn secondary" data-action="nav" data-view="loans">Back to Application</button></div>`;}
function vLoanStatus(){const l=currentLoan();if(!l)return `<h1>Loan status</h1><div class="card empty"><span class="big">▣</span>No simulated application yet.<button class="btn" data-action="nav" data-view="loanApply">Apply for Loan</button></div>`;
 const b=L.feeBreakdown(l.amount,l.feePercent);const st=displayStatus(l.status);
 const flow=['Submitted','Under Review','Demo Payment Completed','Approved (simulated)'];
 const idx=l.status==='Rejected'||l.status==='Rejected (simulated)'?-1:Math.max(0,flow.indexOf(st));
 return `<h1>Application status</h1><p class="muted">TEST MODE simulated application — not a real loan decision.</p>
 <div class="card"><div class="successicon">${st.includes('Rejected')?'✕':st.includes('Approved')?'✓':'◷'}</div>
 <h2 style="text-align:center">${esc(st)}</h2>
 <div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
 <div class="listitem"><span class="muted">Requested amount</span><strong>${L.formatBWP(l.amount)}</strong></div>
 <div class="listitem"><span class="muted">Demo fee (${b.feePercent}%)</span><strong>${L.formatBWP(b.fee)}</strong></div>
 <div class="listitem"><span class="muted">Demo fee status</span><strong>${l.demoPayment?esc(l.demoPayment.status):'Not simulated yet'}</strong></div>
 ${l.demoPayment?`<div class="listitem"><span class="muted">Demo payment reference</span><strong>${esc(l.demoPayment.reference)}</strong></div>`:''}
 <div class="listitem"><span class="muted">Submission date</span><strong>${new Date(l.date).toLocaleString()}</strong></div>
 ${l.adminNote?`<div class="listitem"><span class="muted">Admin note</span><span>${esc(l.adminNote)}</span></div>`:''}</div>
 <div class="card timeline"><h3>Progress</h3>${flow.map((f,i)=>`<div class="listitem"><span>${i<=idx?'●':'○'} ${f}</span>${i===idx?statusPill('Current'):''}</div>`).join('')}
 ${idx===-1?`<div class="listitem"><span>✕ Rejected (simulated)</span>${statusPill(st)}</div>`:''}
 <p class="muted"><strong>Next steps:</strong> a demo admin can review this test application in admin.html and change its simulated status. No real money, approval or disbursement is involved.</p></div>
 ${!l.demoPayment?`<button class="btn" data-action="loan-pay" data-id="${esc(l.id)}">Continue to demo payment</button>`:''}
 <button class="btn secondary" data-action="nav" data-view="loans">Back to Loans</button>`;}

/* ---------- Investments / Rewards ---------- */
function vInvest(){return `<h1>Investments & savings</h1><p class="muted">Simulated savings goals. <strong>No guaranteed returns</strong> — calculator is illustrative only and not financial advice.</p>
 <div class="card wallet"><span>Savings balance (simulated)</span><h1>${L.formatBWP(S.savings)}</h1>
 <div class="row"><button class="btn secondary" data-action="savings-deposit">Deposit</button><button class="btn secondary" data-action="savings-withdraw">Withdraw</button></div></div>
 <div class="card"><h2>Savings goals</h2>${S.goals.length?S.goals.map((g,i)=>`<div class="listitem"><div><strong>${esc(g.name)}</strong><div class="muted small">${L.formatBWP(g.saved)} of ${L.formatBWP(g.target)} · ${g.target?Math.min(100,Math.round(g.saved/g.target*100)):0}%</div></div>
 <span><button class="btn smallbtn" data-action="goal-add" data-i="${i}">Add</button><button class="btn smallbtn secondary" data-action="goal-edit" data-i="${i}">Edit</button><button class="btn smallbtn danger" data-action="goal-delete" data-i="${i}">Delete</button></span></div>`).join(''):'<p class="muted">No goals yet.</p>'}
 <form id="goalForm">${field('Goal name','name','text','','required placeholder="e.g. School fees"')}${field('Target (BWP)','target','number','','required min="1"')}<button class="btn">Create goal</button></form></div>
 <div class="card"><h2>Returns calculator</h2><form id="calcForm">${field('Starting amount (BWP)','principal','number','1000')}${field('Monthly saving (BWP)','monthly','number','200')}${field('Months','months','number','12')}${field('Assumed annual rate % (illustrative)','rate','number','5')}<button class="btn">Calculate</button></form><div id="calcOut"></div>
 <p class="muted small">Disclaimer: projections are hypothetical, not guaranteed, and this sandbox does not invest real money.</p></div>
 <div class="card"><h2>History</h2>${S.transactions.filter(t=>['Savings','Investments'].includes(t.category)).map(txRow).join('')||'<p class="muted">No transactions found</p>'}</div>`;}
function vRewards(){if(!S.rewards.code){S.rewards.code='PULA-'+initials(S.user.name)+'-'+Math.random().toString(36).slice(2,7).toUpperCase();save();}
 return `<h1>Rewards</h1><p class="muted">Simulated rewards only — points have no cash value in TEST MODE.</p>
 <div class="card wallet"><span>Reward points</span><h1>${S.rewards.points}</h1><p>Invited (simulated): ${S.rewards.invited} · Reward per invite: ${S.config.rewardAmount} points (admin-configurable)</p></div>
 <div class="card"><h3>Your invitation code</h3><h2>${esc(S.rewards.code)}</h2>
 <button class="btn" data-action="copy-code">Copy invitation code</button>
 <button class="btn secondary" data-action="invite">Invite a friend (simulated)</button></div>
 <div class="card"><h3>Redeem a code</h3><form id="redeemForm">${field('Invitation / reward code','code','text','','required placeholder="Try PULA-DEMO"')}<button class="btn">Redeem (simulated)</button></form></div>
 <div class="card"><h3>Reward history</h3>${S.rewards.history.length?S.rewards.history.map(h=>`<div class="listitem"><span>${esc(h.label)}<div class="muted small">${new Date(h.date).toLocaleString()}</div></span><strong>+${h.points}</strong></div>`).join(''):'<p class="muted">No rewards yet.</p>'}</div>`;}

/* ---------- Profile / accounts / tx / notifications ---------- */
function vProfile(){const u=S.user;return `<div class="header"><div class="row"><div class="avatar">${esc(initials(u.name))}</div><div><h2>${esc(u.name)}</h2><div class="muted">@${esc(u.username||'sandbox.user')} · Unverified</div></div></div></div>
 <div class="card"><div class="listitem"><span>Date of birth</span><span>${esc(u.dob||'Not provided')}</span></div>
 <div class="listitem"><span>Omang</span><span>${esc(L.mask(u.omang||''))}</span></div>
 <div class="listitem"><span>Email</span><span>${esc(u.email||'Not provided')}</span></div>
 <div class="listitem"><span>Phone</span><span>${esc(L.maskPhone(u.phone))}</span></div>
 <div class="listitem"><span>Registered Orange Money</span><span>${registeredOrange()?esc(L.maskPhone(registeredOrange().number)):'Not set'}</span></div></div>
 <div class="card"><button class="btn secondary" data-action="edit-profile">👤 Profile</button>${[['accounts','🏦 Financial Accounts'],['transactions','🧾 Transactions'],['help','❓ Help'],['rewards','★ Rewards'],['settings','⚙ App Settings']].map(([v,t])=>`<button class="btn secondary" data-action="nav" data-view="${v}">${t}</button>`).join('')}
 <button class="btn" data-action="lock">Close and Lock</button><button class="btn danger" data-action="logout">Logout</button></div>`;}
function vAccounts(){const reg=registeredOrange();return `<h1>Financial Accounts</h1><p class="muted">Simulated accounts only, stored locally. DEMO BWP has no cash value.</p>
 <div class="card"><h2>Registered Orange Money account</h2>
 ${reg?`<div class="listitem"><span>Number</span><strong>${esc(L.maskPhone(reg.number))}</strong></div>
 <div class="listitem"><span>Account holder</span><strong>${esc(reg.holder)}</strong></div>
 <div class="listitem"><span>Country code</span><strong>+267</strong></div>`
 :'<p class="muted">No registered Orange Money number yet.</p>'}
 <p class="muted small">Demo withdrawals can only go to this registered number (masked). Updating it requires your sandbox PIN.</p>
 <button class="btn" data-action="update-orange">Update registered Orange Money number</button></div>
 <div class="card"><h2>Mobile money accounts</h2>${S.accounts.length?S.accounts.map((a,i)=>`<div class="listitem"><div><strong>${esc(a.label)}</strong> ${a.primary?'<span class="pill ok">Primary</span>':''}<div class="muted small">${esc(L.maskPhone(a.number))} · ${esc(a.holder||'')}</div></div>
 <span><button class="btn smallbtn" data-action="account-primary" data-i="${i}">Make primary</button><button class="btn smallbtn secondary" data-action="account-edit" data-i="${i}">Edit</button><button class="btn smallbtn danger" data-action="account-delete" data-i="${i}">Delete</button></span></div>`).join(''):'<p class="muted">No mobile money accounts yet.</p>'}
 <form id="accountForm">${field('Label','label','text','','required placeholder="e.g. My Orange Money (simulated)"')}${field('Number (+267)','number','tel','+267','required')}${field('Holder name','holder','text',S.user.name)}<button class="btn">Add simulated account</button></form></div>
 <div class="card"><h2>Favourite recipients</h2>${S.favourites.length?S.favourites.map((f,i)=>`<div class="listitem"><div><strong>${esc(f.name)}</strong><div class="muted small">${esc(L.maskPhone(f.number))}</div></div><span><button class="btn smallbtn" data-action="fav-use" data-i="${i}">Transfer</button><button class="btn smallbtn secondary" data-action="fav-edit" data-i="${i}">Edit</button><button class="btn smallbtn danger" data-action="fav-delete" data-i="${i}">Delete</button></span></div>`).join(''):'<p class="muted">No favourites yet. Favourites appear in Transfer.</p>'}
 <form id="favForm">${field('Favourite name','name','text','','required')}${field('Number (+267)','number','tel','+267','required')}<button class="btn">Add favourite</button></form></div>
 <div class="card"><h2>Pula Finance bank account</h2><div class="notice"><strong>Not available.</strong> Pula Finance in this sandbox has no banking licence and does not offer a real bank account. This section is honest placeholder information only.</div></div>`;}
function vTx(){const cats=['All',...L.TX_CATEGORIES,'Loans','Bills','Savings','Investments'];
 return `<h1>Transactions</h1><p class="muted">Simulated DEMO BWP history with references. No cash value.</p>
 <div class="card"><label>Search<input id="txSearch" placeholder="Search type, reference, description"></label>
 <div class="row"><label>From<input id="txFrom" type="date"></label><label>To<input id="txTo" type="date"></label></div>
 <div class="chips">${cats.map(c=>`<button class="chip ${txFilter===c?'active':''}" data-action="tx-filter" data-cat="${c}">${c}</button>`).join('')}</div>
 <div id="txList"></div><button class="btn" data-action="statement">Request Statement (download)</button></div>`;}
function renderTxList(){const el=$('#txList');if(!el)return;const q=($('#txSearch')?.value||'').toLowerCase(),from=$('#txFrom')?.value,to=$('#txTo')?.value;
 const list=S.transactions.filter(t=>(txFilter==='All'||t.category===txFilter||(txFilter==='Loan Fee Simulations'&&t.category==='Demo Payment'))&&(!q||JSON.stringify(t).toLowerCase().includes(q))&&(!from||t.date.slice(0,10)>=from)&&(!to||t.date.slice(0,10)<=to));
 el.innerHTML=list.length?list.map(txRow).join(''):'<p class="muted">No transactions found</p>';}
function vNotifications(){return `<h1>Notifications</h1><button class="btn secondary" data-action="notif-read-all">Mark all read</button>
 <div class="card">${S.notifications.length?S.notifications.map((n,i)=>`<div class="listitem"><div><strong>${n.read?'':'● '}${esc(n.title)}</strong><div class="muted small">${esc(n.body)}<br>${new Date(n.date).toLocaleString()}</div></div>${n.read?'':`<button class="btn smallbtn" data-action="notif-read" data-i="${i}">Read</button>`}</div>`).join(''):'<p class="muted">No notifications yet.</p>'}</div>`;}

/* ---------- Help / settings ---------- */
function vHelp(){return `<h1>Help</h1>
 ${[['Getting started','This is a TEST MODE sandbox. Use dummy data, load demo data, and explore — no real money moves.'],
 ['Loans & the 20% fee simulation','The fee percentage (admin-configurable, default 20%) is shown for transparency as a simulation/display only. No upfront fee is collected in this app. Loan statuses are simulated.'],
 ['Transfers','Transfers are simulated. Insufficient balance fails, amounts over BWP 5,000 stay pending, otherwise they succeed in the sandbox. No Orange Money connection exists.'],
 ['Savings & investments','Balances and projections are simulated and illustrative. Returns are not guaranteed.'],
 ['Security','Your PIN is hashed locally (SHA-256 + salt) for demo purposes only — not production authentication. Never reuse a real banking PIN here.']]
 .map(([q,a])=>`<details><summary>${q}</summary><p class="muted">${a}</p></details>`).join('')}
 <div class="card"><h2>Customer care — support chat</h2><p class="muted small">Simulated support. You get an automatic sandbox reply; a demo admin can also reply from admin.html (same browser/localStorage).</p>
 <div>${S.support.length?S.support.map(m=>`<div class="listitem"><div><strong>${m.from==='admin'?'Support (demo admin)':m.from==='system'?'Pula Sandbox':'You'}</strong><div class="muted">${esc(m.text)}</div><div class="muted small">${new Date(m.date).toLocaleString()}</div></div></div>`).join(''):'<p class="muted">No messages yet.</p>'}</div>
 <form id="supportForm">${field('Message','text','text','','required placeholder="How can we help in the sandbox?"')}<button class="btn">Send message</button></form></div>
 <div class="card"><h2>Your data & consent</h2>
 <div class="switch"><span>Notifications</span><input type="checkbox" id="prefNotif" ${S.settings.notifications?'checked':''}></div>
 <div class="switch"><span>Contacts permission (simulated)</span><input type="checkbox" id="prefContacts" ${S.settings.contacts?'checked':''}></div>
 <div class="switch"><span>Marketing consent</span><input type="checkbox" id="prefMarketing" ${S.settings.marketing?'checked':''}></div>
 <button class="btn secondary" data-action="save-prefs">Save preferences</button>
 <button class="btn secondary" data-action="view-data">View my sandbox data</button>
 <button class="btn danger" data-action="delete-data">Request data deletion</button>
 ${S.dataRequests.map(r=>`<div class="listitem"><span>Deletion request ${esc(r.id)}</span>${statusPill(r.status)}</div>`).join('')}
 <p class="muted small">Deletion requests are simulated workflow records; an admin can update status. You can also clear this browser's site data to erase local sandbox data.</p></div>`;}
function vSettings(){return `<h1>App Settings</h1><div class="card">
 <label>Language<select id="langSel">${['English','Setswana','Sesotho'].map(l=>`<option ${S.settings.language===l?'selected':''}>${l}</option>`).join('')}</select></label>
 <p class="muted small">Language preference is saved; full translation is not included in this sandbox build.</p>
 <div class="switch"><span>Hide balance by default</span><input type="checkbox" id="hideBal" ${S.settings.hideBalance?'checked':''}></div>
 <div class="switch"><span>Notifications</span><input type="checkbox" id="setNotif" ${S.settings.notifications?'checked':''}></div>
 <button class="btn" data-action="save-settings">Save settings</button></div>
 <div class="card"><h2>Security & privacy</h2><button class="btn secondary" data-action="change-pin">Change PIN</button>
 <button class="btn secondary" data-action="nav" data-view="help">Privacy & data controls</button>
 <button class="btn" data-action="lock">Close and Lock</button><button class="btn danger" data-action="logout">Logout</button></div>`;}

/* ---------- Forms & actions ---------- */
function amountModal(title,action,label='Amount (BWP)'){modal(`<h2>${title}</h2><p class="muted">TEST MODE simulation only.</p><form id="amountForm" data-next="${action}">${field(label,'amount','number','','required min="1" step="0.01"')}${field('Details (optional)','details')}<button class="btn">Confirm (simulated)</button></form>`);bindForms();}
function simpleFormModal(title,formId,fields,btn){modal(`<h2>${title}</h2><form id="${formId}">${fields}<button class="btn">${btn}</button></form>`);bindForms();}

function bindForms(){
  document.querySelectorAll('.pinbox').forEach((b,i,all)=>{b.addEventListener('input',()=>{b.value=b.value.replace(/\D/g,'').slice(0,1);if(b.value&&all[i+1])all[i+1].focus();});b.addEventListener('keydown',e=>{if(e.key==='Backspace'&&!b.value&&all[i-1])all[i-1].focus();});});
  const on=(id,fn)=>{const f=$(id);if(f)f.addEventListener('submit',fn);};
  on('#registerForm',async e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.phone))return toast('Enter a valid Botswana number: +267 + 8 digits');
    if(!L.isBotswanaPhone(d.orangeNumber))return toast('Enter a registered Orange Money number: +267 + 8 digits');
    if(!d.orangeHolder?.trim())return toast('Enter the Orange Money account holder name');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    const salt=Math.random().toString(36).slice(2,12);
    const bonus=Number(S.config.welcomeBonus??100);
    S.user={name:d.name,phone:L.normalisePhone(d.phone),email:d.email||'',username:d.name.toLowerCase().replace(/[^a-z]+/g,'.'),dob:'',omang:'',
      orangeNumber:L.normalisePhone(d.orangeNumber),orangeHolder:d.orangeHolder.trim(),welcomeBonusGranted:true};
    S.pin=L.pinHashFormat(await hashPin(d.pin,salt),salt);S.locked=false;S.wallet=bonus;
    S.accounts=[{label:'Orange Money (simulated)',number:S.user.orangeNumber,holder:S.user.orangeHolder,primary:true}];
    addTx('Welcome Bonus','Welcome Bonus',bonus,'Success','P100.00 Welcome Bonus — DEMO BWP, fictional, no cash value','welcome-bonus');
    notify('Welcome Bonus received 🎉',`${L.formatBWP(bonus)} DEMO BWP Welcome Bonus credited to your demo wallet. Fictional — no cash value.`);
    notify('Welcome to TEST MODE','Your sandbox account was created. Simulated money only.');save();toast('Sandbox account created — P100 DEMO Welcome Bonus');go('home');});
  on('#loginForm',async e=>{e.preventDefault();const d=formData(e.target);const pin=[d.p0,d.p1,d.p2,d.p3].join('');
    const parsed=L.parsePinHash(S.pin);if(!parsed)return toast('No PIN set on this device');
    if(await hashPin(pin,parsed.salt)!==parsed.hash)return toast('Incorrect PIN (sandbox)');
    S.locked=false;save();toast('Unlocked — TEST MODE');go('home');});
  on('#forgotForm',async e=>{e.preventDefault();const d=formData(e.target);
    if(!S.user||L.normalisePhone(d.phone)!==S.user.phone)return toast('Phone does not match sandbox account');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    const salt=Math.random().toString(36).slice(2,12);S.pin=L.pinHashFormat(await hashPin(d.pin,salt),salt);S.locked=false;save();toast('PIN reset (simulated recovery)');go('home');});
  on('#depositForm',e=>{e.preventDefault();const amt=Number(formData(e.target).amount);
    if(S.suspended)return toast('Account suspended in sandbox');
    if(!(amt>0))return toast('Enter a valid demo deposit amount');
    const btn=$('#depositBtn');if(btn){btn.disabled=true;btn.innerHTML='<span class="spinner"></span> Simulating demo deposit…';}
    const ref=depositDraft.reference,key='deposit:'+ref;
    setTimeout(()=>{if(!S.transactions.some(t=>t.idempotencyKey===key)){S.wallet=Math.round((S.wallet+amt)*100)/100;
      addTx('Demo Deposit','Demo Deposits',amt,'Success','Demo deposit '+ref+' — fictional destination 00000000, no real money',key);
      notify('Demo deposit simulated',`${L.formatBWP(amt)} DEMO BWP credited. Reference ${ref}. No real money moved.`);}
    depositDraft=null;save();modal(`<div class="successicon">✓</div><h2>Demo deposit simulated</h2>
    <p>Reference <strong>${esc(ref)}</strong><br>${L.formatBWP(amt)} DEMO BWP credited · New balance <strong>${L.formatBWP(S.wallet)}</strong></p>
    <p class="muted">No Orange Money transaction occurred and no real money was sent. DEMO BWP has no cash value.</p>
    <button class="btn" data-action="nav" data-view="wallet">View Demo Wallet</button>`);},500);});
  on('#withdrawForm',e=>{e.preventDefault();const amt=Number(formData(e.target).amount);
    if(S.suspended)return toast('Account suspended in sandbox');
    if(!registeredOrange())return toast('Add a registered Orange Money number first');
    const v=L.validateWithdrawal(amt,S.wallet,S.config.withdrawalMin||200);
    if(!v.ok)return toast(v.error);
    reviewWithdraw(v.amount);});
  on('#orangeUpdateForm',async e=>{e.preventDefault();const d=formData(e.target);const parsed=L.parsePinHash(S.pin);
    if(!parsed||await hashPin(d.pin,parsed.salt)!==parsed.hash)return toast('PIN incorrect — number not updated');
    if(!L.isBotswanaPhone(d.number))return toast('Enter a valid Botswana number: +267 + 8 digits');
    if(!d.holder?.trim())return toast('Enter the account holder name');
    const number=L.normalisePhone(d.number);
    S.user.orangeNumber=number;S.user.orangeHolder=d.holder.trim();
    const primary=S.accounts.find(x=>x.primary)||S.accounts[0];
    if(primary){primary.number=number;primary.holder=d.holder.trim();primary.label='Orange Money (simulated)';}
    else S.accounts=[{label:'Orange Money (simulated)',number,holder:d.holder.trim(),primary:true}];
    notify('Registered Orange Money updated (simulated)',`Demo withdrawals now use ${L.maskPhone(number)}.`);save();closeModal();render();toast('Registered number updated (simulated)');});
  on('#transferForm',e=>{e.preventDefault();reviewTransfer(formData(e.target));});
  on('#loanStepForm',e=>{e.preventDefault();const d=formData(e.target);Object.assign(loanData,d);
    const err=m=>{const el=$('#loanError');if(el)el.textContent=m;toast(m);};
    if(loanStep===1&&(!loanData.name?.trim()||!loanData.phone?.trim()))return err('Full name and phone are required for the demo record. Other details may be dummy values.');
    if(loanStep===5&&!(Number(loanData.amount)>=50))return err('Enter a requested amount of at least BWP 50.00 for this demo.');
    if(loanStep<7){loanStep++;render();return;}
    const btn=$('#loanNextBtn');if(btn){btn.disabled=true;btn.innerHTML='<span class="spinner"></span> Submitting (simulated)…';}
    setTimeout(()=>{const loan={...loanData,amount:Number(loanData.amount),id:L.reference('PF'),status:'Submitted',feePercent:S.config.feePercent,date:new Date().toISOString(),adminNote:'',demoPayment:null,unverified:true};
    S.loans.unshift(loan);currentLoanId=loan.id;S.user.dob=loanData.dob||S.user.dob;S.user.omang=loanData.omang||S.user.omang;S.user.email=loanData.email||S.user.email;
    addTx('Loan application','Loans',loan.amount,'Pending','Simulated application '+loan.id);
    notify('Loan application submitted (simulated)',`Reference ${loan.id}. Status: Submitted. No fee was collected.`);
    loanStep=1;loanData={};save();toast('Application submitted — TEST MODE');go('loanPay');},450);});
  const amt=$('#loanAmount');if(amt)amt.addEventListener('input',()=>{$('#feeBox').innerHTML=feeText(amt.value);});
  on('#repayForm',e=>{e.preventDefault();const a=Number(formData(e.target).amount);
    if(a>S.wallet)return toast('Insufficient simulated wallet balance');
    const pay=Math.min(a,S.loanBalance);S.wallet-=pay;S.loanBalance-=pay;
    if(S.loanBalance<=0&&S.loans[0])S.loans[0].status='Repaid';
    addTx('Loan repayment','Loans',pay,'Success','Simulated repayment');notify('Repayment simulated',L.formatBWP(pay));save();render();toast('Repayment simulated');});
  on('#goalForm',e=>{e.preventDefault();const d=formData(e.target);S.goals.push({name:d.name,target:Number(d.target),saved:0});save();render();toast('Goal created');});
  on('#calcForm',e=>{e.preventDefault();const d=formData(e.target);const r=L.savingsProjection(d.principal,d.monthly,d.months,d.rate);
    $('#calcOut').innerHTML=`<div class="notice">Contributed ${L.formatBWP(r.contributed)} · Illustrative projected value <strong>${L.formatBWP(r.projected)}</strong> · Hypothetical growth ${L.formatBWP(r.growth)}.<br>No guaranteed returns.</div>`;});
  on('#redeemForm',e=>{e.preventDefault();const code=formData(e.target).code.trim().toUpperCase();
    if(code===S.rewards.code)return toast('You cannot redeem your own code');
    if(!code.startsWith('PULA'))return toast('Code not recognised in sandbox');
    S.rewards.points+=S.config.rewardAmount;S.rewards.history.unshift({label:'Redeemed '+code,points:S.config.rewardAmount,date:new Date().toISOString()});
    addTx('Reward redeemed','Rewards',0,'Success','Simulated reward points (no cash value)');notify('Reward redeemed (simulated)',`+${S.config.rewardAmount} points`);save();render();toast('Reward redeemed (simulated)');});
  on('#accountForm',e=>{e.preventDefault();const d=formData(e.target);S.accounts.push({label:d.label,number:L.normalisePhone(d.number),holder:d.holder,primary:!S.accounts.length});save();render();toast('Simulated account added');});
  on('#favForm',e=>{e.preventDefault();const d=formData(e.target);S.favourites.push({name:d.name,number:L.normalisePhone(d.number)});save();render();toast('Favourite added');});
  on('#supportForm',e=>{e.preventDefault();const text=formData(e.target).text;S.support.push({from:'user',text,date:new Date().toISOString()});
    S.support.push({from:'system',text:'Thanks — this is a simulated TEST MODE reply. A demo admin can also reply from admin.html in this browser.',date:new Date().toISOString()});
    notify('Support reply (simulated)','Customer care replied in the sandbox.');save();render();});
  on('#amountForm',e=>{e.preventDefault();const d=formData(e.target),a=Number(d.amount),next=e.target.dataset.next;closeModal();
    if(S.suspended&&next!=='add')return toast('Account suspended in sandbox');
    if(next==='add'){depositDraft={reference:L.reference('DEMO-DEP'),amount:a};go('deposit');return;}
    else if(next==='orange'||next==='bills'||next==='airtime'){
      if(a>S.wallet){addTx(next==='bills'?'Bill payment':next==='airtime'?'Buy Airtime':'Orange Money','Bills',a,'Failed','Insufficient simulated balance');save();render();return toast('Failed: insufficient simulated balance');}
      S.wallet-=a;addTx(next==='bills'?'Bill payment':next==='airtime'?'Buy Airtime':'Orange Money (simulated)','Bills',a,'Success',d.details||'Simulated');}
    else if(next==='save-deposit'){if(a>S.wallet)return toast('Insufficient simulated wallet');S.wallet-=a;S.savings+=a;addTx('Savings deposit','Savings',a,'Success','Simulated');}
    else if(next==='save-withdraw'){if(a>S.savings)return toast('Insufficient simulated savings');S.savings-=a;S.wallet+=a;addTx('Savings withdrawal','Savings',a,'Success','Simulated');}
    notify('Simulated transaction',`${next} · ${L.formatBWP(a)}`);save();render();toast('Done — simulated only');});
  on('#editProfileForm',e=>{e.preventDefault();Object.assign(S.user,formData(e.target));save();closeModal();render();toast('Profile updated (sandbox)');});
  on('#changePinForm',async e=>{e.preventDefault();const d=formData(e.target);const p=L.parsePinHash(S.pin);
    if(await hashPin(d.current,p.salt)!==p.hash)return toast('Current PIN incorrect');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('New PINs must match (4 digits)');
    const salt=Math.random().toString(36).slice(2,12);S.pin=L.pinHashFormat(await hashPin(d.pin,salt),salt);save();closeModal();toast('PIN changed (sandbox)');});
  on('#goalEditForm',e=>{e.preventDefault();const d=formData(e.target),g=S.goals[Number(e.target.dataset.i)];g.name=d.name;g.target=Number(d.target);save();closeModal();render();});
  on('#goalAddForm',e=>{e.preventDefault();const a=Number(formData(e.target).amount),g=S.goals[Number(e.target.dataset.i)];
    if(a>S.wallet)return toast('Insufficient simulated wallet');S.wallet-=a;S.savings+=a;g.saved+=a;addTx('Goal saving: '+g.name,'Savings',a,'Success','Simulated');save();closeModal();render();});
  on('#accountEditForm',e=>{e.preventDefault();Object.assign(S.accounts[Number(e.target.dataset.i)],formData(e.target));save();closeModal();render();});
  on('#favEditForm',e=>{e.preventDefault();Object.assign(S.favourites[Number(e.target.dataset.i)],formData(e.target));save();closeModal();render();});
  ['txSearch','txFrom','txTo'].forEach(id=>{const el=document.getElementById(id);if(el)el.addEventListener('input',renderTxList);});
  renderTxList();
}

document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-action]');if(!el)return;const a=el.dataset.action,i=Number(el.dataset.i);
  if(a==='nav'){if(el.dataset.view==='loanApply'&&view!=='loanApply'&&!Object.keys(loanData).length)loanStep=1;closeModal();go(el.dataset.view);}
  else if(a==='close-modal'||a==='modal-back'&&e.target===el)closeModal();
  else if(a==='toggle-balance'){showBalance=!showBalance;render();}
  else if(a==='add-money'){depositDraft={reference:L.reference('DEMO-DEP'),amount:''};closeModal();go('deposit');}
  else if(a==='update-orange'){const reg=registeredOrange();simpleFormModal('Update registered Orange Money (simulated)','orangeUpdateForm',
    field('Orange Money number (+267)','number','tel',reg?.number||'+267','required inputmode="tel"')+field('Account holder name','holder','text',reg?.holder||S.user.name,'required')+
    '<label>Enter sandbox PIN to confirm<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>'+
    '<p class="muted small">Security check: your PIN is verified locally in this sandbox. The number stays unverified and unlinked to real Orange Money.</p>','Update number');}
  else if(a==='confirm-withdraw'){const d=withdrawDraft;if(!d)return;const reg=registeredOrange();
    const v=L.validateWithdrawal(d.amount,S.wallet,S.config.withdrawalMin||200);
    if(!v.ok){closeModal();return toast(v.error);}
    const key='withdraw:'+d.reference;
    if(!S.transactions.some(t=>t.idempotencyKey===key)){S.wallet=Math.round((S.wallet-d.amount)*100)/100;
      const t=addTx('Demo Withdrawal','Demo Withdrawals',-d.amount,'Demo Withdrawal Completed',
        'Demo withdrawal '+d.reference+' to registered Orange Money '+L.maskPhone(reg.number)+' — not redeemable, no money sent',key);t.id=d.reference;
      notify('Demo Withdrawal Completed',`${L.formatBWP(d.amount)} DEMO BWP simulated withdrawal. Reference ${d.reference}. No money was sent.`);}
    withdrawDraft=null;save();modal(`<div class="successicon">✓</div><h2>Demo Withdrawal Completed</h2>
    <p>Reference <strong>${esc(d.reference)}</strong><br>${L.formatBWP(d.amount)} DEMO BWP · Orange Money ${esc(L.maskPhone(reg.number))}<br>New balance <strong>${L.formatBWP(S.wallet)}</strong></p>
    <p class="muted">Simulated only — not redeemable for cash. No money will be sent to the registered phone number.</p>
    <button class="btn" data-action="nav" data-view="wallet">View Demo Wallet</button>`);}
  else if(a==='orange')amountModal('Orange Money (simulated — no real connection)','orange');
  else if(a==='bills')amountModal('Bill Payments (simulated)','bills');
  else if(a==='airtime')amountModal('Buy Airtime (simulated)','airtime');
  else if(a==='wallet-details')modal(`<h2>Wallet Details</h2><div class="listitem"><span>Holder</span><strong>${esc(S.user.name)}</strong></div><div class="listitem"><span>Phone</span><span>${esc(L.maskPhone(S.user.phone))}</span></div><div class="listitem"><span>Balance (simulated)</span><strong>${L.formatBWP(S.wallet)}</strong></div><p class="muted">TEST MODE wallet — not a bank account, no banking licence.</p>`);
  else if(a==='perm-continue'){S.settings.contacts=$('#permContacts').checked;S.settings.notifications=$('#permNotif').checked;S.permissionsSeen=true;save();render();}
  else if(a==='perm-skip'){S.permissionsSeen=true;save();render();}
  else if(a==='confirm-transfer'){const d=transferDraft,to=L.normalisePhone(d.beneficiary||d.number),amt=Number(d.amount);
    const outcome=S.suspended?'failed':L.transferOutcome(amt,S.wallet);
    const status=outcome==='success'?'Success':outcome==='pending'?'Pending':'Failed';
    if(outcome!=='failed')S.wallet-=amt;
    const t=addTx('Transfer to '+L.maskPhone(to),'Transfers',amt,status,(d.description||'Simulated transfer'));
    notify('Transfer '+status.toLowerCase()+' (simulated)',`${L.formatBWP(amt)} · Ref ${t.id}`);save();closeModal();
    modal(`<div class="successicon">${outcome==='success'?'✓':outcome==='pending'?'◷':'✕'}</div><h2>Transfer ${status} — TEST MODE</h2><p>Reference <strong>${t.id}</strong><br>${L.formatBWP(amt)} to ${esc(to)}</p><p class="muted">Simulated only. No real Orange Money transfer occurred.</p><button class="btn" data-action="goto-home">Done</button>`);}
  else if(a==='goto-home'){closeModal();go('home');}
  else if(a==='goto-loans'){closeModal();go('loans');}
  else if(a==='accounts-nav')go('accounts');
  else if(a==='loan-prev'){const f=$('#loanStepForm');if(f)Object.assign(loanData,formData(f));loanStep=Math.max(1,loanStep-1);render();}
  else if(a==='loan-status'){currentLoanId=el.dataset.id;go('loanStatus');}
  else if(a==='loan-pay'){currentLoanId=el.dataset.id;go('loanPay');}
  else if(a==='confirm-demo-payment'){const l=currentLoan();if(!l)return;
    if(l.demoPayment){go('loanStatus');return;}
    el.disabled=true;el.innerHTML='<span class="spinner"></span> Simulating demo payment…';
    const b0=L.feeBreakdown(l.amount,l.feePercent);
    if(S.wallet<b0.fee){el.disabled=false;el.textContent='Confirm Demo Payment from Wallet';return toast('Insufficient DEMO BWP balance — Add Money (demo deposit) first');}
    setTimeout(()=>{const b=L.feeBreakdown(l.amount,l.feePercent);
    if(S.wallet<b.fee)return toast('Insufficient DEMO BWP balance');
    const ref=L.reference('DEMO');S.wallet=Math.round((S.wallet-b.fee)*100)/100;
    l.demoPayment={reference:ref,amount:b.fee,feePercent:b.feePercent,recipient:'00000000',status:'Completed (simulated)',date:new Date().toISOString(),paidFromWallet:true};
    if(['Submitted','Pending','Under Review'].includes(l.status))l.status='Demo Payment Completed';
    addTx('Loan Fee Simulation','Loan Fee Simulations',-b.fee,'Success','Simulated loan fee '+ref+' for '+l.id+' paid from DEMO wallet — no real money','loan-fee:'+l.id);
    notify('Demo payment simulated',`Reference ${ref}. Simulated fee deducted from DEMO wallet. No real money was sent. This does not guarantee approval.`);
    save();modal(`<div class="successicon">✓</div><h2>DEMO payment simulated</h2>
    <p>Reference <strong>${ref}</strong><br>Amount <strong>${L.formatBWP(b.fee)}</strong> DEMO BWP deducted from wallet · New balance <strong>${L.formatBWP(S.wallet)}</strong> · Recipient <strong>00000000</strong> (test only)</p>
    <p class="muted">No Orange Money payment was initiated and no real money moved. This does not guarantee loan approval.</p>
    <button class="btn" data-action="loan-status" data-id="${esc(l.id)}">View application status</button>`);},650);}
  else if(a==='savings-deposit')amountModal('Deposit to savings (simulated)','save-deposit');
  else if(a==='savings-withdraw')amountModal('Withdraw from savings (simulated)','save-withdraw');
  else if(a==='goal-delete'){S.goals.splice(i,1);save();render();}
  else if(a==='goal-edit'){const g=S.goals[i];simpleFormModal('Edit goal','goalEditForm',field('Goal name','name','text',g.name,'required')+field('Target (BWP)','target','number',g.target,'required'),'Save');$('#goalEditForm').dataset.i=i;}
  else if(a==='goal-add'){simpleFormModal('Add to goal (simulated)','goalAddForm',field('Amount (BWP)','amount','number','','required min="1"'),'Add');$('#goalAddForm').dataset.i=i;}
  else if(a==='copy-code'){try{await navigator.clipboard.writeText(S.rewards.code);toast('Invitation code copied');}catch{toast('Code: '+S.rewards.code);}}
  else if(a==='invite'){S.rewards.invited++;S.rewards.points+=S.config.rewardAmount;S.rewards.history.unshift({label:'Friend invited (simulated)',points:S.config.rewardAmount,date:new Date().toISOString()});save();render();toast('Invite simulated — points added');}
  else if(a==='edit-profile'){const u=S.user;simpleFormModal('Edit profile (sandbox)','editProfileForm',
    field('Full name','name','text',u.name,'required')+field('Username','username','text',u.username||'')+field('Date of birth','dob','date',u.dob||'')+field('Omang (dummy)','omang','text',u.omang||'')+field('Email','email','email',u.email||'')+field('Phone','phone','tel',u.phone),'Save profile');}
  else if(a==='account-primary'){S.accounts.forEach((x,j)=>x.primary=j===i);save();render();}
  else if(a==='account-delete'){S.accounts.splice(i,1);if(S.accounts[0]&&!S.accounts.some(x=>x.primary))S.accounts[0].primary=true;save();render();}
  else if(a==='account-edit'){const x=S.accounts[i];simpleFormModal('Edit account','accountEditForm',field('Label','label','text',x.label)+field('Number','number','tel',x.number)+field('Holder','holder','text',x.holder),'Save');$('#accountEditForm').dataset.i=i;}
  else if(a==='fav-delete'){S.favourites.splice(i,1);save();render();}
  else if(a==='fav-edit'){const x=S.favourites[i];simpleFormModal('Edit favourite','favEditForm',field('Name','name','text',x.name)+field('Number','number','tel',x.number),'Save');$('#favEditForm').dataset.i=i;}
  else if(a==='fav-use'){transferDraft={number:S.favourites[i].number};S.permissionsSeen=true;save();go('transfer');}
  else if(a==='tx-filter'){txFilter=el.dataset.cat;render();}
  else if(a==='statement'){const rows=[['Reference','Date','Type','Category','Amount BWP','Status','Description'],...S.transactions.map(t=>[t.id,t.date,t.type,t.category,t.amount,t.status,t.desc])];
    const csv='Pula Finance TEST MODE sandbox statement — simulated only\n'+rows.map(r=>r.map(x=>`"${String(x).replace(/"/g,'""')}"`).join(',')).join('\n');
    const aEl=document.createElement('a');aEl.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));aEl.download='pula-sandbox-statement.csv';aEl.click();URL.revokeObjectURL(aEl.href);toast('Sandbox statement downloaded');}
  else if(a==='notif-read'){S.notifications[i].read=true;save();render();}
  else if(a==='notif-read-all'){S.notifications.forEach(n=>n.read=true);save();render();}
  else if(a==='save-prefs'){S.settings.notifications=$('#prefNotif').checked;S.settings.contacts=$('#prefContacts').checked;S.settings.marketing=$('#prefMarketing').checked;save();toast('Preferences saved');}
  else if(a==='view-data')modal(`<h2>My sandbox data</h2><pre style="white-space:pre-wrap;word-break:break-word">${esc(JSON.stringify({...S,pin:'[hashed — hidden]'},null,2))}</pre>`);
  else if(a==='delete-data'){const r={id:L.reference('DEL'),status:'Pending',date:new Date().toISOString()};S.dataRequests.unshift(r);notify('Data deletion requested (simulated)',r.id);save();render();toast('Deletion request created: '+r.id);}
  else if(a==='save-settings'){S.settings.language=$('#langSel').value;S.settings.hideBalance=$('#hideBal').checked;S.settings.notifications=$('#setNotif').checked;save();toast('Settings saved');}
  else if(a==='change-pin')simpleFormModal('Change PIN (sandbox)','changePinForm',
    '<label>Current PIN<input name="current" type="password" inputmode="numeric" maxlength="4" required></label><label>New PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" required></label><label>Confirm new PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" required></label>','Change PIN');
  else if(a==='lock'){S.locked=true;save();go('login');toast('Locked — TEST MODE');}
  else if(a==='logout'){S.locked=true;save();go('welcome');toast('Logged out of sandbox');}
  else if(a==='load-demo'){await loadDemo();}
});

async function loadDemo(){
  const keepConfig=S.config;S=defaults();S.config=keepConfig;
  const salt='demo-salt';S.user={name:'Demo User',phone:'+26771234567',email:'demo@example.invalid',username:'demo.user',dob:'1995-01-15',omang:'123456789',orangeNumber:'+26771234567',orangeHolder:'Demo User',welcomeBonusGranted:true};
  S.pin=L.pinHashFormat(await hashPin('1234',salt),salt);S.wallet=2600;S.savings=750;S.loanBalance=0;S.permissionsSeen=true;
  S.accounts=[{label:'Orange Money (simulated)',number:'+26771234567',holder:'Demo User',primary:true}];
  S.favourites=[{name:'Demo Friend',number:'+26772345678'}];
  S.goals=[{name:'School fees',target:3000,saved:750}];
  S.rewards={code:'PULA-DEMO-123',points:120,invited:2,history:[{label:'Demo invite reward',points:50,date:new Date().toISOString()}]};
  addTx('Welcome Bonus','Welcome Bonus',Number(S.config.welcomeBonus??100),'Success','P100.00 Welcome Bonus — DEMO BWP, fictional, no cash value','welcome-bonus');
  addTx('Demo Deposit','Demo Deposits',2500,'Success','Demo deposit (simulated) — no real money');
  addTx('Savings deposit','Savings',750,'Success','Demo goal saving (simulated)');
  notify('Demo data loaded','Login PIN is 1234 in this sandbox demo. Simulated money only.');
  save();toast('Demo loaded — PIN 1234 (TEST MODE)');go('home');
}

if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('service-worker.js').catch(()=>{}));
view=S.user?(S.locked?'login':'home'):'welcome';
render();
