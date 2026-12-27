'use strict';
/* Pula Finance Botswana — TEST MODE / SANDBOX. Simulated money only.
   No real lending, Orange Money, banking licence or payments. PIN hashing here
   is a local demo only and is NOT production authentication. */
const L = window.PulaLogic;
const KEY = 'pula_sandbox_v1';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let view = 'welcome', showBalance = true, txFilter = 'All', transferDraft = {}, loanDraft = null;

function defaults(){return {user:null,pin:null,locked:false,suspended:false,wallet:0,loanBalance:0,savings:0,
 transactions:[],loans:[],goals:[],accounts:[],favourites:[],notifications:[],support:[],dataRequests:[],
 rewards:{code:'',points:0,history:[],invited:0},config:{feePercent:20,rewardAmount:50},
 settings:{language:'English',notifications:true,contacts:false,marketing:false,hideBalance:false},permissionsSeen:false};}
function load(){try{return Object.assign(defaults(),JSON.parse(localStorage.getItem(KEY))||{});}catch{return defaults();}}
let S = load();
function save(){localStorage.setItem(KEY,JSON.stringify(S));}
function reload(){S=load();}
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3400);}
function modal(html){$('#modalRoot').innerHTML=`<div class="modal-back" data-action="modal-back"><div class="modal" role="dialog" aria-modal="true">${html}<button class="btn secondary" data-action="close-modal">Close</button></div></div>`;}
function closeModal(){$('#modalRoot').innerHTML='';}
function notify(title,body){S.notifications.unshift({id:L.reference('N'),title,body,read:false,date:new Date().toISOString()});}
function addTx(type,category,amount,status,desc){const t={id:L.reference('PF'),type,category,amount:Number(amount)||0,status:status||'Success',desc:desc||type,date:new Date().toISOString()};S.transactions.unshift(t);return t;}
async function hashPin(pin,salt){const data=new TextEncoder().encode(salt+':'+pin);const buf=await crypto.subtle.digest('SHA-256',data);return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');}
function initials(n){return String(n||'P F').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()||'PF';}
function statusPill(s){const c=/approved|success|disbursed|repaid|active/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/pending|review/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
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
  const views={welcome:vWelcome,register:vRegister,login:vLogin,forgot:vForgot,home:vHome,transfer:vTransfer,loans:vLoans,loanApply:vLoanApply,investments:vInvest,rewards:vRewards,profile:vProfile,accounts:vAccounts,transactions:vTx,notifications:vNotifications,help:vHelp,settings:vSettings};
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
 <button class="iconbtn" data-action="nav" data-view="profile" aria-label="Profile">${esc(initials(S.user.name))}</button></div></div>`;}
function vHome(){const u=S.user;return `${header()}
 <p class="muted">Dumela, ${esc(u.name)} · <span class="pill warn">Unverified sandbox</span></p>
 ${S.suspended?'<div class="notice">This sandbox account is suspended by the demo admin. Actions are simulated and may be blocked.</div>':''}
 <div class="card wallet"><div class="row"><span>Wallet balance (simulated)</span><button class="btn smallbtn secondary" data-action="toggle-balance">${showBalance&&!S.settings.hideBalance?'Hide':'Show'}</button></div>
 <h1>${showBalance&&!S.settings.hideBalance?L.formatBWP(S.wallet):'BWP ••••••'}</h1>
 <div class="row"><button class="btn secondary" data-action="add-money">Add Money</button><button class="btn secondary" data-action="nav" data-view="transfer">Send Money</button></div>
 <p class="small">TEST MODE — adding/sending is simulated only.</p></div>
 <h2>Quick actions</h2><div class="grid4">
 ${[['orange','🟠','Orange Money'],['bills','🧾','Bill Payments'],['airtime','📱','Buy Airtime'],['wallet-details','👛','Wallet Details']].map(([a,i,t])=>`<button class="quick" data-action="${a}"><b>${i}</b>${t}</button>`).join('')}</div>
 <div class="card"><div class="row"><div><h3>Loan balance</h3><p class="muted">${L.formatBWP(S.loanBalance)} simulated outstanding</p></div><button class="btn smallbtn" data-action="nav" data-view="loanApply">Apply Now</button></div></div>
 <div class="card"><div class="row"><div><h3>Savings & investments</h3><p class="muted">${L.formatBWP(S.savings)} simulated · no guaranteed returns</p></div><button class="btn smallbtn" data-action="nav" data-view="investments">Start Saving</button></div></div>
 <div class="card"><h3>Recent activity</h3>${S.transactions.slice(0,4).map(txRow).join('')||'<p class="muted">No transactions found</p>'}
 <button class="btn secondary" data-action="nav" data-view="transactions">View all transactions</button></div>`;}
function txRow(t){return `<div class="listitem"><div><strong>${esc(t.type)}</strong><div class="muted small">${esc(t.desc)} · ${new Date(t.date).toLocaleString()}<br>${esc(t.id)} · ${esc(t.category)}</div></div><div style="text-align:right"><strong>${L.formatBWP(t.amount)}</strong><br>${statusPill(t.status)}</div></div>`;}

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
 <div class="card"><h3>Statuses explained</h3><p>${['Pending','Under Review','Approved','Rejected','Disbursed','Repaid'].map(statusPill).join(' ')}</p>
 <p class="muted small">Demo admin can change status in admin.html. “Disbursed” here only credits the simulated wallet.</p></div>`;}
function loanRow(l){const b=L.feeBreakdown(l.amount,l.feePercent);return `<div class="listitem"><div><strong>${L.formatBWP(l.amount)}</strong> · ${esc(l.purpose||'General')}
 <div class="muted small">${esc(l.id)} · ${new Date(l.date).toLocaleDateString()} · ${esc(l.period||'')} · fee simulation ${b.feePercent}% (${L.formatBWP(b.fee)}, display only)</div>
 ${l.adminNote?`<div class="small">Admin note: ${esc(l.adminNote)}</div>`:''}</div>${statusPill(l.status)}</div>`;}
function vLoanApply(){const pct=S.config.feePercent;return `<h1>Loan application</h1>
 <div class="notice"><strong>TEST MODE:</strong> dummy/incomplete details are accepted in the sandbox except name, phone and amount. A ${pct}% fee is shown as a <strong>simulation/display only</strong> — no upfront fee is collected, ever, in this app.</div>
 <form id="loanForm"><div class="card"><h2>Personal details</h2>
 ${field('Full name *','name','text',S.user.name,'required')}${field('Date of birth','dob','date',S.user.dob||'')}
 <label>Gender<select name="gender"><option>Prefer not to say</option><option>Female</option><option>Male</option><option>Other</option></select></label>
 ${field('Omang number (dummy accepted)','omang','text',S.user.omang||'')}${field('Phone *','phone','tel',S.user.phone,'required')}
 ${field('Alternative phone','altPhone','tel')}${field('Email','email','email',S.user.email||'')}
 ${field('Address','address')}${field('City / village','city')}
 <label>Marital status<select name="marital"><option>Single</option><option>Married</option><option>Divorced</option><option>Widowed</option><option>Prefer not to say</option></select></label></div>
 <div class="card"><h2>Employment</h2><label>Employment status<select name="employmentStatus"><option>Employed</option><option>Self-employed</option><option>Unemployed</option><option>Student</option><option>Other</option></select></label>
 ${field('Employer','employer')}${field('Monthly income (BWP)','income','number')}${field('Occupation','occupation')}
 ${field('Employment duration','duration')}${field('Source of income','incomeSource')}</div>
 <div class="card"><h2>Mobile money (simulated)</h2>${field('Mobile money number','mmNumber','tel',S.user.phone)}${field('Account holder name','mmHolder','text',S.user.name)}</div>
 <div class="card"><h2>Loan details</h2>${field('Amount (BWP) *','amount','number','','required min="50" step="0.01" id="loanAmount"')}
 <label>Purpose<select name="purpose"><option>Personal</option><option>Business</option><option>Education</option><option>Medical</option><option>Home</option><option>Other</option></select></label>
 <label>Repayment period<select name="period"><option>1 month</option><option>3 months</option><option>6 months</option><option>12 months</option></select></label>
 <div id="feeBox" class="notice">Enter an amount to see the transparent ${pct}% fee simulation. Display only — nothing is collected upfront.</div>
 <button class="btn">Submit simulated application</button></div></form>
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
 <div class="listitem"><span>Phone</span><span>${esc(L.maskPhone(u.phone))}</span></div></div>
 <div class="card"><button class="btn secondary" data-action="edit-profile">👤 Profile</button>${[['accounts','🏦 Financial Accounts'],['transactions','🧾 Transactions'],['help','❓ Help'],['rewards','★ Rewards'],['settings','⚙ App Settings']].map(([v,t])=>`<button class="btn secondary" data-action="nav" data-view="${v}">${t}</button>`).join('')}
 <button class="btn" data-action="lock">Close and Lock</button><button class="btn danger" data-action="logout">Logout</button></div>`;}
function vAccounts(){return `<h1>Financial Accounts</h1><p class="muted">Simulated accounts only, stored locally.</p>
 <div class="card"><h2>Mobile money accounts</h2>${S.accounts.length?S.accounts.map((a,i)=>`<div class="listitem"><div><strong>${esc(a.label)}</strong> ${a.primary?'<span class="pill ok">Primary</span>':''}<div class="muted small">${esc(L.maskPhone(a.number))} · ${esc(a.holder||'')}</div></div>
 <span><button class="btn smallbtn" data-action="account-primary" data-i="${i}">Make primary</button><button class="btn smallbtn secondary" data-action="account-edit" data-i="${i}">Edit</button><button class="btn smallbtn danger" data-action="account-delete" data-i="${i}">Delete</button></span></div>`).join(''):'<p class="muted">No mobile money accounts yet.</p>'}
 <form id="accountForm">${field('Label','label','text','','required placeholder="e.g. My Orange Money (simulated)"')}${field('Number (+267)','number','tel','+267','required')}${field('Holder name','holder','text',S.user.name)}<button class="btn">Add simulated account</button></form></div>
 <div class="card"><h2>Favourite recipients</h2>${S.favourites.length?S.favourites.map((f,i)=>`<div class="listitem"><div><strong>${esc(f.name)}</strong><div class="muted small">${esc(L.maskPhone(f.number))}</div></div><span><button class="btn smallbtn" data-action="fav-use" data-i="${i}">Transfer</button><button class="btn smallbtn secondary" data-action="fav-edit" data-i="${i}">Edit</button><button class="btn smallbtn danger" data-action="fav-delete" data-i="${i}">Delete</button></span></div>`).join(''):'<p class="muted">No favourites yet. Favourites appear in Transfer.</p>'}
 <form id="favForm">${field('Favourite name','name','text','','required')}${field('Number (+267)','number','tel','+267','required')}<button class="btn">Add favourite</button></form></div>
 <div class="card"><h2>Pula Finance bank account</h2><div class="notice"><strong>Not available.</strong> Pula Finance in this sandbox has no banking licence and does not offer a real bank account. This section is honest placeholder information only.</div></div>`;}
function vTx(){const cats=['All','Loans','Transfers','Bills','Savings','Investments'];
 return `<h1>Transactions</h1><p class="muted">Simulated history with references.</p>
 <div class="card"><label>Search<input id="txSearch" placeholder="Search type, reference, description"></label>
 <div class="row"><label>From<input id="txFrom" type="date"></label><label>To<input id="txTo" type="date"></label></div>
 <div class="chips">${cats.map(c=>`<button class="chip ${txFilter===c?'active':''}" data-action="tx-filter" data-cat="${c}">${c}</button>`).join('')}</div>
 <div id="txList"></div><button class="btn" data-action="statement">Request Statement (download)</button></div>`;}
function renderTxList(){const el=$('#txList');if(!el)return;const q=($('#txSearch')?.value||'').toLowerCase(),from=$('#txFrom')?.value,to=$('#txTo')?.value;
 const list=S.transactions.filter(t=>(txFilter==='All'||t.category===txFilter)&&(!q||JSON.stringify(t).toLowerCase().includes(q))&&(!from||t.date.slice(0,10)>=from)&&(!to||t.date.slice(0,10)<=to));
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
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    const salt=Math.random().toString(36).slice(2,12);
    S.user={name:d.name,phone:L.normalisePhone(d.phone),email:d.email||'',username:d.name.toLowerCase().replace(/[^a-z]+/g,'.'),dob:'',omang:''};
    S.pin=L.pinHashFormat(await hashPin(d.pin,salt),salt);S.locked=false;
    if(!S.accounts.length)S.accounts=[{label:'Orange Money (simulated)',number:S.user.phone,holder:d.name,primary:true}];
    notify('Welcome to TEST MODE','Your sandbox account was created. Simulated money only.');save();toast('Sandbox account created');go('home');});
  on('#loginForm',async e=>{e.preventDefault();const d=formData(e.target);const pin=[d.p0,d.p1,d.p2,d.p3].join('');
    const parsed=L.parsePinHash(S.pin);if(!parsed)return toast('No PIN set on this device');
    if(await hashPin(pin,parsed.salt)!==parsed.hash)return toast('Incorrect PIN (sandbox)');
    S.locked=false;save();toast('Unlocked — TEST MODE');go('home');});
  on('#forgotForm',async e=>{e.preventDefault();const d=formData(e.target);
    if(!S.user||L.normalisePhone(d.phone)!==S.user.phone)return toast('Phone does not match sandbox account');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    const salt=Math.random().toString(36).slice(2,12);S.pin=L.pinHashFormat(await hashPin(d.pin,salt),salt);S.locked=false;save();toast('PIN reset (simulated recovery)');go('home');});
  on('#transferForm',e=>{e.preventDefault();reviewTransfer(formData(e.target));});
  on('#loanForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!d.name||!d.phone||!(Number(d.amount)>0))return toast('Name, phone and amount are required');
    const loan={...d,amount:Number(d.amount),id:L.reference('PF'),status:'Pending',feePercent:S.config.feePercent,date:new Date().toISOString(),adminNote:''};
    S.loans.unshift(loan);S.user.dob=d.dob||S.user.dob;S.user.omang=d.omang||S.user.omang;S.user.email=d.email||S.user.email;
    addTx('Loan application','Loans',loan.amount,'Pending','Simulated application '+loan.id);
    notify('Loan application submitted (simulated)',`Reference ${loan.id}. Status: Pending. No fee was collected.`);save();
    modal(`<div class="successicon">✓</div><h2>Application submitted — TEST MODE</h2><p>Reference <strong>${loan.id}</strong> · Status ${statusPill('Pending')}</p><p class="muted">Fee simulation: ${loan.feePercent}% = ${L.formatBWP(L.feeBreakdown(loan.amount,loan.feePercent).fee)} (display only, not collected upfront).</p><button class="btn" data-action="goto-loans">View loans</button>`);});
  const amt=$('#loanAmount');if(amt)amt.addEventListener('input',()=>{const b=L.feeBreakdown(amt.value,S.config.feePercent);
    $('#feeBox').innerHTML=`Amount ${L.formatBWP(b.amount)} · ${b.feePercent}% fee simulation <strong>${L.formatBWP(b.fee)}</strong> · Net if disbursed (simulated) ${L.formatBWP(b.net)} · Total repayable ${L.formatBWP(b.totalRepayable)}.<br><strong>Display only — no upfront fee is collected.</strong>`;});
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
    notify('Reward redeemed (simulated)',`+${S.config.rewardAmount} points`);save();render();toast('Reward redeemed (simulated)');});
  on('#accountForm',e=>{e.preventDefault();const d=formData(e.target);S.accounts.push({label:d.label,number:L.normalisePhone(d.number),holder:d.holder,primary:!S.accounts.length});save();render();toast('Simulated account added');});
  on('#favForm',e=>{e.preventDefault();const d=formData(e.target);S.favourites.push({name:d.name,number:L.normalisePhone(d.number)});save();render();toast('Favourite added');});
  on('#supportForm',e=>{e.preventDefault();const text=formData(e.target).text;S.support.push({from:'user',text,date:new Date().toISOString()});
    S.support.push({from:'system',text:'Thanks — this is a simulated TEST MODE reply. A demo admin can also reply from admin.html in this browser.',date:new Date().toISOString()});
    notify('Support reply (simulated)','Customer care replied in the sandbox.');save();render();});
  on('#amountForm',e=>{e.preventDefault();const d=formData(e.target),a=Number(d.amount),next=e.target.dataset.next;closeModal();
    if(S.suspended&&next!=='add')return toast('Account suspended in sandbox');
    if(next==='add'){S.wallet+=a;addTx('Add Money','Transfers',a,'Success','Simulated top-up '+(d.details||''));}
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
  if(a==='nav')go(el.dataset.view);
  else if(a==='close-modal'||a==='modal-back'&&e.target===el)closeModal();
  else if(a==='toggle-balance'){showBalance=!showBalance;render();}
  else if(a==='add-money')amountModal('Add Money (simulated)','add');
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
  const salt='demo-salt';S.user={name:'Demo User',phone:'+26771234567',email:'demo@example.invalid',username:'demo.user',dob:'1995-01-15',omang:'123456789'};
  S.pin=L.pinHashFormat(await hashPin('1234',salt),salt);S.wallet=2500;S.savings=750;S.loanBalance=0;S.permissionsSeen=true;
  S.accounts=[{label:'Orange Money (simulated)',number:'+26771234567',holder:'Demo User',primary:true}];
  S.favourites=[{name:'Demo Friend',number:'+26772345678'}];
  S.goals=[{name:'School fees',target:3000,saved:750}];
  S.rewards={code:'PULA-DEMO-123',points:120,invited:2,history:[{label:'Demo invite reward',points:50,date:new Date().toISOString()}]};
  addTx('Add Money','Transfers',2500,'Success','Demo top-up (simulated)');
  addTx('Savings deposit','Savings',750,'Success','Demo goal saving (simulated)');
  notify('Demo data loaded','Login PIN is 1234 in this sandbox demo. Simulated money only.');
  save();toast('Demo loaded — PIN 1234 (TEST MODE)');go('home');
}

if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('service-worker.js').catch(()=>{}));
view=S.user?(S.locked?'login':'home'):'welcome';
render();
