'use strict';
/* Pula Finance Admin — TEST MODE / SANDBOX demo. No hardcoded secret, no real
   lending/banking. Shares localStorage with index.html on same origin.
   Premium admin layout built only from the existing app.css classes, so the
   palette in CSS (bg #15191F, card #222B35, primary #087EA4, accent #55C7E8)
   applies throughout. Fees are display-only simulations, never collected. */
const L=window.PulaLogic, KEY='pula_sandbox_v1';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let entered=sessionStorage.getItem('pula_admin_demo')==='1', selectedLoan=null;
function defaults(){return{user:null,wallet:0,loanBalance:0,savings:0,transactions:[],loans:[],notifications:[],support:[],dataRequests:[],config:{feePercent:20,rewardAmount:50,welcomeBonus:100,withdrawalMin:200},suspended:false,rewards:{points:0,history:[]}};}
function load(){try{const s=Object.assign(defaults(),JSON.parse(localStorage.getItem(KEY))||{});
  for(const k of['transactions','loans','notifications','support','dataRequests'])if(!Array.isArray(s[k]))s[k]=[];
  s.config=Object.assign({feePercent:20,rewardAmount:50,welcomeBonus:100,withdrawalMin:200},s.config||{});return s;}catch{return defaults();}}
let S=load();const save=()=>localStorage.setItem(KEY,JSON.stringify(S));
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3000);}
function pill(s){const c=/approved|demo payment completed|success|disbursed|repaid/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/submitted|pending|review/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
function notify(t,b){S.notifications.unshift({id:L.reference('N'),title:t,body:b,read:false,date:new Date().toISOString()});}
const fmtDate=d=>{const x=new Date(d);return Number.isNaN(x.getTime())?'—':x.toLocaleString();};
const sectionHead=(title,sub)=>`<div class="header"><h2>${esc(title)}</h2><span class="pill warn">TEST MODE</span></div>${sub?`<p class="muted small">${esc(sub)}</p>`:''}`;

function render(){S=load();const app=$('#app');
 if(!entered){app.innerHTML=`<div class="card wallet"><div class="logo"><div class="logo-mark">P</div><div><strong>Pula Finance Admin</strong><div class="small">TEST MODE / SANDBOX</div></div></div>
 <h1>Demo admin access</h1><p class="small">Premium sandbox console for simulated users, loans, demo payments and support — in this browser only.</p></div>
 <div class="notice">This is a clearly labelled <strong>sandbox demo</strong> — there is no admin password or hardcoded secret, and this must never be used as production access control. Data is the simulated localStorage data from this browser only. No real money moves here, and any fee shown is display-only and never collected.</div>
 <div class="grid" style="margin-top:12px">
  <div class="quick"><b>◉</b>TEST MODE only</div>
  <div class="quick"><b>⬡</b>No secret / no login</div>
  <div class="quick"><b>▦</b>Simulated analytics</div>
  <div class="quick"><b>✓</b>Demo payments labelled</div>
 </div>
 <button class="btn" id="enter">Enter sandbox admin (TEST MODE)</button><a class="btn secondary" href="index.html">Back to customer app</a>`;
 $('#enter').onclick=()=>{entered=true;sessionStorage.setItem('pula_admin_demo','1');render();};return;}

 const loans=S.loans, count=st=>loans.filter(l=>l.status===st).length;
 /* Outstanding simulated principal: current approved-simulated loans count
    alongside the legacy Approved status and already-Disbursed loans. */
 const outstanding=loans.filter(l=>['Approved','Approved (simulated)','Disbursed'].includes(l.status)).reduce((a,l)=>a+Number(l.amount||0),0);
 /* Simulated demo-payment records only — clearly test records, never a real
    collection. Matches both the category and the legacy type wording. */
 const demoPayments=S.transactions.filter(t=>t.category==='Demo Payment'||String(t.type||'').includes('Demo payment'));
 const demoPaymentTotal=demoPayments.reduce((a,t)=>a+Math.abs(Number(t.amount||0)),0);
 const byCat=c=>S.transactions.filter(t=>t.category===c);
 const sumAbs=list=>list.reduce((a,t)=>a+Math.abs(Number(t.amount||0)),0);
 const welcomeBonuses=byCat('Welcome Bonus'),demoDeposits=byCat('Demo Deposits'),demoWithdrawals=byCat('Demo Withdrawals');
 const loanFees=S.transactions.filter(t=>['Loan Fee Simulations','Demo Payment'].includes(t.category));
 const stats=[
  ['Users (this browser)',S.user?1:0,'Sandbox account on this device'],
  ['Loans',loans.length,'All simulated applications'],
  ['Submitted',count('Submitted'),'New simulated applications'],
  ['Pending',count('Pending'),'Legacy status'],
  ['Under Review',count('Under Review'),'Awaiting admin decision'],
  ['Demo Payment Completed',count('Demo Payment Completed'),'Test payment step completed'],
  ['Approved (simulated)',count('Approved (simulated)'),'Simulated approval only'],
  ['Approved',count('Approved'),'Legacy status'],
  ['Rejected (simulated)',count('Rejected (simulated)'),'Simulated rejection only'],
  ['Rejected',count('Rejected'),'Legacy status'],
  ['Disbursed (simulated)',count('Disbursed'),'No real funds sent'],
  ['Repaid',count('Repaid'),'Simulated repayments'],
  ['Outstanding (simulated)',L.formatBWP(outstanding),'Approved + Approved (simulated) + Disbursed'],
  ['Demo payments (test)',demoPayments.length,`${L.formatBWP(demoPaymentTotal)} simulated — never collected`],
  ['Welcome bonuses (DEMO)',welcomeBonuses.length,`${L.formatBWP(sumAbs(welcomeBonuses))} DEMO BWP — no cash value`],
  ['Demo deposits',demoDeposits.length,`${L.formatBWP(sumAbs(demoDeposits))} simulated`],
  ['Demo withdrawals',demoWithdrawals.length,`${L.formatBWP(sumAbs(demoWithdrawals))} simulated — not redeemable`],
  ['Loan fee simulations',loanFees.length,`${L.formatBWP(sumAbs(loanFees))} simulated from DEMO wallets`],
  ['User wallet balance (DEMO)',L.formatBWP(S.wallet),'This browser sandbox user'],
  ['Transactions',S.transactions.length,'All sandbox records'],
 ];
 app.innerHTML=`<div class="header"><div class="logo"><div class="logo-mark">P</div><div><strong>Pula Finance Admin</strong><div class="muted small">TEST MODE — simulated data only</div></div></div>
 <span><a class="btn smallbtn secondary" href="index.html">Customer app</a><button class="btn smallbtn danger" id="exit">Exit admin</button></span></div>

 <div class="card wallet"><div class="header"><span class="pill warn">TEST MODE / SANDBOX</span><span class="small">No real lending or banking</span></div>
 <p class="small" style="margin-bottom:0">Outstanding (simulated)</p><h1 style="margin-top:2px">${esc(L.formatBWP(outstanding))}</h1>
 <p class="small">${loans.length} simulated loan${loans.length===1?'':'s'} · ${count('Submitted')} submitted · ${count('Demo Payment Completed')} demo payment completed · ${demoPayments.length} demo-payment test record${demoPayments.length===1?'':'s'}<br>
 Fee simulation is <strong>display only and never collected</strong> — no upfront fee, no real payment, no real disbursement.</p></div>

 <div class="header"><h2>Analytics</h2><span class="pill">Simulated</span></div>
 <p class="muted small">Live counts from this browser's sandbox data, including the legacy Pending / Approved / Rejected statuses alongside the current simulated workflow.</p>
 <div class="grid">${stats.map(([k,v,sub])=>`<div class="card" style="margin:0"><div class="muted small">${esc(k)}</div><h2>${esc(v)}</h2><div class="muted small">${esc(sub)}</div></div>`).join('')}</div>

 <div class="card">${sectionHead('Users','Sandbox account stored in this browser. Suspension is a simulated admin action only.')}
 ${S.user?`<div class="listitem"><div><strong>${esc(S.user.name)}</strong> <span class="pill warn">Unverified sandbox</span><div class="muted small">${esc(L.maskPhone(S.user.phone))} · DEMO wallet ${esc(L.formatBWP(S.wallet))} (no cash value)${S.user.orangeNumber?` · Orange ${esc(L.maskPhone(S.user.orangeNumber))}`:''}</div></div>
 <span>${S.suspended?pill('Suspended'):pill('Active')}<button class="btn smallbtn ${S.suspended?'':'danger'}" id="suspend">${S.suspended?'Unsuspend':'Suspend'} user</button></span></div>`:'<p class="muted">No sandbox user yet. Register or load demo data in the customer app.</p>'}</div>

 <div class="card">${sectionHead('Loan review','Review simulated applications, update status and notes, or use the quick simulated decisions. Fees are display-only and never collected.')}
 ${loans.length?loans.map((l,i)=>`<div class="listitem"><div><strong>${esc(L.formatBWP(l.amount))}</strong> · ${esc(l.name||'')} · ${esc(l.purpose||'')}
 <div class="muted small">${esc(l.id)} · ${esc(fmtDate(l.date))} · fee simulation ${esc(l.feePercent)}% display only</div></div>
 <span>${pill(l.status)}<button class="btn smallbtn" data-loan="${i}">Review</button></span></div>`).join(''):'<p class="muted">No simulated loan applications.</p>'}
 <div id="loanDetail">${selectedLoan!=null&&loans[selectedLoan]?loanDetail(loans[selectedLoan],selectedLoan):''}</div></div>

 <div class="card">${sectionHead('Simulated demo-payment records','TEST MODE test records only — no real payment was collected and no fee is ever collected.')}
 <div class="notice"><strong>Clearly test data:</strong> ${demoPayments.length} simulated demo-payment record${demoPayments.length===1?'':'s'} totalling ${esc(L.formatBWP(demoPaymentTotal))} (simulated). These records exist only to demonstrate the flow in this browser.</div>
 ${demoPayments.length?demoPayments.map(t=>`<div class="listitem"><div><strong>${esc(t.type)}</strong> <span class="pill warn">TEST MODE</span>
 <div class="muted small">${esc(t.id)} · ${esc(t.category)}${t.date?` · ${esc(fmtDate(t.date))}`:''}${t.desc?`<br>${esc(t.desc)}`:''}</div></div>
 <span><strong>${esc(L.formatBWP(t.amount))}</strong> ${pill(t.status||'Simulated')}</span></div>`).join(''):'<p class="muted">No simulated demo-payment records yet. Completed demo payments from the customer app will appear here, clearly labelled as test records.</p>'}</div>

 <div class="card">${sectionHead('Demo wallet activity','Welcome bonuses, demo deposits/withdrawals and loan-fee simulations in this browser. DEMO BWP only — no cash value, nothing redeemable.')}
 ${[['Welcome Bonus',welcomeBonuses],['Demo Deposits',demoDeposits],['Demo Withdrawals',demoWithdrawals],['Loan Fee Simulations',loanFees]].map(([title,list])=>`
 <h3>${title} (${list.length} · ${esc(L.formatBWP(sumAbs(list)))})</h3>
 ${list.length?list.map(t=>`<div class="listitem"><div><strong>${esc(t.type)}</strong> <span class="pill warn">TEST MODE</span>
 <div class="muted small">${esc(t.id)} · ${esc(t.category)}${t.date?` · ${esc(fmtDate(t.date))}`:''}${t.desc?`<br>${esc(t.desc)}`:''}</div></div>
 <span><strong>${esc(L.formatBWP(t.amount))}</strong> ${pill(t.status||'Simulated')}</span></div>`).join(''):'<p class="muted">None yet.</p>'}`).join('')}</div>

 <div class="card">${sectionHead('Support inbox','Simulated conversation with the sandbox customer.')}
 <div>${S.support.length?S.support.map(m=>`<div class="listitem"><div><strong>${m.from==='admin'?'Admin (demo)':m.from==='system'?'System':'Customer'}</strong><div class="muted">${esc(m.text)}</div><div class="muted small">${esc(fmtDate(m.date))}</div></div></div>`).join(''):'<p class="muted">No support messages.</p>'}</div>
 <form id="replyForm"><label>Reply as demo admin<input name="text" required placeholder="Simulated support reply"></label><button class="btn">Send reply</button></form></div>

 <div class="card">${sectionHead('Configuration (sandbox)','These settings affect simulations in this browser only.')}
 <div class="notice">The loan fee percentage is a <strong>display-only simulation</strong>. It is never collected upfront and no demo payment collects a real fee.</div>
 <form id="configForm">
 <label>Loan fee simulation % (display only, never collected upfront)<input name="feePercent" type="number" min="0" max="100" step="0.5" value="${esc(S.config.feePercent)}"></label>
 <label>Reward amount (points)<input name="rewardAmount" type="number" min="0" step="1" value="${esc(S.config.rewardAmount)}"></label>
 <label>Welcome bonus (DEMO BWP, new registrations)<input name="welcomeBonus" type="number" min="0" step="1" value="${esc(S.config.welcomeBonus)}"></label>
 <label>Minimum demo withdrawal (DEMO BWP)<input name="withdrawalMin" type="number" min="0" step="1" value="${esc(S.config.withdrawalMin)}"></label>
 <button class="btn">Save config</button></form></div>

 <div class="card">${sectionHead('Broadcast notification (simulated)','Sends an in-app sandbox notification to the demo user in this browser.')}
 <form id="broadcastForm">
 <label>Title<input name="title" required value="TEST MODE update"></label><label>Message<input name="body" required placeholder="Simulated announcement"></label>
 <button class="btn">Send to sandbox user</button></form></div>

 <div class="card">${sectionHead('Data deletion requests','Simulated privacy requests from the sandbox customer.')}
 ${S.dataRequests?.length?S.dataRequests.map((r,i)=>`<div class="listitem"><span>${esc(r.id)} · ${esc(fmtDate(r.date))}</span><span>${pill(r.status)}
 <select data-del="${i}">${['Pending','Under Review','Approved','Rejected'].map(s=>`<option ${r.status===s?'selected':''}>${s}</option>`).join('')}</select></span></div>`).join(''):'<p class="muted">None.</p>'}</div>

 <div class="card">${sectionHead('Transaction history (all demo activity)','Simulated wallet and loan records with DEMO references in this browser.')}
 ${S.transactions.slice(0,50).map(t=>`<div class="listitem"><div><strong>${esc(t.type)}</strong><div class="muted small">${esc(t.id)} · ${esc(t.category)}${t.date?` · ${esc(fmtDate(t.date))}`:''}${t.desc?`<br>${esc(t.desc)}`:''}</div></div><span>${esc(L.formatBWP(t.amount))} ${pill(t.status)}</span></div>`).join('')||'<p class="muted">No transactions found</p>'}</div>`;
 bind();
}
function loanDetail(l,i){const b=L.feeBreakdown(l.amount,l.feePercent);
 const rows=Object.entries(l).filter(([k])=>!['adminNote'].includes(k)).map(([k,v])=>`<tr><th>${esc(k)}</th><td>${esc(k==='omang'?L.mask(v):v)}</td></tr>`).join('');
 const ready=['Approved','Approved (simulated)'].includes(l.status);
 return `<div class="card" style="margin-bottom:0"><div class="header"><h3>Loan ${esc(l.id)}</h3><span>${pill(l.status)}<button class="btn smallbtn secondary" data-close-loan="1">Close</button></span></div>
 <div class="notice">TEST MODE — fee simulation ${esc(b.feePercent)}% = ${esc(L.formatBWP(b.fee))} (<strong>display only, never collected</strong>, no upfront collection). Net if disbursed (simulated): ${esc(L.formatBWP(b.net))}.</div>
 ${ready?'<p class="muted small">Approved in simulation — ready for simulated disbursement below. No real funds will be sent.</p>':''}
 ${l.status==='Demo Payment Completed'?'<p class="muted small">Demo payment step completed as a test record only — no real payment or fee was collected.</p>':''}
 <div style="overflow:auto"><table>${rows}</table></div>
 <form id="loanAction" data-i="${i}"><label>Status<select name="status">${['Submitted','Under Review','Demo Payment Completed','Approved (simulated)','Rejected (simulated)','Pending','Approved','Rejected','Disbursed','Repaid'].map(s=>`<option ${l.status===s?'selected':''}>${s}</option>`).join('')}</select></label>
 <label>Admin note<textarea name="note" rows="2">${esc(l.adminNote||'')}</textarea></label>
 <button class="btn">Save status / note</button></form>
 <div class="row"><button class="btn" data-quick="Approved (simulated)" data-i="${i}">Approve (simulated)</button><button class="btn danger" data-quick="Rejected (simulated)" data-i="${i}">Reject (simulated)</button><button class="btn secondary" data-quick="Disbursed" data-i="${i}">Disburse (simulated)</button></div></div>`;}
function setLoanStatus(i,status,note){const l=S.loans[i];if(!l)return;const prev=l.status;l.status=status;if(note!=null)l.adminNote=note;
 /* Simulated disbursement credits the sandbox wallet once. It works from the
    legacy Approved status and from Approved (simulated) alike (as before, the
    admin may also set Disbursed directly from the status select). */
 if(status==='Disbursed'&&prev!=='Disbursed'){const net=L.feeBreakdown(l.amount,l.feePercent).net;S.wallet+=net;S.loanBalance+=Number(l.amount);
  S.transactions.unshift({id:L.reference('PF'),type:'Loan disbursement simulation',category:'Loan Disbursement Simulations',amount:net,status:'Success',desc:'Simulated disbursement '+l.id,date:new Date().toISOString()});}
 if(status==='Repaid'&&prev!=='Repaid')S.loanBalance=Math.max(0,S.loanBalance-Number(l.amount));
 notify('Loan status updated (simulated)',`${l.id}: ${status}`);save();render();toast('Loan '+status+' (simulated)');}
function bind(){
 $('#exit').onclick=()=>{entered=false;sessionStorage.removeItem('pula_admin_demo');render();};
 const sp=$('#suspend');if(sp)sp.onclick=()=>{S.suspended=!S.suspended;notify(S.suspended?'Account suspended (sandbox)':'Account unsuspended (sandbox)','Demo admin action.');save();render();};
 document.querySelectorAll('[data-loan]').forEach(b=>b.onclick=()=>{selectedLoan=Number(b.dataset.loan);render();});
 document.querySelectorAll('[data-close-loan]').forEach(b=>b.onclick=()=>{selectedLoan=null;render();});
 document.querySelectorAll('[data-quick]').forEach(b=>b.onclick=()=>setLoanStatus(Number(b.dataset.i),b.dataset.quick));
 const la=$('#loanAction');if(la)la.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(la));setLoanStatus(Number(la.dataset.i),d.status,d.note);};
 $('#replyForm').onsubmit=e=>{e.preventDefault();const text=new FormData(e.target).get('text');S.support.push({from:'admin',text,date:new Date().toISOString()});notify('Support reply (simulated)',text);save();render();};
 $('#configForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));S.config.feePercent=Number(d.feePercent);S.config.rewardAmount=Number(d.rewardAmount);S.config.welcomeBonus=Number(d.welcomeBonus);S.config.withdrawalMin=Number(d.withdrawalMin);save();render();toast('Sandbox config saved');};
 $('#broadcastForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));notify(d.title,d.body);save();render();toast('Broadcast sent (simulated)');};
 document.querySelectorAll('[data-del]').forEach(sel=>sel.onchange=()=>{S.dataRequests[Number(sel.dataset.del)].status=sel.value;save();render();});
}
if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('service-worker.js').catch(()=>{}));
render();
