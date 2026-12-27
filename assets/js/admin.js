'use strict';
/* Pula Finance Admin — TEST MODE / SANDBOX demo. No hardcoded secret, no real
   lending/banking. Shares localStorage with index.html on same origin. */
const L=window.PulaLogic, KEY='pula_sandbox_v1';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let entered=sessionStorage.getItem('pula_admin_demo')==='1', selectedLoan=null;
function defaults(){return{user:null,wallet:0,loanBalance:0,savings:0,transactions:[],loans:[],notifications:[],support:[],dataRequests:[],config:{feePercent:20,rewardAmount:50},suspended:false,rewards:{points:0,history:[]}};}
function load(){try{return Object.assign(defaults(),JSON.parse(localStorage.getItem(KEY))||{});}catch{return defaults();}}
let S=load();const save=()=>localStorage.setItem(KEY,JSON.stringify(S));
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3000);}
function pill(s){const c=/approved|success|disbursed|repaid/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/pending|review/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
function notify(t,b){S.notifications.unshift({id:L.reference('N'),title:t,body:b,read:false,date:new Date().toISOString()});}

function render(){S=load();const app=$('#app');
 if(!entered){app.innerHTML=`<div class="logo"><div class="logo-mark">P</div><div><strong>Pula Finance Admin</strong><div class="muted small">TEST MODE / SANDBOX</div></div></div>
 <h1>Demo admin access</h1><div class="notice">This is a clearly labelled <strong>sandbox demo</strong> — there is no admin password or hardcoded secret, and this must never be used as production access control. Data is the simulated localStorage data from this browser only.</div>
 <button class="btn" id="enter">Enter sandbox admin (TEST MODE)</button><a class="btn secondary" href="index.html">Back to customer app</a>`;
 $('#enter').onclick=()=>{entered=true;sessionStorage.setItem('pula_admin_demo','1');render();};return;}
 const loans=S.loans, count=st=>loans.filter(l=>l.status===st).length;
 const outstanding=loans.filter(l=>['Approved','Disbursed'].includes(l.status)).reduce((a,l)=>a+Number(l.amount||0),0);
 const stats=[['Users (this browser)',S.user?1:0],['Loans',loans.length],['Pending',count('Pending')],['Under Review',count('Under Review')],['Approved',count('Approved')],['Rejected',count('Rejected')],['Disbursed (simulated)',count('Disbursed')],['Repaid',count('Repaid')],['Outstanding (simulated)',L.formatBWP(outstanding)],['Transactions',S.transactions.length]];
 app.innerHTML=`<div class="header"><div class="logo"><div class="logo-mark">P</div><div><strong>Pula Finance Admin</strong><div class="muted small">TEST MODE — simulated data only</div></div></div>
 <span><a class="btn smallbtn secondary" href="index.html">Customer app</a><button class="btn smallbtn danger" id="exit">Exit admin</button></span></div>
 <div class="grid">${stats.map(([k,v])=>`<div class="card"><div class="muted small">${k}</div><h2>${v}</h2></div>`).join('')}</div>

 <div class="card"><h2>Users</h2>${S.user?`<div class="listitem"><div><strong>${esc(S.user.name)}</strong> <span class="pill warn">Unverified sandbox</span><div class="muted small">${esc(L.maskPhone(S.user.phone))} · wallet ${L.formatBWP(S.wallet)} simulated</div></div>
 <span>${S.suspended?pill('Suspended'):pill('Active')}<button class="btn smallbtn ${S.suspended?'':'danger'}" id="suspend">${S.suspended?'Unsuspend':'Suspend'} user</button></span></div>`:'<p class="muted">No sandbox user yet. Register or load demo data in the customer app.</p>'}</div>

 <div class="card"><h2>Loan review</h2>${loans.length?loans.map((l,i)=>`<div class="listitem"><div><strong>${L.formatBWP(l.amount)}</strong> · ${esc(l.name||'')} · ${esc(l.purpose||'')}
 <div class="muted small">${esc(l.id)} · ${new Date(l.date).toLocaleString()} · fee simulation ${l.feePercent}% display only</div></div>
 <span>${pill(l.status)}<button class="btn smallbtn" data-loan="${i}">Review</button></span></div>`).join(''):'<p class="muted">No simulated loan applications.</p>'}
 <div id="loanDetail">${selectedLoan!=null&&loans[selectedLoan]?loanDetail(loans[selectedLoan],selectedLoan):''}</div></div>

 <div class="card"><h2>Support inbox</h2><div>${S.support.length?S.support.map(m=>`<div class="listitem"><div><strong>${m.from==='admin'?'Admin (demo)':m.from==='system'?'System':'Customer'}</strong><div class="muted">${esc(m.text)}</div><div class="muted small">${new Date(m.date).toLocaleString()}</div></div></div>`).join(''):'<p class="muted">No support messages.</p>'}</div>
 <form id="replyForm"><label>Reply as demo admin<input name="text" required placeholder="Simulated support reply"></label><button class="btn">Send reply</button></form></div>

 <div class="card"><h2>Configuration (sandbox)</h2><form id="configForm">
 <label>Loan fee simulation % (display only, never collected upfront)<input name="feePercent" type="number" min="0" max="100" step="0.5" value="${S.config.feePercent}"></label>
 <label>Reward amount (points)<input name="rewardAmount" type="number" min="0" step="1" value="${S.config.rewardAmount}"></label>
 <button class="btn">Save config</button></form></div>

 <div class="card"><h2>Broadcast notification (simulated)</h2><form id="broadcastForm">
 <label>Title<input name="title" required value="TEST MODE update"></label><label>Message<input name="body" required placeholder="Simulated announcement"></label>
 <button class="btn">Send to sandbox user</button></form></div>

 <div class="card"><h2>Data deletion requests</h2>${S.dataRequests?.length?S.dataRequests.map((r,i)=>`<div class="listitem"><span>${esc(r.id)} · ${new Date(r.date).toLocaleString()}</span><span>${pill(r.status)}
 <select data-del="${i}">${['Pending','Under Review','Approved','Rejected'].map(s=>`<option ${r.status===s?'selected':''}>${s}</option>`).join('')}</select></span></div>`).join(''):'<p class="muted">None.</p>'}</div>

 <div class="card"><h2>Recent transactions</h2>${S.transactions.slice(0,10).map(t=>`<div class="listitem"><div><strong>${esc(t.type)}</strong><div class="muted small">${esc(t.id)} · ${esc(t.category)}</div></div><span>${L.formatBWP(t.amount)} ${pill(t.status)}</span></div>`).join('')||'<p class="muted">No transactions found</p>'}</div>`;
 bind();
}
function loanDetail(l,i){const b=L.feeBreakdown(l.amount,l.feePercent);
 const rows=Object.entries(l).filter(([k])=>!['adminNote'].includes(k)).map(([k,v])=>`<tr><th>${esc(k)}</th><td>${esc(k==='omang'?L.mask(v):v)}</td></tr>`).join('');
 return `<h3>Loan ${esc(l.id)} — ${pill(l.status)}</h3><p class="muted">Fee simulation ${b.feePercent}% = ${L.formatBWP(b.fee)} (display only, no upfront collection). Net if disbursed (simulated): ${L.formatBWP(b.net)}.</p>
 <div style="overflow:auto"><table>${rows}</table></div>
 <form id="loanAction" data-i="${i}"><label>Status<select name="status">${['Pending','Under Review','Approved','Rejected','Disbursed','Repaid'].map(s=>`<option ${l.status===s?'selected':''}>${s}</option>`).join('')}</select></label>
 <label>Admin note<textarea name="note" rows="2">${esc(l.adminNote||'')}</textarea></label>
 <button class="btn">Save status / note</button></form>
 <div class="row"><button class="btn" data-quick="Approved" data-i="${i}">Approve</button><button class="btn danger" data-quick="Rejected" data-i="${i}">Reject</button><button class="btn secondary" data-quick="Disbursed" data-i="${i}">Disburse (simulated)</button></div>`;}
function setLoanStatus(i,status,note){const l=S.loans[i],prev=l.status;l.status=status;if(note!=null)l.adminNote=note;
 if(status==='Disbursed'&&prev!=='Disbursed'){const net=L.feeBreakdown(l.amount,l.feePercent).net;S.wallet+=net;S.loanBalance+=Number(l.amount);
  S.transactions.unshift({id:L.reference('PF'),type:'Loan disbursed (simulated)',category:'Loans',amount:net,status:'Success',desc:'Simulated disbursement '+l.id,date:new Date().toISOString()});}
 if(status==='Repaid')S.loanBalance=Math.max(0,S.loanBalance-Number(l.amount));
 notify('Loan status updated (simulated)',`${l.id}: ${status}`);save();render();toast('Loan '+status+' (simulated)');}
function bind(){
 $('#exit').onclick=()=>{entered=false;sessionStorage.removeItem('pula_admin_demo');render();};
 const sp=$('#suspend');if(sp)sp.onclick=()=>{S.suspended=!S.suspended;notify(S.suspended?'Account suspended (sandbox)':'Account unsuspended (sandbox)','Demo admin action.');save();render();};
 document.querySelectorAll('[data-loan]').forEach(b=>b.onclick=()=>{selectedLoan=Number(b.dataset.loan);render();});
 document.querySelectorAll('[data-quick]').forEach(b=>b.onclick=()=>setLoanStatus(Number(b.dataset.i),b.dataset.quick));
 const la=$('#loanAction');if(la)la.onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(la));setLoanStatus(Number(la.dataset.i),d.status,d.note);};
 $('#replyForm').onsubmit=e=>{e.preventDefault();const text=new FormData(e.target).get('text');S.support.push({from:'admin',text,date:new Date().toISOString()});notify('Support reply (simulated)',text);save();render();};
 $('#configForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));S.config.feePercent=Number(d.feePercent);S.config.rewardAmount=Number(d.rewardAmount);save();render();toast('Sandbox config saved');};
 $('#broadcastForm').onsubmit=e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));notify(d.title,d.body);save();render();toast('Broadcast sent (simulated)');};
 document.querySelectorAll('[data-del]').forEach(sel=>sel.onchange=()=>{S.dataRequests[Number(sel.dataset.del)].status=sel.value;save();render();});
}
if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('service-worker.js').catch(()=>{}));
render();
