'use strict';
/* Zaka — Your Money. Your Opportunities.
   Local mode (until the server is deployed): account data is stored on this
   device. Customer actions never credit or debit a balance by themselves —
   deposits, transfers, bills, airtime, savings moves and rewards are
   recorded as Pending Verification, and withdrawals as Pending Processing,
   until an admin verifies/processes them. Passwords and PINs are hashed
   locally; server authentication replaces this when deployed. */
const L = window.ZakaLogic;
const KEY = 'zaka_v1';
const LEGACY_KEYS = ['pula_sandbox_v1']; // read once, for continuity, then removed
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const COMPANY={brand:'Zaka',operator:'Zaka (operated by Zaka Company Limited)',jurisdiction:'Republic of Botswana',email:'zakapulacompany2345@go.ke',tagline:'Your Money. Your Opportunities.'};
const emailLink=()=>`<a href="mailto:${COMPANY.email}">${COMPANY.email}</a>`;
const companyLine=()=>`Zaka (operated by Zaka Company Limited) · Republic of Botswana · ${emailLink()}`;
let view = 'splash', showBalance = true, txFilter = 'All', transferDraft = {},
    loanStep = 1, loanData = {}, currentLoanId = null, depositDraft = null,
    withdrawDraft = null, legalDoc = 'terms', pendingIntent = null,
    deferredInstallPrompt = null, installDismissed = false, splashTimer = null;

function defaults(){return {id:null,user:null,pin:null,password:null,locked:false,suspended:false,
 wallet:0,loanBalance:0,savings:0,transactions:[],loans:[],goals:[],accounts:[],
 favourites:[],notifications:[],support:[],dataRequests:[],
 rewards:{code:'',points:0,history:[],invited:0},
 config:{...L.DEFAULT_CONFIG},
 settings:{language:'English',notifications:true,contacts:false,marketing:false,hideBalance:false,theme:'light'},
 permissionsSeen:false};}
function normaliseState(x){
  const d=defaults(),out=Object.assign(d,x||{});
  out.config=Object.assign({},L.DEFAULT_CONFIG,(x&&x.config)||{});
  // Older config names carried over once; promotion stays off unless enabled.
  if(x&&x.config&&x.config.promoAmount==null&&x.config.welcomeBonus!=null)out.config.promoAmount=Number(x.config.welcomeBonus)||100;
  if(!out.config.orangeReceivingNumber)out.config.orangeReceivingNumber=L.DEMO_PAYMENT_NUMBER;
  out.config.promoEnabled=out.config.promoEnabled===true;
  out.settings=Object.assign(d.settings,(x&&x.settings)||{});
  for(const k of['transactions','loans','goals','accounts','favourites','notifications','support','dataRequests'])
    if(!Array.isArray(out[k]))out[k]=[];
  // Normalise any earlier record labels carried over by the migration.
  out.transactions.forEach(t=>{
    const c=String(t.category||'');
    if(/deposit/i.test(c))t.category='Deposits';
    else if(/withdrawal/i.test(c))t.category='Withdrawals';
    else if(/fee|payment/i.test(c))t.category='Loan Fees';
    else if(/disbursement/i.test(c))t.category='Loans';
    else if(/welcome|bonus/i.test(c))t.category='Joining Reward';
    if(/withdrawal completed/i.test(t.status||''))t.status='Completed';
    if(t.status==='Pending')t.status='Pending Verification';
    if(t.category==='Loans'&&/^(Submitted|Under Review|Approved)$/.test(t.status||''))
      t.status=L.normalizeLoanStatus(t.status);});
  out.loans.forEach(l=>{
    // Legacy Submitted/Under Review -> Pending Approval;
    // legacy Approved -> Approved – Not Disbursed (never auto-credited).
    l.status=L.normalizeLoanStatus(l.status);
    if(!Array.isArray(l.history)||!l.history.length)
      l.history=[{from:null,to:l.status,status:l.status,reason:null,
        note:'Application submitted',actor:null,at:l.date||new Date().toISOString(),
        date:l.date||new Date().toISOString()}];
    if(l.paymentSubmission&&typeof l.paymentSubmission!=='object')delete l.paymentSubmission;});
  return out;
}
/* Multi-account store: several people can register separate accounts on
   this device, each isolated. There is NO seeded/default account and no
   auto-login: an account exists only when a person creates it, and logout
   clears the session so the next person can log in or create an account. */
let DB=null;
function guestState(){const g=defaults();g.config=DB?DB.config:{...L.DEFAULT_CONFIG};
  if(DB&&DB.settings)g.settings={...g.settings,...DB.settings};return g;}
function normaliseStore(parsed){
  if(parsed&&Array.isArray(parsed.accounts)){
    const store=L.createAccountStore(parsed.config,parsed.settings);
    store.accounts=parsed.accounts.filter(a=>a&&a.user).map(a=>normaliseState(a));
    store.accounts.forEach(a=>{if(!a.id)a.id=L.reference('ZK-ACC');a.user.id=a.id;a.config=store.config;});
    store.session=parsed.session&&store.accounts.some(a=>a.id===parsed.session.accountId)
      ?{accountId:parsed.session.accountId,locked:parsed.session.locked===true}:null;
    return store;
  }
  // Earlier single-account shape: keep that person's account, but do NOT
  // log them in by default — they log in with their own number and PIN,
  // and anyone else can create their own separate account.
  const single=normaliseState(parsed||{});
  const store=L.createAccountStore(single.config,single.settings);
  if(single.user){single.id=single.id||L.reference('ZK-ACC');single.user.id=single.id;
    single.config=store.config;single.locked=false;store.accounts=[single];}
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
function activeAccount(){return L.sessionAccount(DB);}
function load(){DB=loadStore();const a=activeAccount();
  if(a){a.locked=!!DB.session.locked;a.config=DB.config;return a;}
  return guestState();}
let S = load();
function save(){
  if(S&&S.id&&S.user){
    const i=DB.accounts.findIndex(a=>a.id===S.id);
    if(i>=0)DB.accounts[i]=S;else DB.accounts.push(S);
  }
  if(S){DB.config=S.config;DB.settings=S.settings;}
  localStorage.setItem(KEY,JSON.stringify(DB));
}
function reload(){const keep=S;S=load();if(keep&&S&&keep.id&&keep.id===S.id){/* fresh copy from storage */}}
function isLoggedIn(){return !!(DB.session&&activeAccount()&&!DB.session.locked);}
function toast(m){$('#toastRoot').innerHTML=`<div class="toast">${esc(m)}</div>`;setTimeout(()=>$('#toastRoot').innerHTML='',3800);}
function modal(html){$('#modalRoot').innerHTML=`<div class="modal-back" data-action="modal-back"><div class="modal" role="dialog" aria-modal="true">${html}<button class="btn secondary" data-action="close-modal">Close</button></div></div>`;}
function closeModal(){$('#modalRoot').innerHTML='';}
function notify(title,body,type,reference){S.notifications.unshift({id:L.reference('ZK-N'),title,body,type:type||'info',reference:reference||null,read:false,date:new Date().toISOString()});}
function notifyEvent(event,details){const n=L.notificationFor(event,details||{});
  S.notifications.unshift({id:L.reference('ZK-N'),...n});return n;}
/* Honest screenshot limitation: a web/PWA build cannot block screenshots
   or screen recording. Only a native build (e.g. Capacitor + Android
   FLAG_SECURE) can — see docs/CAPACITOR.md. Shown on sensitive screens. */
function privacyNotice(){return `<div class="notice privacy-note"><strong>Privacy:</strong> this web app cannot block screenshots or screen recording. Never share screenshots showing your balance, PIN, references or transaction IDs. Screenshot blocking is only possible in a native app build.</div>`;}
function installCard(){if(!deferredInstallPrompt||installDismissed)return '';
  return `<div class="card install-card"><h3>Install Zaka</h3>
  <p class="muted">Add Zaka to your home screen for a full-screen app experience. Installing does not change your account or balances.</p>
  <div class="row"><button class="btn" data-action="install-app">Install app</button>
  <button class="btn secondary" data-action="dismiss-install">Not now</button></div></div>`;}
function passwordField(label,name,attrs='',hint=''){
  return `<label>${label}${hint?`<span class="hint">${hint}</span>`:''}
  <span class="password-field"><input name="${name}" type="password" data-sensitive="1" ${attrs}>
  <button type="button" class="password-toggle" data-action="toggle-password" data-target="${name}" aria-label="Show or hide ${esc(label)}" aria-pressed="false">Show</button></span></label>`;}
function addTx(type,category,amount,status,desc,idempotencyKey){
  if(idempotencyKey){const old=S.transactions.find(t=>t.idempotencyKey===idempotencyKey);if(old)return old;}
  const t={id:L.reference('ZK'),type,category,amount:Number(amount)||0,
    status:status||'Pending Verification',desc:desc||type,
    date:new Date().toISOString(),idempotencyKey:idempotencyKey||null};
  S.transactions.unshift(t);return t;}
function walletAdapter(){return {get balance(){return S.wallet;},set balance(v){S.wallet=v;},
  joiningRewardGranted:!!S.user?.joiningRewardGranted,transactions:S.transactions,seenKeys:{}};}
function registeredOrange(){const a=S.accounts.find(x=>x.primary)||S.accounts[0];
  if(a)return{number:a.number,holder:a.holder||S.user?.name||''};
  return S.user?.orangeNumber?{number:S.user.orangeNumber,holder:S.user.orangeHolder||S.user.name}:null;}
function receivingNumber(){return String(S.config.orangeReceivingNumber||L.DEMO_PAYMENT_NUMBER);}
function receivingWarning(){
  const n=receivingNumber();
  if(L.isTestDestination(n))return `<div class="notice"><strong>Simulated / test destination:</strong> <strong>${esc(n)}</strong> is a demo number, not an active Orange Money account. <strong>Do not send real money to this test number.</strong> No payment sent to it can be received or verified. Deposits can only be credited after a real receiving number is configured and your payment is verified.</div>`;
  return `<div class="info">Orange Money is a third-party payment service; Zaka does not claim an official partnership or affiliation with Orange Money. Send only to the Zaka receiving number shown here (the receiving account is operated for Zaka, not by Orange Money): <strong>${esc(n)}</strong>. Always check the number and use your unique reference. Your balance is credited only after your payment is verified — never on submission alone.</div>`;}
async function hashSecret(secret,salt){const data=new TextEncoder().encode(salt+':'+secret);
  const buf=await crypto.subtle.digest('SHA-256',data);
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');}
function initials(n){return String(n||'Z').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()||'Z';}
function statusPill(s){const c=/disbursed|approved|verified|completed|credited|repaid|active/i.test(s)?'ok':/reject|fail|suspend/i.test(s)?'bad':/pending|review|submitted|on hold|processing/i.test(s)?'warn':'';return `<span class="pill ${c}">${esc(s)}</span>`;}
function logo(){return `<div class="logo"><div class="logo-mark">Z</div><div><strong>Zaka</strong><div class="muted small">Your Money. Your Opportunities.</div></div></div>`;}
/* Real Botswana photographs (Wikimedia Commons, credits in IMAGE-CREDITS.md).
   Local WebP first; if a binary asset is missing on the host, fall back to the
   same Commons file so the live site never shows broken imagery. */
const COMMONS='https://commons.wikimedia.org/wiki/Special:FilePath/';
const PHOTOS={
 gaborone:['assets/images/gaborone.webp','Gaborone, capital of Botswana',COMMONS+'Gaborone_Main_Mall_20200211.jpg?width=1200'],
 cattle:['assets/images/cattle.webp','Cattle farming in Botswana',COMMONS+'Cattle_in_side_the_kraal.jpg?width=1200'],
 farming:['assets/images/farming.webp','Farming in Botswana',COMMONS+'This_image_shows_the_beautiful_landscape_of_a_farmland_in_Mookane%2C_Botswana._The_are_green_crops_showing_maize_or_African_corn%2C_morogo_including_the_beautiful_Botswana_sunset.jpg?width=1200'],
 flag:['assets/images/flag.webp','The national flag of Botswana',COMMONS+'Botswana_flag.jpg?width=1200'],
 landscape:['assets/images/landscape.webp','Botswana landscape',COMMONS+'Dusk_over_Okavango.jpg?width=1200'],
 market:['assets/images/market.webp','Small business in Botswana',COMMONS+'Gaborone%2C_Main_mall_vegetable_market_business.jpg?width=1200'],
 education:['assets/images/education.webp','Education in Botswana',COMMONS+'St._Joseph%27s_College_students.JPG?width=1200'],
 road:['assets/images/road.webp','Roads and transport in Botswana',COMMONS+'A1_road_Botswana.jpg?width=1200']};
const PHOTO_FALLBACK="if(this.dataset.f){var f=this.dataset.f;this.removeAttribute('data-f');this.src=f}else{var c=this.closest('figure');if(c)c.remove();else this.remove()}";
function photo(key,cls){const ph=PHOTOS[key];if(!ph)return'';return `<img class="${cls||'photo'}" src="${ph[0]}" data-f="${ph[2]}" alt="${ph[1]}" loading="lazy" decoding="async" onerror="${PHOTO_FALLBACK}">`;}
function photoCard(key,title,sub){const ph=PHOTOS[key];if(!ph)return'';return `<figure class="photo-card"><img src="${ph[0]}" data-f="${ph[2]}" alt="${ph[1]}" loading="lazy" decoding="async" onerror="${PHOTO_FALLBACK}"><figcaption>${title}<small>${sub}</small></figcaption></figure>`;}
function field(label,name,type='text',val='',attrs=''){return `<label>${label}<input name="${name}" type="${type}" value="${esc(val)}" ${attrs}></label>`;}
/* Botswana phone fields show +267 by default; the person only enters the
   eight digits after it. Pasting/typing 267XXXXXXXX or +267XXXXXXXX is
   also accepted and reduced to those eight digits by bindPhoneInputs(). */
function phoneField(label,name,val='',attrs='',hint='Enter the 8 digits after +267.'){
  return `<label>${label}${hint?`<span class="hint">${hint}</span>`:''}<span class="phone-input"><span class="phone-prefix" aria-hidden="true">+267</span><input name="${name}" type="tel" value="${esc(L.phoneLocalDigits(val))}" inputmode="tel" autocomplete="tel-national" placeholder="71 092 161" maxlength="16" data-botswana-phone="1" aria-label="${esc(label)}, Botswana country code +267" ${attrs}></span></label>`;
}
function loginIdentifierField(){
  return `<label>Phone or email<span class="hint">For a phone number, enter the 8 digits after +267. You can also enter your email.</span><span class="phone-input"><span class="phone-prefix" aria-hidden="true">+267</span><input name="identifier" type="text" value="" autocomplete="username" placeholder="71 092 161 or you@example.com" maxlength="120" data-phone-or-email="1" aria-label="Phone number with Botswana country code +267, or email" required></span></label>`;
}
function formData(form){return Object.fromEntries(new FormData(form).entries());}
function licensingDisclosure(){return `<div class="notice"><strong>Important disclosure:</strong> Zaka is operated by <strong>Zaka Company Limited</strong> in the <strong>Republic of Botswana</strong>. Contact: ${emailLink()}. Zaka's licensing status has <strong>not been independently verified</strong>, and no licence number is stated here. Nothing in this app is a claim that Zaka is licensed, insured, a bank, or affiliated or in partnership with Orange Money. Do not send money to any test destination or unverified number.</div>`;}
function pendingModal(title,ref,amount,extra){
  modal(`<div class="successicon">◷</div><h2>${esc(title)}</h2>
  <p>Reference <strong>${esc(ref)}</strong>${amount!=null?`<br>Amount <strong>${L.formatBWP(amount)}</strong>`:''}<br>Status ${statusPill(extra&&extra.status||'Pending Verification')}</p>
  <p class="muted">${esc(extra&&extra.body||'Your request has been recorded. No money has moved and your balance has not changed. It will only take effect after verification.')}</p>
  <button class="btn" data-action="nav" data-view="transactions">View transaction history</button>`);}

const NAV=[['home','⌂','Home'],['loanApply','＋','Apply'],['loans','▣','My Loans'],['wallet','◉','Wallet'],['profile','👤','Profile']];
const NAV_ACTIVE={home:'home',loanApply:'loanApply',loanFee:'loanApply',loanPayment:'loanApply',
  loans:'loans',loanStatus:'loans',wallet:'wallet',deposit:'wallet',withdraw:'wallet',
  transactions:'wallet',profile:'profile'};
function renderNav(){
  const nav=$('#bottomNav');
  const show=isLoggedIn()&&!['splash','welcome','register','login','forgot','legal'].includes(view);
  nav.hidden=!show;
  const active=NAV_ACTIVE[view]||view;
  const unread=isLoggedIn()?L.unreadNotificationCount(S.notifications):0;
  nav.innerHTML=NAV.map(([v,ic,label])=>`<button class="${active===v?'active':''}" data-action="nav" data-view="${v}" aria-label="${label}${v==='profile'&&unread?`, ${unread} unread notifications`:''}"${active===v?' aria-current="page"':''}><span aria-hidden="true">${ic}</span>${label}${v==='profile'&&unread?`<span class="nav-badge" aria-hidden="true">${unread}</span>`:''}</button>`).join('');
}
function go(v){view=v;render();window.scrollTo(0,0);}
function render(){reload();renderNav();const app=$('#app');
  const views={splash:vSplash,welcome:vWelcome,register:vRegister,login:vLogin,forgot:vForgot,legal:vLegal,
    home:vHome,transfer:vTransfer,loans:vLoans,loanApply:vLoanApply,loanFee:vLoanFee,
    loanPayment:vLoanPayment,loanStatus:vLoanStatus,investments:vInvest,rewards:vRewards,profile:vProfile,
    accounts:vAccounts,transactions:vTx,notifications:vNotifications,help:vHelp,
    settings:vSettings,wallet:vWallet,deposit:vDeposit,withdraw:vWithdraw,education:vEducation,about:vAbout};
  const publicViews=['splash','welcome','register','login','forgot','legal','education','about'];
  if(DB.session&&DB.session.locked&&!publicViews.includes(view))view='login';
  if(!isLoggedIn()&&!publicViews.includes(view))view='welcome';
  app.className='wrap'+(['welcome','legal','education','about'].includes(view)?' wide':'');
  document.documentElement.dataset.theme=S.settings.theme==='dark'?'dark':'light';
  app.innerHTML=(views[view]||vWelcome)();bindForms();
  if(view==='splash'&&!splashTimer){
    const reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    splashTimer=setTimeout(()=>{splashTimer=null;
      const wanted=new URLSearchParams(window.location.search).get('view');
      if(isLoggedIn())go(['home','loanApply','loans','wallet','profile'].includes(wanted)?wanted:'home');
      else go('welcome');},reduced?400:1600);
  }
}

/* ---------- Splash ---------- */
function vSplash(){
  return `<section class="splash" aria-label="Zaka">
  <div class="splash-mark">Z</div>
  <h1>Zaka</h1>
  <p class="splash-tagline">Financial Opportunities Made Accessible.</p>
  <p class="muted">Your Money. Your Opportunities.</p>
  <div class="flag-stripe" aria-hidden="true"></div>
  <p class="muted small">Republic of Botswana · Botswana Pula (BWP)</p></section>`;
}

/* ---------- Legal ---------- */
const LEGAL={
 terms:{title:'Terms and Conditions',body:`
  <p>These terms govern your use of the Zaka app and services.</p>
  <h2>1. Operator</h2><p><strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Official contact email: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>.</p>
  <h2>2. Licensing disclosure</h2><p>Zaka's licensing status has <strong>not been independently verified</strong>, and no licence number, licensing authority or approval date is stated in this app. Company operation by Zaka Company Limited must not be read as a financial services licence. Nothing in this app should be read as a claim that Zaka is licensed, insured, a bank, or affiliated or in partnership with Orange Money.</p>
  <h2>3. Eligibility and accounts</h2><p>You must provide accurate registration details. Your identity status remains <strong>Unverified</strong> until identity verification is completed through an approved process. You are responsible for keeping your password and PIN secret.</p>
  <h2>4. Services and verification</h2><p>Loan applications, deposits, withdrawals, transfers, bill payments, airtime purchases, savings moves and rewards are subject to review and verification. A request shown as Pending Verification or Pending Processing has not been completed, and no balance changes until verification or processing is recorded.</p>
  <h2>5. No guarantee</h2><p>Submitting a loan application does not guarantee approval. Savings projections are illustrative only; returns are not guaranteed.</p>
  <h2>6. Changes</h2><p>These terms may be updated. The version in the app at the time of your transaction applies, subject to applicable law in the <strong>Republic of Botswana</strong>.</p>`},
 privacy:{title:'Privacy Policy',body:`
  <p>This policy explains how Zaka handles personal information.</p>
  <h2>1. Data controller</h2><p><strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>.</p>
  <h2>2. Information we collect</h2><ul><li>Registration details: full name, phone, email, Orange Money number and account holder name.</li><li>Loan application details you submit, including identity and employment information.</li><li>Transaction, support and device records needed to operate and secure the service.</li></ul>
  <h2>3. How it is used</h2><p>To operate your account, assess applications, verify payments, prevent fraud, provide support, and meet legal obligations. We do not sell personal information.</p>
  <h2>4. Local storage</h2><p>Until the server deployment is live, account data entered in this app is stored on your device. Passwords and PINs are stored only as salted hashes locally; server authentication and encrypted server storage apply when deployed. Clearing this browser's site data deletes the local copy.</p>
  <h2>5. Your rights</h2><p>You may request access, correction or deletion of your information through Help in the app or at <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>, subject to legal retention duties in the <strong>Republic of Botswana</strong>.</p>`},
 loan:{title:'Loan Agreement',body:`
  <p>This is the standard form of loan agreement for Zaka loans. Your individual agreement is confirmed with your approved amount and repayment period before any disbursement.</p>
  <h2>1. Parties</h2><p>Lender/operator: <strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. Borrower: the registered account holder. The lender's licensing status has <strong>not been independently verified</strong> and no licence details are stated here.</p>
  <h2>2. Application and decision</h2><p>Applications move through Pending Approval, then Approved – Not Disbursed, then Disbursed — or Rejected, or On Hold while more information is required. Approval is never guaranteed, approval alone does not credit your wallet, and no disbursement is made by the app automatically.</p>
  <h2>3. Fee</h2><p>A loan fee of <strong>20%</strong> of the requested amount is shown transparently before you submit (the percentage is admin-configurable and the amount shown on your application is the one that applies). <strong>The fee is not collected in this app. Fee collection is disabled pending authorisation</strong>, and you must not pay any fee to any number shown here until collection is authorised and verified through official channels.</p>
  <h2>4. Repayment</h2><p>You repay the agreed total over the period confirmed on approval. Repayment requests are recorded as Pending Verification and reduce your loan balance only after verification.</p>
  <h2>5. Default</h2><p>Late or missed repayments may affect future eligibility and may be pursued under the laws of the <strong>Republic of Botswana</strong>. No late-payment charge applies unless it is disclosed in this agreement and agreed before lending begins.</p>`},
 fees:{title:'Fees and Charges',body:`
  <h2>Loan fee</h2><p><strong>20%</strong> of the requested loan amount (admin-configurable; the percentage and amount are shown on your application before you submit). Example: a P1,000.00 request shows a P200.00 fee. <strong>The fee is not collected in this app — fee collection is disabled pending authorisation.</strong> Never pay a fee to a test destination or any unverified number.</p>
  <h2>Withdrawals</h2><p>Minimum withdrawal: <strong>P200.00</strong> (admin-configurable). No withdrawal fee is charged in this app; any future fee must be listed here before it applies.</p>
  <h2>Deposits, transfers, bills and airtime</h2><p>No Zaka fee is charged in this app for deposit, transfer, bill or airtime requests. Your mobile money provider may charge its own fees under its terms.</p>
  <h2>Other charges</h2><p>None. Any new charge will be added to this page before it takes effect. Operator: <strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. Licensing status has not been independently verified; no licence details are stated here.</p>`},
 withdrawal:{title:'Withdrawal Policy',body:`
  <h2>Minimum, maximum and balance</h2><p>The minimum withdrawal is <strong>P200.00</strong> and the maximum is <strong>P50,000.00</strong> per request (both admin-configurable; the limits shown on the Withdraw screen are the ones that apply). You cannot request more than your available verified balance.</p>
  <h2>Destination</h2><p>Withdrawals can only be requested to the Orange Money number registered on your account.</p>
  <h2>Processing</h2><p>A withdrawal request is recorded as <strong>Pending Processing</strong> (shown as Pending, then Processing, then Completed or Failed). Your balance is not deducted and no money is sent at request time; funds are deducted only when the withdrawal is processed after verification. If your balance no longer covers the request at processing time, it cannot be completed and may be rejected.</p>
  <h2>Rejection</h2><p>Rejected requests do not change your balance. The recorded status in your transaction history is the source of truth.</p>
  <p>Operator: <strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. Licensing status has not been independently verified; no licence details are stated here.</p>`},
 deposit:{title:'Deposit Policy',body:`
  <h2>How deposits work</h2><p>Submit a deposit request in the app to get a unique reference, then send to the Zaka Orange Money receiving number shown in the app, using that reference.</p>
  <h2>Verification</h2><p>Your request is recorded as <strong>Pending Verification</strong> and your balance is <strong>not credited</strong> on submission. The balance is credited only after your payment is verified against the reference. Unverified or unmatched payments are not credited.</p>
  <h2>Test destination warning</h2><p>If the receiving number shown is <strong>0000000000</strong>, it is a <strong>simulated/test destination</strong>, not an active Orange Money account. <strong>Do not send real money to this test number</strong> — it cannot be received or verified.</p>
  <h2>Joining reward</h2><p>A joining reward (currently P100.00 when offered) is credited only if the promotion is enabled by the administrator at registration. It is not guaranteed for every account.</p>
  <p>Operator: <strong>Zaka (operated by Zaka Company Limited)</strong>, Republic of Botswana. Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. Licensing status has not been independently verified; no licence details are stated here.</p>`},
 support:{title:'Customer Support Policy',body:`
  <h2>How to reach us</h2><p>In-app support: Help → Customer care. Official contact email: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. No official phone or WhatsApp number is published in this app.</p>
  <h2>What to include</h2><p>Your full name, registered phone number, and the transaction or application reference (for example ZK-…) so we can find your record. Never share your password or PIN with anyone, including support.</p>
  <h2>Response</h2><p>Messages sent in the app are recorded and answered in the same thread when support replies. No reply is generated automatically, and no specific response time is guaranteed.</p>
  <h2>Complaints</h2><p>If a complaint is not resolved through in-app support, email <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a> with your reference so it can be reviewed. This does not limit any right you may have to approach a competent authority or court in the Republic of Botswana.</p>`}
};
function legalLinks(){return Object.entries(LEGAL).map(([k,v])=>`<a href="#" data-action="legal" data-doc="${k}">${v.title}</a>`).join(' · ');}
function vLegal(){const doc=LEGAL[legalDoc]||LEGAL.terms;
  return `<nav class="topnav">${logo()}<div class="links"><a href="#" data-action="nav" data-view="welcome">Home</a>${isLoggedIn()?'<a href="#" data-action="nav" data-view="help">Help</a>':''}</div></nav>
  <div class="card legal"><h1>${doc.title}</h1>${doc.body}
  ${licensingDisclosure()}
  <p class="muted small">Zaka (operated by Zaka Company Limited) · Republic of Botswana · <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a>. Licensing status has not been independently verified.</p></div>
  <div class="card"><h3>All policies</h3><p>${legalLinks()}</p>
  <button class="btn secondary" data-action="nav" data-view="${isLoggedIn()?'help':'welcome'}">Back</button></div>`;}

/* ---------- Homepage / auth ---------- */
function vWelcome(){
  const fee=S.config.feePercent;
  return `<nav class="topnav">${logo()}<div class="links">
   <a class="hide-sm" href="#how">How Zaka Works</a><a class="hide-sm" href="#services">Services</a>
   <a class="hide-sm" href="#security">Security</a><a class="hide-sm" href="#faq">FAQ</a>
   <a href="#" data-action="nav" data-view="login">Login</a>
   <button class="btn smallbtn" data-action="nav" data-view="register">Create an Account</button>
  </div></nav>
  <section class="hero">${photo('gaborone','hero-photo')}<div class="hero-copy"><div class="tagline">Your Money. Your Opportunities.</div>
   <h1>Financial Opportunities Made Simple.</h1>
   <p>Zaka brings loans, a wallet, transfers, bill payments, airtime and savings goals together in one clear app for Botswana — with every fee shown up front and every payment verified before your balance changes.</p>
   <div class="cta"><button class="btn" data-action="apply-loan">Apply for a Loan</button>
   <button class="btn secondary" data-action="nav" data-view="login">Login</button>
   <button class="btn secondary" data-action="nav" data-view="register">Create an Account</button>
   ${isLoggedIn()?`<button class="btn secondary" data-action="nav" data-view="home">Continue as ${esc(S.user.name.split(' ')[0])}</button>`:''}</div>
   <p class="small">Different people can use Zaka on this device — log out, then the next person logs in or creates their own account.</p>
   <p class="small">New accounts start with a balance of P0.00.</p>
  </div></section><div class="flag-stripe" aria-hidden="true"></div>${installCard()}
  <section class="section" id="how"><h2>How Zaka Works</h2><div class="cards3">
   <div class="feature"><div class="stepnum">1</div><h3>Create your account</h3><p class="muted">Register with your full name, phone, email, a password and PIN, and your Orange Money number. Your identity stays Unverified until verification is completed.</p></div>
   <div class="feature"><div class="stepnum">2</div><h3>Apply or transact</h3><p class="muted">Apply for a loan with the ${fee}% fee shown transparently before you submit, or request a deposit, transfer, bill payment or airtime purchase.</p></div>
   <div class="feature"><div class="stepnum">3</div><h3>Verification before money moves</h3><p class="muted">Requests stay Pending Verification or Pending Processing until they are checked. Your balance only changes after verification — never on a tap alone.</p></div>
  </div></section>
  <section class="section" id="services"><h2>Services</h2><div class="cards3">
   ${[['▣','Loans','Apply in clear steps and track Pending Approval, Approved – Not Disbursed, Disbursed, Rejected or On Hold. The '+fee+'% fee is shown before you submit and is not collected in the app.'],
      ['◉','Wallet & deposits','Deposit by Orange Money using your unique reference. Credited only after verification.'],
      ['⇄','Transfers','Send to an Orange Money number. Requests are verified before money moves.'],
      ['🧾','Bill payments','Request bill payments from your verified balance.'],
      ['📱','Buy airtime','Request airtime top-ups, verified before completion.'],
      ['↗','Savings goals','Set goals and track progress. Projections are illustrative — returns are not guaranteed.']]
     .map(([i,t,d])=>`<div class="feature"><div class="ic">${i}</div><h3>${t}</h3><p class="muted">${d}</p></div>`).join('')}
  </div></section>
  <section class="section" id="security"><h2>Security & privacy</h2><div class="cards2">
   <div class="feature"><h3>Your PIN and password</h3><p class="muted">Your password and PIN are stored only as salted hashes on this device until server authentication is deployed. Never share them — Zaka support will never ask for them.</p></div>
   <div class="feature"><h3>No unverified success</h3><p class="muted">Zaka never shows a payment as successful without verification. Pending items are labelled honestly in your history, and identity is shown as Unverified until it is actually verified.</p></div>
  </div></section>
  <section class="section" id="faq"><h2>Frequently asked questions</h2>
   ${[['How much is the loan fee?',`The loan fee is ${fee}% of the requested amount, shown before you submit. It is not collected in this app — fee collection is disabled pending authorisation. Never pay a fee to a test destination or unverified number.`],
      ['When is my deposit credited?','Only after your payment is verified against your unique reference. Submitting a request records it as Pending Verification and does not change your balance.'],
      ['What is the minimum withdrawal?',`The minimum withdrawal is ${L.formatBWP(S.config.withdrawalMin)}. Requests are Pending Processing until verified and processed; your balance is deducted only at processing.`],
      ['Do new accounts get a bonus?','New accounts start at P0.00. A joining reward is credited only if a promotion is enabled by the administrator when you register.'],
      ['Is my identity verified when I register?','No. Your identity is Unverified until identity verification is completed through an approved process.']]
     .map(([q,a])=>`<details><summary>${q}</summary><p class="muted">${a}</p></details>`).join('')}
  </section>
  <footer class="footer">${logo()}
   <div class="cols"><div><strong>Zaka</strong><br>Your Money. Your Opportunities.<br>Zaka (operated by Zaka Company Limited)<br>Jurisdiction: Republic of Botswana<br><a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a></div>
   <div><strong>Legal</strong><br>${legalLinks()}</div>
   <div><strong>Support</strong><br>${isLoggedIn()?'<a href="#" data-action="nav" data-view="help">Help & customer care</a><br>':''}<a href="#" data-action="legal" data-doc="support">Customer Support Policy</a><br>Contact: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a></div></div>
   <p>Licensing status has not been independently verified — see the disclosure above. Nothing here is a claim that Zaka is licensed, insured, or affiliated or in partnership with Orange Money.</p>
  </footer>`;
}
function vRegister(){const promo=S.config.promoEnabled;
  return `${logo()}${photoCard('gaborone','Welcome to Zaka','Your Money. Your Opportunities.')}<h1>Create an Account</h1>
  <p class="muted">Your new Zaka account starts with a balance of <strong>P0.00</strong>.${promo?` A joining reward of <strong>${L.formatBWP(S.config.promoAmount)}</strong> is currently enabled and will be credited on registration.`:' No joining reward is currently enabled.'}</p>
  <form id="registerForm">
  ${field('Full name','name','text','','required autocomplete="name" placeholder="Your full name"')}
  ${phoneField('Phone','phone','','required')}
  ${field('Email','email','email','','required autocomplete="email" placeholder="you@example.com"')}
  ${passwordField('Password','password','autocomplete="new-password" minlength="8" required','At least 8 characters. Stored as a salted hash on this device; server authentication applies when deployed.')}
  ${passwordField('Confirm password','password2','autocomplete="new-password" minlength="8" required')}
  <label>Create 4-digit PIN<span class="hint">Used to log in and confirm sensitive changes. Never share it.</span>
  <input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
  <label>Confirm 4-digit PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
  ${phoneField('Orange Money number','orangeNumber','','required')}
  ${field('Orange Money account holder name','orangeHolder','text','','required placeholder="Name on the Orange Money account"')}
  <div class="switch"><span class="small">I agree to the <a href="#" data-action="legal" data-doc="terms">Terms and Conditions</a> and <a href="#" data-action="legal" data-doc="privacy">Privacy Policy</a>.</span>
  <input type="checkbox" name="agree" required aria-label="Agree to terms"></div>
  <button class="btn">Create an Account</button></form>
  <button class="btn secondary" data-action="nav" data-view="login">Already have an account? Login</button>
  <button class="btn secondary" data-action="nav" data-view="welcome">Back</button>
  <p class="muted small">Zaka (operated by Zaka Company Limited) · Republic of Botswana · ${emailLink()}</p>
  <p class="muted small">Your identity will be shown as Unverified until identity verification is completed.</p>`;}
function vLogin(){
  return `${logo()}<h1>Login</h1>
  <p class="muted">Enter your own phone number or email and your 4-digit PIN. Each person logs in with their own account.</p>
  <form id="loginForm">
  ${loginIdentifierField()}
  <label>4-digit PIN</label>
  <div class="pinrow">${[0,1,2,3].map(i=>`<input class="pinbox" name="p${i}" type="password" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="PIN digit ${i+1}">`).join('')}</div>
  <button class="btn">Login</button></form>
  <button class="btn ghost" data-action="nav" data-view="forgot">Forgot PIN?</button>
  <button class="btn secondary" data-action="nav" data-view="register">Create an Account</button>
  <button class="btn secondary" data-action="nav" data-view="welcome">Back to home</button>`;}
function vForgot(){return `${logo()}<h1>Forgot PIN</h1>
  <div class="notice">Honest recovery note: <strong>no SMS code is sent</strong> and no identity check is performed by this screen. On this device only, you can set a new PIN if the phone and email match the account stored here. Secure account recovery through the server applies when deployed; if you cannot recover access, contact support — see the <a href="#" data-action="legal" data-doc="support">Customer Support Policy</a>.</div>
  <form id="forgotForm">${phoneField('Phone','phone','','required')}
  ${field('Email on the account','email','email','','required')}
  <label>New 4-digit PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
  <label>Confirm new PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>
  <button class="btn">Set new PIN on this device</button></form>
  <button class="btn secondary" data-action="nav" data-view="login">Back to login</button>`;}

/* ---------- Home / wallet ---------- */
function header(){const unread=L.unreadNotificationCount(S.notifications);
  return `<div class="header">${logo()}<div class="row" style="flex:0 0 auto">
  <button class="iconbtn" data-action="nav" data-view="notifications" aria-label="Notifications">🔔${unread?`<span class="badge">${unread}</span>`:''}</button>
  <button class="avatar" data-action="nav" data-view="profile" aria-label="Profile">${esc(initials(S.user.name))}</button></div></div>`;}
function txRow(t){return `<div class="listitem"><div><strong>${esc(t.type)}</strong>
  <div class="muted small">${esc(t.desc)} · ${new Date(t.date).toLocaleString()}<br>${esc(t.id)} · ${esc(t.category)}</div></div>
  <div style="text-align:right"><strong>${L.formatBWP(t.amount)}</strong><br>${statusPill(t.status)}</div></div>`;}
function vHome(){const u=S.user,latest=S.loans[0];
  const dateStr=new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  const hour=new Date().getHours(),greet=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  const pending=S.transactions.filter(t=>/^Pending/.test(t.status)).length;
  return `${header()}
  <p class="muted small" style="margin:16px 0 2px">${esc(dateStr)}</p>
  <h1 style="margin-top:2px">${greet}, ${esc(u.name.split(' ')[0])}</h1>
  <p class="muted" style="margin-top:0">Dumela · <span class="pill warn">Identity Unverified</span></p>
  ${S.suspended?'<div class="notice">This account is suspended. New requests are blocked — contact support via Help.</div>':''}
  <div class="card wallet"><div class="row"><span class="muted">Wallet balance (verified)</span>
  <button class="btn smallbtn secondary" data-action="toggle-balance" aria-label="Show or hide balance">${showBalance&&!S.settings.hideBalance?'Hide':'Show'}</button></div>
  <div class="balance">${showBalance&&!S.settings.hideBalance?L.formatBWP(S.wallet):'P••••••'}</div>
  <p class="muted small" style="margin-top:0">Only verified money is included. ${pending?pending+' request(s) pending verification/processing.':'No pending requests.'}</p>
  <div class="row"><button class="btn" data-action="add-money">Add Money</button><button class="btn secondary" data-action="nav" data-view="withdraw">Withdraw</button></div>
  <div class="row"><button class="btn secondary" data-action="nav" data-view="wallet">Wallet Details</button><button class="btn secondary" data-action="nav" data-view="transfer">Send Money</button></div>
  <button class="btn ghost" data-action="nav" data-view="transactions">Transaction history</button></div>
  <h2>Dashboard</h2><div class="dashboard-cards">
  <button class="dash-card" data-action="nav" data-view="loanApply"><b>＋</b><strong>Apply for a loan</strong><span>Fee shown up front, not collected</span></button>
  <button class="dash-card" data-action="${latest?'loan-status':'nav'}" ${latest?`data-id="${esc(latest.id)}"`:'data-view="loans"'}><b>▣</b><strong>Application status</strong><span>${latest?esc(latest.status):'No application yet'}</span></button>
  <button class="dash-card" data-action="nav" data-view="wallet"><b>◉</b><strong>Wallet</strong><span>${showBalance&&!S.settings.hideBalance?L.formatBWP(S.wallet):'Balance hidden'}</span></button>
  <button class="dash-card" data-action="nav" data-view="withdraw"><b>⇪</b><strong>Withdraw</strong><span>Min ${L.formatBWP(S.config.withdrawalMin)} · Max ${L.formatBWP(S.config.withdrawalMax)}</span></button>
  <button class="dash-card" data-action="nav" data-view="loans"><b>↩</b><strong>Repayment</strong><span>${S.loanBalance>0?L.formatBWP(S.loanBalance)+' outstanding':'No outstanding loan'}</span></button>
  <button class="dash-card" data-action="nav" data-view="transactions"><b>🧾</b><strong>Transactions</strong><span>History & references</span></button>
  </div>
  ${installCard()}
  <h2>Quick actions</h2><div class="grid4">
  ${[['orange','🟠','Orange Money'],['bills','🧾','Pay Bills'],['airtime','📱','Buy Airtime'],['accounts-nav','🏦','Financial Accounts']]
    .map(([a,i,t])=>`<button class="quick" data-action="${a}"><b>${i}</b>${t}</button>`).join('')}</div>
  <h2 style="margin-top:22px">Financial overview</h2><div class="overview">
   <div class="card stat"><div class="muted small">Outstanding loan</div><h2>${L.formatBWP(S.loanBalance)}</h2></div>
   <div class="card stat"><div class="muted small">Loan application status</div>
   <p>${latest?statusPill(latest.status):'<span class="muted">No application yet</span>'}</p>
   ${latest?`<button class="btn smallbtn secondary" data-action="loan-status" data-id="${esc(latest.id)}">View status</button>`:''}</div>
   <div class="card stat"><div class="muted small">Savings</div><h2>${L.formatBWP(S.savings)}</h2></div>
   <div class="card stat"><div class="muted small">Reward points (verified)</div><h2>${Number(S.rewards.points||0).toLocaleString()} pts</h2></div>
  </div>
  <div class="card offer"><div class="muted small">LOANS</div>
  <h2>Need a boost this month?</h2>
  <p class="muted">Apply for a loan with the ${S.config.feePercent}% fee shown transparently before you submit. The fee is not collected in the app, and submitting does not guarantee approval.</p>
  <button class="btn" data-action="nav" data-view="loanApply">Apply for a Loan</button></div>
  ${photoCard('market','Grow your business','Loans, savings and financial education for Botswana entrepreneurs.')}
  <div class="row"><button class="btn secondary" data-action="nav" data-view="education">Financial education</button>
  <button class="btn secondary" data-action="nav" data-view="about">About Zaka</button></div>
  <div class="card"><h3>Recent activity</h3>
  ${S.transactions.slice(0,4).map(txRow).join('')||'<div class="empty"><span class="big">🧾</span>No transactions found</div>'}
  <button class="btn secondary" data-action="nav" data-view="transactions">View all transactions</button></div>
  <p class="muted small" style="text-align:center">${companyLine()}<br>Licensing status has not been independently verified.</p>`;}
function vWallet(){const b=L.walletBreakdown(S.transactions);
  const sum=L.walletSummary(S);
  const withdrawals=S.transactions.filter(t=>t.category==='Withdrawals');
  const rows=[
  ['Available verified balance',S.wallet],
  ['Total loan received (disbursed)',sum.totalLoanReceived],
  ['Pending disbursements (approved, not yet paid out)',sum.pendingDisbursements],
  ['Joining Reward (credited)',b.joiningReward],
  ['Deposits (verified)',b.deposits],['Withdrawals (completed)',b.withdrawals],
  ['Transfers (verified)',b.transfers],['Bills & airtime (verified)',b.bills+b.airtime],
  ['Pending Verification (not yet money moved)',b.pendingVerification],
  ['Pending Processing withdrawals (not yet deducted)',b.pendingProcessing]];
  return `<h1>Wallet</h1>${photoCard('landscape','Your money, clearly tracked','Verified balance only — pending requests are shown separately.')}
  <div class="card wallet"><span class="muted">Available verified balance</span><div class="balance">${L.formatBWP(S.wallet)}</div>
  <div class="row"><button class="btn" data-action="add-money">Add Money</button><button class="btn secondary" data-action="nav" data-view="withdraw">Withdraw</button></div>
  <p class="muted small">Withdrawal limits: minimum ${L.formatBWP(S.config.withdrawalMin)} · maximum ${L.formatBWP(S.config.withdrawalMax)} per request.</p></div>
  ${privacyNotice()}
  <div class="card"><h2>Wallet summary</h2>
  ${rows.map(([k,v])=>`<div class="listitem"><span>${k}</span><strong>${L.formatBWP(v)}</strong></div>`).join('')}
  <p class="muted small">Pending amounts are requests only — they are not included in your balance until verified, processed or disbursed. Approval alone never credits your wallet.</p></div>
  <div class="card"><h2>Withdrawal history</h2>
  ${withdrawals.length?withdrawals.map(t=>`<div class="listitem"><div><strong>${L.formatBWP(Math.abs(t.amount))}</strong>
  <div class="muted small">Reference ${esc(t.id)} · ${new Date(t.date).toLocaleString()}<br>${esc(t.desc)}</div></div>
  <span style="text-align:right">${statusPill(L.withdrawalDisplayStatus(t.status))}<br><span class="muted small">${esc(t.status)}</span></span></div>`).join('')
  :'<p class="muted">No withdrawals yet.</p>'}
  <button class="btn secondary" data-action="nav" data-view="withdraw">Request a withdrawal</button></div>
  <div class="card"><h2>Transaction history</h2>
  ${S.transactions.slice(0,8).map(txRow).join('')||'<div class="empty"><span class="big">🧾</span>No transactions found</div>'}
  <button class="btn secondary" data-action="nav" data-view="transactions">View all transactions & references</button></div>`;}
function vDeposit(){if(!depositDraft)depositDraft={reference:L.reference('ZK-DEP'),amount:''};
  const n=receivingNumber(),test=L.isTestDestination(n);
  return `<h1>Add Money — Deposit</h1>${privacyNotice()}
  <div class="paybox"><div class="orange-brand"><div class="orange-mark">O</div>
  <div><strong>Orange Money deposit</strong><div class="muted small">Zaka receiving number · Orange Money is a third-party payment service; no official partnership or affiliation is claimed</div></div></div>
  <div class="recipient">${esc(n)}</div>
  ${test?`<p style="text-align:center"><span class="pill warn">Test destination</span></p>`:''}
  ${receivingWarning()}
  <div class="listitem"><span class="muted">Your unique deposit reference</span><strong>${esc(depositDraft.reference)}</strong></div>
  <form id="depositForm">
  ${field('Deposit amount (P)','amount','number',depositDraft.amount,'required min="1" step="0.01" inputmode="decimal"')}
  ${phoneField('Your Orange Money number used to send','sender',S.user.orangeNumber||'')}
  ${field('Orange Money transaction ID (if you have sent)','providerRef','text','','placeholder="Helps verification"')}
  <p class="muted"><strong>How it works:</strong> submit this request to record it as <strong>Pending Verification</strong>. Your balance is <strong>not credited</strong> on submission — it is credited only after your payment is verified against the reference.${test?' Because the receiving number is currently a test destination, do not send any real money.':''}</p>
  <button class="btn" id="depositBtn">Submit deposit for verification</button></form>
  <button class="btn secondary" data-action="nav" data-view="wallet">Back to Wallet</button></div>`;}
function vWithdraw(){const reg=registeredOrange(),min=S.config.withdrawalMin,max=S.config.withdrawalMax;
  const pending=S.transactions.filter(t=>t.category==='Withdrawals'&&t.status==='Pending Processing')
    .reduce((a,t)=>a+Math.abs(t.amount),0);
  return `<h1>Withdraw</h1>${privacyNotice()}<div class="card"><h2>Withdraw to Orange Money</h2>
  ${reg?`<div class="listitem"><span>Registered Orange Money number</span><strong>${esc(L.maskPhone(reg.number))}</strong></div>
  <div class="listitem"><span>Account holder</span><strong>${esc(reg.holder)}</strong></div>`
  :'<div class="notice">No registered Orange Money number yet. Add one in Financial Accounts first.</div>'}
  <div class="listitem"><span>Available verified balance</span><strong>${L.formatBWP(S.wallet)}</strong></div>
  ${pending?`<div class="listitem"><span>Already Pending Processing</span><strong>${L.formatBWP(pending)}</strong></div>`:''}
  <p class="muted">Minimum withdrawal amount: <strong>${L.formatBWP(min)}</strong> · Maximum: <strong>${L.formatBWP(max)}</strong> per request. Only your registered Orange Money number can be selected.</p>
  <form id="withdrawForm"><label>Destination<select name="destination" ${reg?'':'disabled'}>
  <option value="registered">Orange Money · ${reg?esc(L.maskPhone(reg.number)):'none registered'}</option></select></label>
  ${field('Withdrawal amount (P)','amount','number','','required min="'+min+'" max="'+max+'" step="0.01" inputmode="decimal"')}
  <button class="btn" ${reg?'':'disabled'}>Review withdrawal request</button></form>
  <p class="muted">Submitting creates a <strong>Pending Processing</strong> request. No money is sent and your balance is <strong>not deducted</strong> at request time — funds are deducted only when the withdrawal is processed after verification. See the <a href="#" data-action="legal" data-doc="withdrawal">Withdrawal Policy</a>.</p>
  <button class="btn secondary" data-action="nav" data-view="accounts">Manage registered number</button></div>`;}
function reviewWithdraw(amount){const reg=registeredOrange();
  withdrawDraft={amount:Number(amount),reference:L.reference('ZK-WD')};
  modal(`<h2>Review withdrawal request</h2>
  <div class="listitem"><span>Destination</span><strong>Orange Money · ${esc(L.maskPhone(reg.number))}</strong></div>
  <div class="listitem"><span>Amount</span><strong>${L.formatBWP(withdrawDraft.amount)}</strong></div>
  <div class="listitem"><span>Request reference</span><strong>${esc(withdrawDraft.reference)}</strong></div>
  <p class="muted">This creates a Pending Processing request only. No money will be sent yet and your balance will not change until the withdrawal is processed after verification.</p>
  <button class="btn" data-action="confirm-withdraw">Submit withdrawal request</button>`);}

/* ---------- Transfer / payments ---------- */
function vTransfer(){
  if(!S.permissionsSeen)return `<h1>Permissions</h1><div class="card"><h3>Contacts & notifications</h3>
  <p class="muted">Zaka does not access your real contacts in this version. Permission choices are stored only on this device, and notifications appear in-app.</p>
  <div class="switch"><span>Contacts</span><input type="checkbox" id="permContacts"></div>
  <div class="switch"><span>Notifications</span><input type="checkbox" id="permNotif" checked></div>
  <button class="btn" data-action="perm-continue">Continue</button>
  <button class="btn secondary" data-action="perm-skip">Skip</button>
  <p class="muted small">See the <a href="#" data-action="legal" data-doc="privacy">Privacy Policy</a>.</p></div>`;
  const favs=S.favourites.map(f=>`<option value="${esc(f.number)}">${esc(f.name)} — ${esc(L.maskPhone(f.number))}</option>`).join('');
  return `<h1>Transfer</h1>
  <p class="muted">Request a transfer to an Orange Money number. Requests are recorded as <strong>Pending Verification</strong> — no money moves and your balance does not change until the transfer is verified.</p>
  <div class="card"><p>Available verified balance: <strong>${L.formatBWP(S.wallet)}</strong></p>
  <form id="transferForm"><label>Saved beneficiary<select name="beneficiary"><option value="">Choose saved beneficiary…</option>${favs}</select></label>
  ${phoneField('Recipient Orange Money number','number',transferDraft.number||'','','Choose a saved beneficiary above, or enter the 8 digits after +267.')}
  ${field('Amount (P)','amount','number',transferDraft.amount||'','required min="1" step="0.01"')}
  ${field('Description','description','text',transferDraft.description||'','placeholder="Optional"')}
  <button class="btn">Review transfer request</button></form></div>`;}
function reviewTransfer(d){transferDraft=d;
  modal(`<h2>Review transfer request</h2>
  <div class="listitem"><span>To</span><strong>${esc(L.normalisePhone(d.beneficiary||d.number))}</strong></div>
  <div class="listitem"><span>Amount</span><strong>${L.formatBWP(d.amount)}</strong></div>
  <div class="listitem"><span>Description</span><span>${esc(d.description||'—')}</span></div>
  <p class="muted">Submitting records a Pending Verification request. No money has been sent and your balance will not change until verification.</p>
  <button class="btn" data-action="confirm-transfer">Submit transfer request</button>`);}

/* ---------- Loans ---------- */
function loanTrackerHtml(l){
  const stages=L.loanTracker(l);
  return `<ol class="tracker" aria-label="Application progress">${stages.map(st=>
    `<li class="tracker-step ${st.state}"><span class="tracker-dot" aria-hidden="true">${st.state==='done'?'✓':st.state==='rejected'?'✕':st.state==='on-hold'?'!':'●'}</span><span>${esc(st.label)}</span></li>`).join('')}</ol>`;
}
function loanHistoryHtml(l){
  const h=[...(l.history||[])].reverse();
  if(!h.length)return '<p class="muted">No status history yet.</p>';
  return h.map(e=>`<div class="listitem"><div><strong>${esc(e.to||e.status||'')}</strong>
  ${e.note?`<div class="muted small">${esc(e.note)}</div>`:''}
  ${e.reason?`<div class="small">Reason: ${esc(e.reason)}</div>`:''}</div>
  <span class="muted small">${new Date(e.at||e.date).toLocaleString()}</span></div>`).join('');
}
function loanRow(l){const b=L.feeBreakdown(l.amount,l.feePercent);
  return `<div class="loan-item"><div class="listitem"><div><strong>${L.formatBWP(l.amount)}</strong> · ${esc(l.purpose||'General')}
  <div class="muted small">${esc(l.id)} · ${new Date(l.date).toLocaleDateString()} · ${esc(l.period||'')} · fee ${b.feePercent}% (${L.formatBWP(b.fee)}, not collected)</div>
  ${l.adminNote?`<div class="small">Note: ${esc(l.adminNote)}</div>`:''}
  ${l.paymentSubmission?`<div class="muted small">Payment transaction ${esc(l.paymentSubmission.transactionId)} · ${L.formatBWP(l.paymentSubmission.amount)} · ${esc(l.paymentSubmission.status)}</div>`
    :l.status==='Pending Approval'?'<div class="small">Payment details not submitted yet.</div>':''}</div>
  <span style="text-align:right">${statusPill(l.status)}<br>
  <button class="btn smallbtn secondary" data-action="loan-status" data-id="${esc(l.id)}">Details</button></span></div>
  ${loanTrackerHtml(l)}
  <details class="loan-history"><summary>Status history</summary>${loanHistoryHtml(l)}</details>
  ${l.status==='Pending Approval'&&!l.paymentSubmission?`<button class="btn secondary" data-action="loan-payment" data-id="${esc(l.id)}">Submit payment details</button>`:''}
  </div>`;}
function vLoans(){const prev=S.loans[0];
  return `<h1>My Loans</h1>${photoCard('farming','Finance your next season','Agriculture, business and education loans with fees shown up front.')}<p class="muted">Apply, submit your payment transaction details, then track your application: Pending Approval → Approved – Not Disbursed → Disbursed (or Rejected / On Hold). Approval is never guaranteed and approval alone does not credit your wallet.</p>
  <p class="muted small">${companyLine()}</p>
  <div class="card wallet"><span class="muted">Outstanding loan balance</span><h1>${L.formatBWP(S.loanBalance)}</h1>
  <p>Fee: <strong>${S.config.feePercent}%</strong> of the requested amount, shown before you submit and <strong>not collected</strong> in the app.</p>
  <button class="btn" data-action="nav" data-view="loanApply">${prev?'Apply Again':'Apply for a Loan'}</button></div>
  <div class="card"><h3>Your applications</h3>
  ${S.loans.length?S.loans.map(loanRow).join(''):'<p class="muted">No loan applications yet.</p>'}</div>
  <div class="card" id="repayment"><h3>Repayment</h3>
  ${S.loanBalance>0?`<form id="repayForm">${field('Repayment amount (P)','amount','number','','required min="1" step="0.01"')}
  <p class="muted small">Repayments are recorded as Pending Verification and reduce your loan balance only after verification.</p>
  <button class="btn">Submit repayment for verification</button></form>`
  :'<p class="muted">No outstanding loan balance. Repayment becomes available after a loan is disbursed.</p>'}</div>
  <div class="card"><h3>Statuses explained</h3>
  <p>${L.LOAN_STATUSES.map(statusPill).join(' ')}</p>
  <p class="muted small"><strong>Pending Approval</strong> means received and being assessed. <strong>Approved – Not Disbursed</strong> means approved but the money has not been paid into your wallet yet. <strong>Disbursed</strong> means credited to your wallet. <strong>On Hold</strong> means more information is required. See the <a href="#" data-action="legal" data-doc="loan">Loan Agreement</a> and <a href="#" data-action="legal" data-doc="fees">Fees and Charges</a>.</p></div>`;}
const LOAN_STEPS=['Personal information','Omang information','Employment & income','Orange Money details','Loan amount & period','Review application','Submit application'];
function loanField(label,name,type,val,hint,attrs){return `<label>${label}${hint?`<span class="hint">${hint}</span>`:''}<input name="${name}" type="${type||'text'}" value="${esc(val??'')}" ${attrs||''}></label>`;}
function feeText(amount){const b=L.feeBreakdown(amount,S.config.feePercent);
  return `Requested loan <strong>${L.formatBWP(b.amount)}</strong> · Fee ${b.feePercent}% = <strong>${L.formatBWP(b.fee)}</strong> · Total requested loan <strong>${L.formatBWP(b.amount)}</strong>.<br><strong>The fee is shown for transparency and is not collected. Fee collection is disabled pending authorisation.</strong>`;}
function vLoanApply(){const pct=S.config.feePercent,d=loanData,u=S.user;
  const stepsBar=`<div class="steps" aria-hidden="true">${LOAN_STEPS.map((_,i)=>`<i class="${i<loanStep?'done':''}"></i>`).join('')}</div>
  <p class="muted small">Step ${loanStep} of 7 · ${LOAN_STEPS[loanStep-1]}</p>
  <div class="progress" role="progressbar" aria-valuenow="${loanStep}" aria-valuemin="1" aria-valuemax="7"><i style="width:${loanStep/7*100}%"></i></div>`;
  let body='';
  if(loanStep===1)body=`<h2>Personal information</h2><p class="muted">Use your real details. Your identity remains Unverified until verification is completed.</p>
   ${loanField('Full name *','name','text',d.name??u.name,'','required')}
   ${loanField('Date of birth','dob','date',d.dob??u.dob??'')}
   <label>Gender<select name="gender">${['Prefer not to say','Female','Male','Other'].map(o=>`<option ${d.gender===o?'selected':''}>${o}</option>`).join('')}</select></label>
   ${phoneField('Phone *','phone',d.phone??u.phone,'required')}
   ${phoneField('Alternative phone','altPhone',d.altPhone||'','','Optional — enter the 8 digits after +267.')}
   ${loanField('Email address','email','email',d.email??u.email??'')}
   ${loanField('Residential address','address','text',d.address||'')}
   ${loanField('City / village','city','text',d.city||'')}
   <label>Marital status<select name="marital">${['Single','Married','Divorced','Widowed','Prefer not to say'].map(o=>`<option ${d.marital===o?'selected':''}>${o}</option>`).join('')}</select></label>`;
  else if(loanStep===2)body=`<h2>Omang information</h2>
   <div class="notice"><strong>Identity Unverified.</strong> Your Omang number is recorded for assessment and stored masked in profile views. It is not shown as verified until identity verification is completed.</div>
   ${loanField('Omang number','omang','text',d.omang??u.omang??'','','inputmode="numeric" autocomplete="off" data-sensitive="1"')}`;
  else if(loanStep===3)body=`<h2>Employment & income</h2><p class="muted">Used to assess your application.</p>
   <label>Employment status<select name="employmentStatus">${['Employed','Self-employed','Unemployed','Student','Other'].map(o=>`<option ${d.employmentStatus===o?'selected':''}>${o}</option>`).join('')}</select></label>
   ${loanField('Employer name','employer','text',d.employer||'')}
   ${loanField('Monthly income (P)','income','number',d.income||'','','min="0" step="0.01" inputmode="decimal"')}
   ${loanField('Occupation','occupation','text',d.occupation||'')}
   ${loanField('Employment duration','duration','text',d.duration||'','e.g. 2 years')}
   ${loanField('Source of income','incomeSource','text',d.incomeSource||'')}`;
  else if(loanStep===4)body=`<h2>Orange Money details</h2>
   <div class="info">The Orange Money number where an approved loan would be paid, subject to verification. Zaka does not check this account in the app.</div>
   ${phoneField('Orange Money phone number','mmNumber',d.mmNumber??u.orangeNumber??u.phone)}
   ${loanField('Account holder name','mmHolder','text',d.mmHolder??u.orangeHolder??u.name)}`;
  else if(loanStep===5)body=`<h2>Loan amount & repayment period</h2>
   ${loanField('Requested loan amount (P) *','amount','number',d.amount||'','Minimum P50.00','required min="50" step="0.01" inputmode="decimal" id="loanAmount"')}
   <label>Loan purpose<select name="purpose">${['Personal','Business','Education','Medical','Home','Other'].map(o=>`<option ${d.purpose===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <label>Preferred repayment period<select name="period">${['1 month','3 months','6 months','12 months'].map(o=>`<option ${d.period===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <div id="feeBox" class="notice">${d.amount?feeText(d.amount):`Enter an amount to see the transparent ${pct}% fee. The fee is not collected — fee collection is disabled pending authorisation.`}</div>`;
  else if(loanStep===6){const b=L.feeBreakdown(d.amount,pct);
   body=`<h2>Review application</h2><p class="muted">Check your application before submitting. Identity remains <strong>Unverified</strong>.</p>
   ${[['Full name',d.name],['Phone',d.phone],['Omang (masked)',L.mask(d.omang)],['City / village',d.city||'—'],
      ['Employment',d.employmentStatus||'—'],['Monthly income',d.income?L.formatBWP(d.income):'—'],
      ['Orange Money number',d.mmNumber||'—'],['Purpose',d.purpose||'Personal'],['Repayment period',d.period||'1 month']]
     .map(([k,v])=>`<div class="listitem"><span class="muted">${k}</span><strong>${esc(v||'—')}</strong></div>`).join('')}
   <div class="notice" style="margin-top:14px">Requested loan: <strong>${L.formatBWP(b.amount)}</strong><br>
   Processing fee: <strong>${b.feePercent}%</strong> · Fee amount: <strong>${L.formatBWP(b.fee)}</strong><br>
   Total requested loan: <strong>${L.formatBWP(b.amount)}</strong><br>
   <span class="small"><strong>The fee is not collected.</strong> Fee collection is disabled pending authorisation. See <a href="#" data-action="legal" data-doc="fees">Fees and Charges</a>.</span></div>`;}
  else body=`<h2>Submit application</h2>
   <div class="info">Submitting records your application with status <strong>Pending Approval</strong> for review. It does not guarantee approval, no money is disbursed by submitting, and no fee is collected.</div>
   <p class="muted">Next you will submit your payment transaction details (simulated/test destination — do not send real money) and see how to track the decision.</p>`;
  const last=loanStep===7;
  return `<h1>Loan application</h1>${stepsBar}
  <form id="loanStepForm" novalidate><div class="card">${body}<p class="field-error" id="loanError" role="alert"></p></div>
  <div class="row">${loanStep>1?'<button type="button" class="btn secondary" data-action="loan-prev">Previous</button>'
    :'<button type="button" class="btn secondary" data-action="nav" data-view="loans">Back to My Loans</button>'}
  <button class="btn" id="loanNextBtn">${last?'Submit application':loanStep===6?'Continue to submit':'Continue'}</button></div></form>`;}
function currentLoan(){return S.loans.find(l=>l.id===currentLoanId)||S.loans[0];}
function vLoanFee(){const l=currentLoan();
  if(!l)return `<h1>Application summary</h1><div class="card empty"><span class="big">🧾</span>No application found.
  <button class="btn" data-action="nav" data-view="loanApply">Apply for a Loan</button></div>`;
  const b=L.feeBreakdown(l.amount,l.feePercent);
  return `<h1>Application summary</h1>
  <div class="card"><div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
  <div class="listitem"><span class="muted">Requested loan</span><strong>${L.formatBWP(b.amount)}</strong></div>
  <div class="listitem"><span class="muted">Processing fee</span><strong>${b.feePercent}%</strong></div>
  <div class="listitem"><span class="muted">Fee amount</span><strong>${L.formatBWP(b.fee)}</strong></div>
  <div class="listitem"><span class="muted">Fee status</span><span class="pill warn">Not collected</span></div>
  <div class="listitem"><span class="muted">Application status</span>${statusPill(l.status)}</div>
  ${l.paymentSubmission?`<div class="listitem"><span class="muted">Payment transaction</span><span><strong>${esc(l.paymentSubmission.transactionId)}</strong> · ${L.formatBWP(l.paymentSubmission.amount)} · ${statusPill(l.paymentSubmission.status)}</span></div>`:''}
  ${loanTrackerHtml(l)}</div>
  <div class="notice"><strong>Fee collection is disabled pending authorisation.</strong> The payment destination shown on the next screen (<strong>${L.DEMO_PAYMENT_NUMBER}</strong>) is a <strong>simulated/test demo number</strong> — do not send real money to it. Submitting transaction details records them for verification; it does not verify that a fee was paid and paying would not guarantee approval.</div>
  ${l.status==='Pending Approval'&&!l.paymentSubmission
    ?`<button class="btn" data-action="loan-payment" data-id="${esc(l.id)}">Submit payment details</button>`:''}
  <button class="btn navy" data-action="loan-status" data-id="${esc(l.id)}">View application status</button>
  <button class="btn secondary" data-action="nav" data-view="loans">Back to My Loans</button>`;}
function vLoanPayment(){const l=currentLoan();
  if(!l)return `<h1>Submit payment details</h1><div class="card empty"><span class="big">🧾</span>No application found.
  <button class="btn" data-action="nav" data-view="loanApply">Apply for a Loan</button></div>`;
  const b=L.feeBreakdown(l.amount,l.feePercent);
  if(l.paymentSubmission){const ps=l.paymentSubmission;
    return `<h1>Payment details submitted</h1>${privacyNotice()}
    <div class="card"><div class="successicon">◷</div>
    <h2 style="text-align:center">Recorded for verification</h2>
    <div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
    <div class="listitem"><span class="muted">Transaction ID</span><strong>${esc(ps.transactionId)}</strong></div>
    <div class="listitem"><span class="muted">Amount</span><strong>${L.formatBWP(ps.amount)}</strong></div>
    <div class="listitem"><span class="muted">Date</span><strong>${new Date(ps.date).toLocaleString()}</strong></div>
    <div class="listitem"><span class="muted">Payment status</span>${statusPill(ps.status)}</div>
    <div class="listitem"><span class="muted">Application status</span>${statusPill(l.status)}</div>
    ${loanTrackerHtml(l)}
    <p class="muted">Your transaction details are <strong>Pending Verification</strong> — they are not verified as paid, no fee has been collected, and your balance has not changed. Your application is <strong>Pending Approval</strong>.</p></div>
    <button class="btn" data-action="loan-status" data-id="${esc(l.id)}">View application status</button>
    <button class="btn secondary" data-action="nav" data-view="loans">Back to My Loans</button>`;}
  const today=new Date().toISOString().slice(0,10);
  return `<h1>Submit payment details</h1>${privacyNotice()}
  <div class="paybox"><div class="orange-brand"><div class="orange-mark">O</div>
  <div><strong>Orange Money payment</strong><div class="muted small">Demo destination · Orange Money is a third-party payment service; no official partnership or affiliation is claimed</div></div></div>
  <div class="recipient">${L.DEMO_PAYMENT_NUMBER}</div>
  <p style="text-align:center"><span class="pill warn">Simulated / test demo number</span></p>
  <div class="notice"><strong>Simulated/test payment:</strong> <strong>${L.DEMO_PAYMENT_NUMBER}</strong> is a demo number, not a real Orange Money account. <strong>Do not send real money to this number.</strong> Fee collection is disabled pending authorisation — the ${L.formatBWP(b.fee)} fee (${b.feePercent}% of ${L.formatBWP(b.amount)}) is shown for transparency and is <strong>not collected</strong>. Enter the transaction ID below to record your payment details for verification; submitting does not verify payment, collect a fee, or guarantee approval.</div>
  <div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
  <div class="listitem"><span class="muted">Requested loan</span><strong>${L.formatBWP(b.amount)}</strong></div>
  <div class="listitem"><span class="muted">Fee amount shown</span><strong>${L.formatBWP(b.fee)} — not collected</strong></div>
  <form id="loanPaymentForm">
  ${field('Payment amount (P)','amount','number',b.fee,'required min="0.01" step="0.01" inputmode="decimal"')}
  <label>Transaction ID<span class="hint">6–30 letters, digits or hyphens, no spaces. Each transaction ID can only be submitted once.</span>
  <input name="transactionId" type="text" required maxlength="30" autocomplete="off" placeholder="e.g. OM-123456789" data-sensitive="1"></label>
  ${field('Payment date','date','date',today,'required')}
  <p class="field-error" id="loanPaymentError" role="alert"></p>
  <button class="btn">Submit transaction for verification</button></form>
  <button class="btn secondary" data-action="loan-status" data-id="${esc(l.id)}">Track application instead</button>
  <button class="btn secondary" data-action="nav" data-view="loans">Back to My Loans</button></div>`;}
function vLoanStatus(){const l=currentLoan();
  if(!l)return `<h1>Loan status</h1><div class="card empty"><span class="big">▣</span>No application yet.
  <button class="btn" data-action="nav" data-view="loanApply">Apply for a Loan</button></div>`;
  const b=L.feeBreakdown(l.amount,l.feePercent);
  const reason=l.decisionReason||l.holdReason||l.adminNote||'';
  const next=l.status==='Approved – Not Disbursed'
    ?'Your application is approved and awaiting disbursement. Approval alone has not credited your wallet — you will be notified when the loan is disbursed.'
    :l.status==='Disbursed'?'Your loan has been disbursed to your wallet. Repayments are recorded as Pending Verification and reduce your loan balance only after verification.'
    :l.status==='Rejected'?'This application was not approved. You may apply again when your circumstances change.'
    :l.status==='On Hold'?'Your application is On Hold — more information is required. '+(reason?'Reason: '+reason+' ':'')+'Please check your notifications or contact support via Help.'
    :'Your application is Pending Approval and being assessed. No fee is payable while you wait, and submitting payment details does not guarantee approval.';
  return `<h1>Application status</h1>${privacyNotice()}
  <div class="card"><div class="successicon">${l.status==='Rejected'?'✕':l.status==='Disbursed'?'✓':l.status==='On Hold'?'!':'◷'}</div>
  <h2 style="text-align:center">${esc(l.status)}</h2>
  <div class="listitem"><span class="muted">Application reference</span><strong>${esc(l.id)}</strong></div>
  <div class="listitem"><span class="muted">Requested amount</span><strong>${L.formatBWP(l.amount)}</strong></div>
  <div class="listitem"><span class="muted">Fee (${b.feePercent}%)</span><strong>${L.formatBWP(b.fee)} — not collected</strong></div>
  <div class="listitem"><span class="muted">Submission date</span><strong>${new Date(l.date).toLocaleString()}</strong></div>
  ${l.paymentSubmission?`<div class="listitem"><span class="muted">Payment transaction</span><span><strong>${esc(l.paymentSubmission.transactionId)}</strong> · ${L.formatBWP(l.paymentSubmission.amount)} · ${new Date(l.paymentSubmission.date).toLocaleDateString()} · ${statusPill(l.paymentSubmission.status)}</span></div>`:''}
  ${l.disbursedAt?`<div class="listitem"><span class="muted">Disbursed</span><strong>${new Date(l.disbursedAt).toLocaleString()}${l.disbursementReference?' · '+esc(l.disbursementReference):''}</strong></div>`:''}
  ${reason?`<div class="listitem"><span class="muted">Note</span><span>${esc(reason)}</span></div>`:''}</div>
  <div class="card timeline"><h3>Progress</h3>
  ${loanTrackerHtml(l)}
  <p class="muted"><strong>Next steps:</strong> ${esc(next)}</p></div>
  <div class="card"><h3>Status history</h3>${loanHistoryHtml(l)}</div>
  ${l.status==='Pending Approval'&&!l.paymentSubmission?`<button class="btn" data-action="loan-payment" data-id="${esc(l.id)}">Submit payment details</button>`:''}
  <button class="btn secondary" data-action="loan-fee" data-id="${esc(l.id)}">View fee summary</button>
  <button class="btn secondary" data-action="nav" data-view="loans">Back to My Loans</button>`;}

/* ---------- Savings / rewards ---------- */
function vInvest(){return `<h1>Savings & investments</h1>
  <p class="muted">Savings moves are recorded as <strong>Pending Verification</strong> and change balances only after verification. <strong>No guaranteed returns</strong> — the calculator is illustrative only and not financial advice.</p>
  <div class="card wallet"><span class="muted">Savings balance (verified)</span><h1>${L.formatBWP(S.savings)}</h1>
  <div class="row"><button class="btn" data-action="savings-deposit">Deposit</button>
  <button class="btn secondary" data-action="savings-withdraw">Withdraw</button></div></div>
  <div class="card"><h2>Savings goals</h2>
  ${S.goals.length?S.goals.map((g,i)=>`<div class="listitem"><div><strong>${esc(g.name)}</strong>
  <div class="muted small">${L.formatBWP(g.saved)} of ${L.formatBWP(g.target)} · ${g.target?Math.min(100,Math.round(g.saved/g.target*100)):0}%</div></div>
  <span><button class="btn smallbtn" data-action="goal-add" data-i="${i}">Add</button>
  <button class="btn smallbtn secondary" data-action="goal-edit" data-i="${i}">Edit</button>
  <button class="btn smallbtn danger" data-action="goal-delete" data-i="${i}">Delete</button></span></div>`).join('')
  :'<p class="muted">No goals yet.</p>'}
  <form id="goalForm">${field('Goal name','name','text','','required placeholder="e.g. School fees"')}
  ${field('Target (P)','target','number','','required min="1"')}<button class="btn">Create goal</button></form></div>
  <div class="card"><h2>Returns calculator</h2>
  <form id="calcForm">${field('Starting amount (P)','principal','number','1000')}
  ${field('Monthly saving (P)','monthly','number','200')}${field('Months','months','number','12')}
  ${field('Assumed annual rate % (illustrative)','rate','number','5')}
  <button class="btn">Calculate</button></form><div id="calcOut"></div>
  <p class="muted small">Disclaimer: projections are hypothetical and not guaranteed. Zaka does not invest your money through this calculator.</p></div>
  <div class="card"><h2>History</h2>
  ${S.transactions.filter(t=>t.category==='Savings').map(txRow).join('')||'<p class="muted">No transactions found</p>'}</div>`;}
function vRewards(){if(!S.rewards.code){S.rewards.code='ZK-'+initials(S.user.name)+'-'+Math.random().toString(36).slice(2,7).toUpperCase();save();}
  return `<h1>Rewards</h1>
  <p class="muted">Reward requests are recorded as <strong>Pending Verification</strong>. Points are credited only after verification — inviting or redeeming here does not add points by itself.</p>
  <div class="card wallet"><span class="muted">Reward points (verified)</span><h1>${S.rewards.points}</h1>
  <p>Verified invites: ${S.rewards.invited} · Reward per verified invite: ${S.config.rewardAmount} points</p></div>
  <div class="card"><h3>Your invitation code</h3><h2>${esc(S.rewards.code)}</h2>
  <p class="muted small">Share this code with the person you invite — they type it in their own account.</p>
  <button class="btn secondary" data-action="invite">Record an invite for verification</button></div>
  <div class="card"><h3>Redeem a code</h3>
  <form id="redeemForm">${field('Invitation / reward code','code','text','','required placeholder="Enter code"')}
  <button class="btn">Submit code for verification</button></form></div>
  <div class="card"><h3>Reward history</h3>
  ${S.rewards.history.length?S.rewards.history.map(h=>`<div class="listitem"><span>${esc(h.label)}
  <div class="muted small">${new Date(h.date).toLocaleString()}</div></span>
  <span>${h.points?'+'+h.points+' pts ':''}${statusPill(h.status||'Verified')}</span></div>`).join('')
  :'<p class="muted">No rewards yet.</p>'}</div>`;}

/* ---------- Profile / accounts / transactions / notifications ---------- */
function vProfile(){const u=S.user;
  return `<div class="header"><div class="row"><div class="avatar">${esc(initials(u.name))}</div>
  <div><h2>${esc(u.name)}</h2><div class="muted">@${esc(u.username||'zaka')} · <span class="pill warn">Identity Unverified</span></div></div></div></div>
  <div class="card">
  <div class="listitem"><span>Date of birth</span><span>${esc(u.dob||'Not provided')}</span></div>
  <div class="listitem"><span>Omang</span><span>${esc(L.mask(u.omang||''))}</span></div>
  <div class="listitem"><span>Email</span><span>${esc(u.email||'Not provided')}</span></div>
  <div class="listitem"><span>Phone</span><span>${esc(L.maskPhone(u.phone))}</span></div>
  <div class="listitem"><span>Registered Orange Money</span><span>${registeredOrange()?esc(L.maskPhone(registeredOrange().number)):'Not set'}</span></div>
  <div class="listitem"><span>Identity status</span>${statusPill('Unverified')}</div></div>
  ${privacyNotice()}${installCard()}
  <div class="card"><button class="btn secondary" data-action="edit-profile">👤 Profile</button>
  ${[['loans','▣ My Loans'],['wallet','◉ Wallet'],['withdraw','⇪ Withdraw'],['transactions','🧾 Transactions'],
     ['notifications','🔔 Notifications'+(L.unreadNotificationCount(S.notifications)?' ('+L.unreadNotificationCount(S.notifications)+' unread)':'')],
     ['accounts','🏦 Financial Accounts'],['transfer','⇄ Transfer'],['investments','↗ Savings & Investments'],['rewards','★ Rewards'],['education','🎓 Financial Education'],['about','ℹ About Zaka'],['help','❓ Help'],['settings','⚙ App Settings']]
    .map(([v,t])=>`<button class="btn secondary" data-action="nav" data-view="${v}">${t}</button>`).join('')}
  <button class="btn navy" data-action="lock">Close and Lock</button>
  <button class="btn danger" data-action="logout">Logout</button></div>`;}
function vAccounts(){const reg=registeredOrange();
  return `<h1>Financial Accounts</h1><p class="muted">Your registered Orange Money account and favourite recipients.</p>
  <div class="card"><h2>Registered Orange Money account</h2>
  ${reg?`<div class="listitem"><span>Number</span><strong>${esc(L.maskPhone(reg.number))}</strong></div>
  <div class="listitem"><span>Account holder</span><strong>${esc(reg.holder)}</strong></div>
  <div class="listitem"><span>Country code</span><strong>+267</strong></div>`
  :'<p class="muted">No registered Orange Money number yet.</p>'}
  <p class="muted small">Withdrawals can only be requested to this registered number. Updating it requires your PIN, and the new number remains unverified until checked.</p>
  <button class="btn" data-action="update-orange">Update registered Orange Money number</button></div>
  <div class="card"><h2>Mobile money accounts</h2>
  ${S.accounts.length?S.accounts.map((a,i)=>`<div class="listitem"><div><strong>${esc(a.label)}</strong> ${a.primary?'<span class="pill ok">Primary</span>':''}
  <div class="muted small">${esc(L.maskPhone(a.number))} · ${esc(a.holder||'')}</div></div>
  <span><button class="btn smallbtn" data-action="account-primary" data-i="${i}">Make primary</button>
  <button class="btn smallbtn secondary" data-action="account-edit" data-i="${i}">Edit</button>
  <button class="btn smallbtn danger" data-action="account-delete" data-i="${i}">Delete</button></span></div>`).join('')
  :'<p class="muted">No mobile money accounts yet.</p>'}
  <form id="accountForm">${field('Label','label','text','','required placeholder="e.g. My Orange Money"')}
  ${phoneField('Number','number','','required')}${field('Holder name','holder','text',S.user.name)}
  <button class="btn">Add account</button></form></div>
  <div class="card"><h2>Favourite recipients</h2>
  ${S.favourites.length?S.favourites.map((f,i)=>`<div class="listitem"><div><strong>${esc(f.name)}</strong>
  <div class="muted small">${esc(L.maskPhone(f.number))}</div></div>
  <span><button class="btn smallbtn" data-action="fav-use" data-i="${i}">Transfer</button>
  <button class="btn smallbtn secondary" data-action="fav-edit" data-i="${i}">Edit</button>
  <button class="btn smallbtn danger" data-action="fav-delete" data-i="${i}">Delete</button></span></div>`).join('')
  :'<p class="muted">No favourites yet. Favourites appear in Transfer.</p>'}
  <form id="favForm">${field('Favourite name','name','text','','required')}
  ${phoneField('Number','number','','required')}<button class="btn">Add favourite</button></form></div>
  <div class="card"><h2>Bank account</h2>
  <div class="notice"><strong>Not available.</strong> Zaka does not offer a bank account in this app, and its licensing status has not been independently verified. Your wallet balance is a Zaka account balance, not a bank deposit.</div></div>`;}
function vTx(){const cats=['All',...L.TX_CATEGORIES];
  return `<h1>Transactions</h1>${privacyNotice()}<p class="muted">Your recorded requests and verified movements, with references. Pending items have not moved money yet.</p>
  <div class="card"><label>Search<input id="txSearch" placeholder="Search type, reference, description"></label>
  <div class="row"><label>From<input id="txFrom" type="date"></label><label>To<input id="txTo" type="date"></label></div>
  <div class="chips">${cats.map(c=>`<button class="chip ${txFilter===c?'active':''}" data-action="tx-filter" data-cat="${c}">${c}</button>`).join('')}</div>
  <div id="txList"></div><button class="btn" data-action="statement">Request Statement (download)</button></div>`;}
function renderTxList(){const el=$('#txList');if(!el)return;
  const q=($('#txSearch')?.value||'').toLowerCase(),from=$('#txFrom')?.value,to=$('#txTo')?.value;
  const list=S.transactions.filter(t=>(txFilter==='All'||t.category===txFilter)&&
    (!q||JSON.stringify(t).toLowerCase().includes(q))&&(!from||t.date.slice(0,10)>=from)&&(!to||t.date.slice(0,10)<=to));
  el.innerHTML=list.length?list.map(txRow).join(''):'<div class="empty"><span class="big">🧾</span>No transactions found</div>';}
const NOTIF_ICONS={application_submitted:'▣',transaction_received:'🧾',
  application_pending:'◷',loan_approved:'✓',awaiting_disbursement:'◷',
  loan_disbursed:'💰',withdrawal_received:'⇪',withdrawal_completed:'✓',
  withdrawal_failed:'✕',loan_rejected:'✕',loan_on_hold:'!',info_required:'!'};
function vNotifications(){const unread=L.unreadNotificationCount(S.notifications);
  return `<h1>Notifications${unread?` <span class="pill warn">${unread} unread</span>`:''}</h1>
  <button class="btn secondary" data-action="notif-read-all">Mark all read</button>
  <div class="card">${S.notifications.length?S.notifications.map((n,i)=>`<div class="listitem notif ${n.read?'':'unread'}"><div>
  <strong>${n.read?'':'● '}${NOTIF_ICONS[n.type]||'🔔'} ${esc(n.title)}</strong><div class="muted small">${esc(n.body)}<br>${new Date(n.date).toLocaleString()}${n.reference?' · '+esc(n.reference):''}</div></div>
  ${n.read?'':`<button class="btn smallbtn" data-action="notif-read" data-i="${i}">Read</button>`}</div>`).join('')
  :'<p class="muted">No notifications yet.</p>'}</div>`;}

/* ---------- Help / settings ---------- */
function vHelp(){return `<h1>Help</h1>
  ${[['Getting started','Create an account, add money by deposit request, and apply for a loan when you are ready. New accounts start at P0.00; a joining reward applies only when a promotion is enabled.'],
     ['Loans & the '+S.config.feePercent+'% fee','The fee percentage is shown before you submit. The fee is not collected in this app — fee collection is disabled pending authorisation. Never pay a fee to a test destination or unverified number.'],
     ['Deposits & withdrawals','Deposits are Pending Verification until your payment is checked, then credited. Withdrawals (minimum '+L.formatBWP(S.config.withdrawalMin)+') are Pending Processing; your balance is deducted only when processed.'],
     ['Transfers, bills & airtime','These requests are Pending Verification. No money moves and your balance does not change until verification.'],
     ['Savings & investments','Projections are illustrative only. Returns are not guaranteed.'],
     ['Security','Your password and PIN are stored as salted hashes on this device until server authentication is deployed. Never share them, and never reuse a banking PIN here.']]
    .map(([q,a])=>`<details><summary>${q}</summary><p class="muted">${a}</p></details>`).join('')}
  <div class="card"><h2>Contact Zaka</h2><p class="muted">Zaka (operated by Zaka Company Limited) · Republic of Botswana<br>Official contact email: ${emailLink()}</p></div>
  <div class="card"><h2>Legal & policies</h2><p>${legalLinks()}</p>${licensingDisclosure()}</div>
  <div class="card"><h2>Customer care — support</h2>
  <p class="muted small">Messages are recorded here and answered in this thread when support replies. No reply is generated automatically. Include your reference (ZK-…) where relevant, and never share your password or PIN.</p>
  <div>${S.support.length?S.support.map(m=>`<div class="listitem"><div>
  <strong>${m.from==='admin'?'Zaka Support':'You'}</strong><div class="muted">${esc(m.text)}</div>
  <div class="muted small">${new Date(m.date).toLocaleString()}</div></div></div>`).join('')
  :'<p class="muted">No messages yet.</p>'}</div>
  <form id="supportForm">${field('Message','text','text','','required placeholder="How can we help?"')}
  <button class="btn">Send message</button></form></div>
  <div class="card"><h2>Your data & consent</h2>
  <div class="switch"><span>Notifications</span><input type="checkbox" id="prefNotif" ${S.settings.notifications?'checked':''}></div>
  <div class="switch"><span>Contacts permission</span><input type="checkbox" id="prefContacts" ${S.settings.contacts?'checked':''}></div>
  <div class="switch"><span>Marketing consent</span><input type="checkbox" id="prefMarketing" ${S.settings.marketing?'checked':''}></div>
  <button class="btn secondary" data-action="save-prefs">Save preferences</button>
  <button class="btn secondary" data-action="view-data">View my data on this device</button>
  <button class="btn danger" data-action="delete-data">Request data deletion</button>
  ${S.dataRequests.map(r=>`<div class="listitem"><span>Deletion request ${esc(r.id)}</span>${statusPill(r.status)}</div>`).join('')}
  <p class="muted small">Deletion requests are recorded for review. Clearing this browser's site data also deletes the local copy of your data.</p></div>`;}
function vSettings(){return `<h1>App Settings</h1><div class="card">
  <label>Language<select id="langSel">${['English','Setswana','Sesotho'].map(l=>`<option ${S.settings.language===l?'selected':''}>${l}</option>`).join('')}</select></label>
  <p class="muted small">Language preference is saved; full translation is not included in this version.</p>
  <label>Appearance</label><div class="theme-row">
  <button class="btn ${S.settings.theme!=='dark'?'':'secondary'}" data-action="theme" data-theme="light">☀ Light mode</button>
  <button class="btn ${S.settings.theme==='dark'?'':'secondary'}" data-action="theme" data-theme="dark">🌙 Dark mode</button></div>
  <div class="switch"><span>Hide balance by default</span><input type="checkbox" id="hideBal" ${S.settings.hideBalance?'checked':''}></div>
  <div class="switch"><span>Notifications</span><input type="checkbox" id="setNotif" ${S.settings.notifications?'checked':''}></div>
  <button class="btn" data-action="save-settings">Save settings</button></div>
  <div class="card"><h2>Security & privacy</h2>
  <button class="btn secondary" data-action="change-pin">Change PIN</button>
  <button class="btn secondary" data-action="nav" data-view="help">Privacy & data controls</button>
  <button class="btn navy" data-action="lock">Close and Lock</button>
  <button class="btn danger" data-action="logout">Logout</button></div>`;}

function vEducation(){return `${header? '' : ''}<h1>Financial education</h1>
 <p class="muted">Practical money guidance for Botswana households, farmers, students and small businesses. Educational content only — not financial advice, and no statistics or partnerships are claimed.</p>
 ${photoCard('farming','Agricultural financing','Plan inputs, seasons and repayments around your harvest cycle.')}
 <div class="edu-grid">
 ${[['market','Small business development','Separate business and personal money, record every sale, and borrow only what cash flow can repay.'],
    ['education','Education financing','Budget for fees, transport and materials term by term; compare total repayment, not just instalments.'],
    ['cattle','Livestock & farming income','Seasonal income needs a buffer: save in good months for feed, veterinary costs and dry periods.'],
    ['landscape','Saving money','Set a goal, automate small regular deposits, and keep an emergency fund before investing.'],
    ['road','Responsible borrowing','Check the full cost including fees, borrow for productive needs, and never borrow to repay another loan.'],
    ['gaborone','Personal financial management','Track income and spending weekly, prioritise essentials, and review your plan every month.']]
  .map(([k,t,d])=>`<div class="edu-card">${photo(k)}<div><h3>${t}</h3><p class="muted">${d}</p></div></div>`).join('')}
 </div>
 <button class="btn secondary" data-action="nav" data-view="${isLoggedIn()?'home':'welcome'}">Back</button>`;}
function vAbout(){return `<nav class="topnav">${logo()}<div class="links"><a href="#" data-action="nav" data-view="welcome">Home</a></div></nav>
 <h1>About Zaka</h1><div class="flag-stripe" aria-hidden="true"></div>
 ${photoCard('flag','Proudly Botswana','Built for Botswana citizens, in Botswana Pula (BWP).')}
 <div class="card"><h2>Our mission</h2><p class="muted">To make everyday financial services simple, transparent and accessible for people across Botswana — from Gaborone to rural farming communities — with every fee shown up front.</p>
 <h2>Our vision</h2><p class="muted">A Botswana where financial inclusion supports agriculture, education, entrepreneurship and family goals, without hidden costs or misleading claims.</p>
 <h2>Financial inclusion</h2><p class="muted">Clear language, mobile-first design for Android phones, and honest status tracking: requests stay Pending Verification until checked, and every request is tracked honestly.</p></div>
 ${photoCard('cattle','Supporting rural livelihoods','Cattle and agriculture remain at the heart of many Botswana households.')}
 <div class="card"><h2>Contact & policies</h2><p class="muted"><strong>Zaka (operated by Zaka Company Limited)</strong><br>Jurisdiction: Republic of Botswana<br>Official contact email: <a href="mailto:zakapulacompany2345@go.ke">zakapulacompany2345@go.ke</a><br>Your Money. Your Opportunities.</p>
 <p>${legalLinks()}</p>
 <p class="muted small">Zaka does not claim to be a licensed financial institution. Licensing status has not been independently verified and no licence details are stated here — see the disclosure in our terms. Zaka does not claim an official partnership or affiliation with Orange Money. Photography credits: see IMAGE-CREDITS.md in the project repository.</p>
 <button class="btn secondary" data-action="nav" data-view="${isLoggedIn()?'profile':'welcome'}">Back</button></div>`;}

/* ---------- Forms & actions ---------- */
function amountModal(title,action,label='Amount (P)'){
  modal(`<h2>${title}</h2><p class="muted">Submitting records a <strong>Pending Verification</strong> request. No money moves and your balance does not change until verification.</p>
  <form id="amountForm" data-next="${action}">${field(label,'amount','number','','required min="1" step="0.01"')}
  ${field('Details (optional)','details')}<button class="btn">Submit for verification</button></form>`);bindForms();}
function simpleFormModal(title,formId,fields,btn){
  modal(`<h2>${title}</h2><form id="${formId}">${fields}<button class="btn">${btn}</button></form>`);bindForms();}

function bindPhoneInputs(){
  document.querySelectorAll('[data-botswana-phone],[data-phone-or-email]').forEach(input=>{
    const clean=()=>{
      const raw=input.value.trim();
      const wrap=input.closest('.phone-input');
      // Login still accepts email: hide the +267 prefix once the person
      // starts typing an email address instead of a phone number.
      if(input.hasAttribute('data-phone-or-email')&&/[A-Za-z@]/.test(raw)){
        if(wrap)wrap.classList.add('prefix-hidden');
        return;
      }
      if(wrap)wrap.classList.remove('prefix-hidden');
      let digits=raw.replace(/[\s().-]/g,'');
      if(digits.startsWith('+267'))digits=digits.slice(4);
      else if(digits.startsWith('267')&&digits.length>8)digits=digits.slice(3);
      digits=digits.replace(/\D/g,'');
      if(input.value!==digits)input.value=digits;
    };
    input.addEventListener('input',clean);
    clean();
  });
}
function bindForms(){
  bindPhoneInputs();
  document.querySelectorAll('.pinbox').forEach((b,i,all)=>{
    b.addEventListener('input',()=>{b.value=b.value.replace(/\D/g,'').slice(0,1);if(b.value&&all[i+1])all[i+1].focus();});
    b.addEventListener('keydown',e=>{if(e.key==='Backspace'&&!b.value&&all[i-1])all[i-1].focus();});});
  const on=(id,fn)=>{const f=$(id);if(f)f.addEventListener('submit',fn);};

  on('#registerForm',async e=>{e.preventDefault();const d=formData(e.target);
    if(!d.name?.trim())return toast('Enter your full name');
    if(!L.isBotswanaPhone(d.phone))return toast('Enter the 8 digits after +267 for your phone number.');
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email||''))return toast('Enter a valid email address');
    if((d.password||'').length<8)return toast('Password must be at least 8 characters');
    if(d.password!==d.password2)return toast('Passwords do not match');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    if(!L.isBotswanaPhone(d.orangeNumber))return toast('Enter the 8 digits after +267 for your Orange Money number.');
    if(!d.orangeHolder?.trim())return toast('Enter the Orange Money account holder name');
    if(L.isDuplicateAccount(DB.accounts,d.phone,d.email))
      return toast('An account with this phone number or email already exists. Please login instead.');
    const pinSalt=Math.random().toString(36).slice(2,12),pwSalt=Math.random().toString(36).slice(2,12);
    const account=defaults();
    account.id=L.reference('ZK-ACC');account.config=DB.config;
    if(DB.settings)account.settings={...account.settings,...DB.settings};
    account.user={id:account.id,name:d.name.trim(),phone:L.normalisePhone(d.phone),email:d.email.trim(),
      username:d.name.trim().toLowerCase().replace(/[^a-z]+/g,'.'),dob:'',omang:'',
      orangeNumber:L.normalisePhone(d.orangeNumber),orangeHolder:d.orangeHolder.trim(),
      identityStatus:'Unverified',joiningRewardGranted:false};
    account.pin=L.pinHashFormat(await hashSecret(d.pin,pinSalt),pinSalt);
    account.password=L.pinHashFormat(await hashSecret(d.password,pwSalt),pwSalt);
    account.locked=false;account.wallet=0;account.loanBalance=0;account.savings=0;
    account.accounts=[{label:'Orange Money',number:account.user.orangeNumber,holder:account.user.orangeHolder,primary:true}];
    const added=L.addAccount(DB,account);
    if(!added.ok)return toast(added.error);
    L.startSession(DB,account.id);S=account;
    // Joining reward ONLY if an admin has enabled the promotion.
    const w=walletAdapter();
    const reward=L.grantJoiningReward(w,S.config.promoAmount,S.config.promoEnabled===true);
    if(reward.granted){S.user.joiningRewardGranted=true;
      notify('Joining reward credited',`${L.formatBWP(S.config.promoAmount)} joining reward credited under the current promotion.`);}
    notify('Welcome to Zaka','Your account is open with a verified balance of '+L.formatBWP(S.wallet)+'. Identity: Unverified.');
    save();toast('Account created — balance '+L.formatBWP(S.wallet));
    if(pendingIntent==='loanApply'){pendingIntent=null;loanStep=1;go('loanApply');}else go('home');});

  on('#loginForm',async e=>{e.preventDefault();const d=formData(e.target);
    const pin=[d.p0,d.p1,d.p2,d.p3].join('');
    if(!String(d.identifier||'').includes('@')&&!L.isBotswanaPhone(d.identifier))
      return toast('Enter the 8 digits after +267, or enter your email.');
    const account=L.findAccount(DB.accounts,d.identifier);
    if(!account)return toast('No Zaka account found for that phone number or email. Create an account instead.');
    const parsed=L.parsePinHash(account.pin);
    if(!parsed)return toast('No PIN set for this account');
    if(await hashSecret(pin,parsed.salt)!==parsed.hash)return toast('Incorrect PIN');
    L.startSession(DB,account.id);account.locked=false;account.config=DB.config;S=account;
    save();toast('Welcome back to Zaka, '+account.user.name.split(' ')[0]);
    if(pendingIntent==='loanApply'){pendingIntent=null;loanStep=1;go('loanApply');}else go('home');});

  on('#forgotForm',async e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.phone))
      return toast('Enter the 8 digits after +267 for your phone number.');
    const account=L.findAccount(DB.accounts,d.phone);
    if(!account||(d.email||'').trim().toLowerCase()!==(account.user.email||'').toLowerCase())
      return toast('Phone and email do not match an account on this device. No SMS code has been sent.');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('PINs must match and be 4 digits');
    const salt=Math.random().toString(36).slice(2,12);
    account.pin=L.pinHashFormat(await hashSecret(d.pin,salt),salt);
    L.clearSession(DB);S=guestState();save();
    toast('New PIN set — please login with your number and new PIN');go('login');});

  on('#depositForm',e=>{e.preventDefault();const d=formData(e.target),amt=Number(d.amount);
    if(S.suspended)return toast('Account suspended — contact support');
    if(!(amt>0))return toast('Enter a valid deposit amount');
    if(d.sender&&!L.isBotswanaPhone(d.sender))
      return toast('Enter the 8 digits after +267 for your Orange Money number.');
    const ref=depositDraft.reference;
    const t=addTx('Deposit','Deposits',amt,'Pending Verification',
      'Deposit '+ref+' to receiving number '+receivingNumber()+
      (L.isTestDestination(receivingNumber())?' (simulated/test destination — do not send real money)':'')+
      (d.providerRef?(' · Orange Money ID '+d.providerRef):'')+
      '. Awaiting verification; balance not credited yet.','deposit:'+ref);
    notify('Deposit pending verification',`${L.formatBWP(amt)} · Reference ${ref}. Your balance will be credited only after verification.`);
    depositDraft=null;save();
    pendingModal('Deposit submitted for verification',t.id,amt,
      {body:'Your balance has not changed. It will be credited only after your payment is verified against reference '+ref+'.'+
       (L.isTestDestination(receivingNumber())?' The receiving number is a test destination — do not send real money to it.':'')});});

  on('#withdrawForm',e=>{e.preventDefault();const amt=Number(formData(e.target).amount);
    if(S.suspended)return toast('Account suspended — contact support');
    if(!registeredOrange())return toast('Add a registered Orange Money number first');
    const v=L.validateWithdrawal(amt,S.wallet,S.config.withdrawalMin,S.config.withdrawalMax);
    if(!v.ok)return toast(v.error);
    reviewWithdraw(v.amount);});

  on('#orangeUpdateForm',async e=>{e.preventDefault();const d=formData(e.target),parsed=L.parsePinHash(S.pin);
    if(!parsed||await hashSecret(d.pin,parsed.salt)!==parsed.hash)return toast('PIN incorrect — number not updated');
    if(!L.isBotswanaPhone(d.number))return toast('Enter the 8 digits after +267 for your Orange Money number.');
    if(!d.holder?.trim())return toast('Enter the account holder name');
    const number=L.normalisePhone(d.number);
    S.user.orangeNumber=number;S.user.orangeHolder=d.holder.trim();
    const primary=S.accounts.find(x=>x.primary)||S.accounts[0];
    if(primary){primary.number=number;primary.holder=d.holder.trim();primary.label='Orange Money';}
    else S.accounts=[{label:'Orange Money',number,holder:d.holder.trim(),primary:true}];
    notify('Registered Orange Money updated',`Withdrawals will be requested to ${L.maskPhone(number)} (unverified until checked).`);
    save();closeModal();render();toast('Registered number updated');});

  on('#transferForm',e=>{e.preventDefault();const d=formData(e.target);
    const to=d.beneficiary||d.number;
    if(!L.isBotswanaPhone(to))return toast('Enter the 8 digits after +267 for the recipient number.');
    const v=L.validatePayment(d.amount,S.wallet);if(!v.ok)return toast(v.error);
    reviewTransfer(d);});

  on('#loanStepForm',e=>{e.preventDefault();Object.assign(loanData,formData(e.target));
    const err=m=>{const el=$('#loanError');if(el)el.textContent=m;toast(m);};
    if(loanStep===1&&!loanData.name?.trim())
      return err('Full name is required.');
    if(loanStep===1&&!L.isBotswanaPhone(loanData.phone))
      return err('Enter the 8 digits after +267 for your phone number.');
    if(loanStep===1&&loanData.altPhone&&!L.isBotswanaPhone(loanData.altPhone))
      return err('Enter the 8 digits after +267 for your alternative phone number.');
    if(loanStep===1){
      loanData.phone=L.normalisePhone(loanData.phone);
      if(loanData.altPhone)loanData.altPhone=L.normalisePhone(loanData.altPhone);
    }
    if(loanStep===4&&loanData.mmNumber&&!L.isBotswanaPhone(loanData.mmNumber))
      return err('Enter the 8 digits after +267 for your Orange Money number.');
    if(loanStep===4&&loanData.mmNumber)
      loanData.mmNumber=L.normalisePhone(loanData.mmNumber);
    if(loanStep===5&&!(Number(loanData.amount)>=50))
      return err('Enter a requested amount of at least P50.00.');
    if(loanStep<7){loanStep++;render();return;}
    if(S.suspended)return err('Account suspended — contact support.');
    const loan={...loanData,amount:Number(loanData.amount),id:L.reference('ZK'),
      status:'Pending Approval',feePercent:S.config.feePercent,feeCollected:false,
      paymentSubmission:null,
      history:[{from:null,to:'Pending Approval',status:'Pending Approval',reason:null,
        note:'Application submitted',actor:null,at:new Date().toISOString(),date:new Date().toISOString()}],
      date:new Date().toISOString(),adminNote:'',identityStatus:'Unverified'};
    S.loans.unshift(loan);currentLoanId=loan.id;
    S.user.dob=loanData.dob||S.user.dob;S.user.omang=loanData.omang||S.user.omang;
    S.user.email=loanData.email||S.user.email;
    addTx('Loan application','Loans',0,'Pending Approval',
      'Application '+loan.id+' for '+L.formatBWP(loan.amount)+'. Fee '+loan.feePercent+
      '% shown, not collected. Awaiting approval decision.');
    notifyEvent('application_submitted',{amount:loan.amount,reference:loan.id});
    loanStep=1;loanData={};save();toast('Application submitted — Pending Approval');go('loanPayment');});
  const amtEl=$('#loanAmount');
  if(amtEl)amtEl.addEventListener('input',()=>{$('#feeBox').innerHTML=feeText(amtEl.value);});

  on('#loanPaymentForm',e=>{e.preventDefault();const d=formData(e.target),l=currentLoan();
    const err=m=>{const el=$('#loanPaymentError');if(el)el.textContent=m;toast(m);};
    if(!l)return err('No application found.');
    if(S.suspended)return err('Account suspended — contact support.');
    // Duplicate prevention across every account on this device.
    const result=L.submitLoanPayment(l,{transactionId:d.transactionId,
      amount:Number(d.amount),date:d.date?new Date(d.date+'T12:00:00').toISOString():undefined},
      DB.accounts);
    if(!result.ok)return err(result.error);
    const ps=result.paymentSubmission;
    // Amount 0 on the ledger row: no money has moved and verifying this
    // record must never credit/debit the wallet. The submitted amount is
    // kept on the loan's paymentSubmission and in the description.
    addTx('Loan payment details submitted','Loan Fees',0,'Pending Verification',
      'Transaction '+ps.transactionId+' · '+L.formatBWP(ps.amount)+
      ' · simulated/test destination '+L.DEMO_PAYMENT_NUMBER+
      ' · application '+l.id+'. Awaiting verification; fee not collected and balance unchanged.',
      'loanpay:'+ps.transactionId);
    result.notifications.forEach(n=>S.notifications.unshift({id:L.reference('ZK-N'),...n}));
    save();render();
    modal(`<div class="successicon">◷</div><h2>Transaction details received</h2>
    <p>Application <strong>${esc(l.id)}</strong><br>Transaction ID <strong>${esc(ps.transactionId)}</strong><br>
    Amount <strong>${L.formatBWP(ps.amount)}</strong><br>Date <strong>${new Date(ps.date).toLocaleString()}</strong><br>
    Payment status ${statusPill(ps.status)}<br>Application status ${statusPill(l.status)}</p>
    <p class="muted">Recorded for verification only — not verified as paid, no fee collected, and your balance has not changed. The destination was a simulated/test demo number; do not send real money to it.</p>
    <button class="btn" data-action="loan-status" data-id="${esc(l.id)}">Track application</button>`);});

  on('#repayForm',e=>{e.preventDefault();const a=Number(formData(e.target).amount);
    const v=L.validatePayment(a,S.wallet);if(!v.ok)return toast(v.error);
    const t=addTx('Loan repayment','Loans',-v.amount,'Pending Verification',
      'Repayment awaiting verification. Loan balance reduces only after verification.');
    notify('Repayment pending verification',`${L.formatBWP(v.amount)} · Reference ${t.id}`);
    save();render();pendingModal('Repayment submitted for verification',t.id,v.amount);});

  on('#goalForm',e=>{e.preventDefault();const d=formData(e.target);
    S.goals.push({name:d.name,target:Number(d.target),saved:0});save();render();toast('Goal created');});
  on('#calcForm',e=>{e.preventDefault();const d=formData(e.target);
    const r=L.savingsProjection(d.principal,d.monthly,d.months,d.rate);
    $('#calcOut').innerHTML=`<div class="notice">Contributed ${L.formatBWP(r.contributed)} · Illustrative projected value <strong>${L.formatBWP(r.projected)}</strong> · Hypothetical growth ${L.formatBWP(r.growth)}.<br>No guaranteed returns.</div>`;});
  on('#redeemForm',e=>{e.preventDefault();const code=formData(e.target).code.trim().toUpperCase();
    if(code===S.rewards.code)return toast('You cannot redeem your own code');
    if(!code.startsWith('ZK'))return toast('Code not recognised');
    S.rewards.history.unshift({label:'Code '+code+' submitted',points:0,status:'Pending Verification',date:new Date().toISOString()});
    const t=addTx('Reward code submitted','Rewards',0,'Pending Verification',
      'Code '+code+' awaiting verification. No points credited yet.');
    notify('Reward code pending verification','Reference '+t.id+'. Points are credited only after verification.');
    save();render();toast('Submitted for verification — no points credited yet');});
  on('#accountForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.number))return toast('Enter the 8 digits after +267.');
    S.accounts.push({label:d.label,number:L.normalisePhone(d.number),holder:d.holder,primary:!S.accounts.length});
    save();render();toast('Account added');});
  on('#favForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.number))return toast('Enter the 8 digits after +267.');
    S.favourites.push({name:d.name,number:L.normalisePhone(d.number)});save();render();toast('Favourite added');});
  on('#supportForm',e=>{e.preventDefault();const text=formData(e.target).text;
    S.support.push({from:'user',text,date:new Date().toISOString()});save();render();
    toast('Message recorded — support replies appear in this thread');});

  on('#amountForm',e=>{e.preventDefault();const d=formData(e.target),a=Number(d.amount),next=e.target.dataset.next;
    closeModal();
    if(S.suspended)return toast('Account suspended — contact support');
    if(!(a>0))return toast('Enter a valid amount');
    const labels={orange:['Orange Money payment','Transfers'],bills:['Bill payment','Bills'],
      airtime:['Buy Airtime','Airtime'],'save-deposit':['Savings deposit','Savings'],
      'save-withdraw':['Savings withdrawal','Savings']};
    if(next==='save-withdraw'&&a>S.savings)
      return toast('Amount exceeds your verified savings balance of '+L.formatBWP(S.savings));
    if(next!=='save-withdraw'){const v=L.validatePayment(a,S.wallet);if(!v.ok)return toast(v.error);}
    const [type,cat]=labels[next]||['Payment','Transfers'];
    const signed=next==='save-withdraw'?a:-a;
    const t=addTx(type,cat,signed,'Pending Verification',
      (d.details?d.details+' · ':'')+'Awaiting verification. No money has moved and no balance has changed yet.');
    notify(type+' pending verification',`${L.formatBWP(a)} · Reference ${t.id}`);
    save();render();pendingModal(type+' submitted for verification',t.id,a);});

  on('#editProfileForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.phone))
      return toast('Enter the 8 digits after +267 for your phone number.');
    const others=DB.accounts.filter(a=>a.id!==S.id);
    if(L.isDuplicateAccount(others,d.phone,d.email))
      return toast('That phone number or email belongs to another Zaka account on this device.');
    Object.assign(S.user,d);if(d.phone)S.user.phone=L.normalisePhone(d.phone);
    save();closeModal();render();toast('Profile updated');});
  on('#changePinForm',async e=>{e.preventDefault();const d=formData(e.target),p=L.parsePinHash(S.pin);
    if(await hashSecret(d.current,p.salt)!==p.hash)return toast('Current PIN incorrect');
    if(!L.isValidPin(d.pin)||d.pin!==d.pin2)return toast('New PINs must match (4 digits)');
    const salt=Math.random().toString(36).slice(2,12);
    S.pin=L.pinHashFormat(await hashSecret(d.pin,salt),salt);save();closeModal();toast('PIN changed');});
  on('#goalEditForm',e=>{e.preventDefault();const d=formData(e.target),g=S.goals[Number(e.target.dataset.i)];
    g.name=d.name;g.target=Number(d.target);save();closeModal();render();});
  on('#goalAddForm',e=>{e.preventDefault();const a=Number(formData(e.target).amount),g=S.goals[Number(e.target.dataset.i)];
    const v=L.validatePayment(a,S.wallet);if(!v.ok)return toast(v.error);
    const t=addTx('Goal saving: '+g.name,'Savings',-v.amount,'Pending Verification',
      'Awaiting verification. Goal and balances update only after verification.');
    save();closeModal();render();pendingModal('Goal saving submitted for verification',t.id,v.amount);});
  on('#accountEditForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.number))return toast('Enter the 8 digits after +267.');
    d.number=L.normalisePhone(d.number);
    Object.assign(S.accounts[Number(e.target.dataset.i)],d);save();closeModal();render();});
  on('#favEditForm',e=>{e.preventDefault();const d=formData(e.target);
    if(!L.isBotswanaPhone(d.number))return toast('Enter the 8 digits after +267.');
    d.number=L.normalisePhone(d.number);
    Object.assign(S.favourites[Number(e.target.dataset.i)],d);save();closeModal();render();});
  ['txSearch','txFrom','txTo'].forEach(id=>{const el=document.getElementById(id);
    if(el)el.addEventListener('input',renderTxList);});
  renderTxList();
}

document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-action]');if(!el)return;
  const a=el.dataset.action,i=Number(el.dataset.i);
  if(a==='legal'){e.preventDefault();legalDoc=el.dataset.doc||'terms';closeModal();go('legal');}
  else if(a==='apply-loan'){pendingIntent='loanApply';
    if(!isLoggedIn())go(DB.accounts.length?'login':'register');else{pendingIntent=null;loanStep=1;go('loanApply');}}
  else if(a==='nav'){if(el.dataset.view==='loanApply'&&view!=='loanApply'&&!Object.keys(loanData).length)loanStep=1;
    closeModal();go(el.dataset.view);}
  else if(a==='close-modal'||(a==='modal-back'&&e.target===el))closeModal();
  else if(a==='toggle-balance'){showBalance=!showBalance;render();}
  else if(a==='toggle-password'){const input=document.querySelector(`input[name="${el.dataset.target}"]`);
    if(input){const show=input.type==='password';input.type=show?'text':'password';
      el.textContent=show?'Hide':'Show';el.setAttribute('aria-pressed',String(show));input.focus();}}
  else if(a==='install-app'){if(deferredInstallPrompt){deferredInstallPrompt.prompt();
      const choice=await deferredInstallPrompt.userChoice.catch(()=>null);
      if(choice&&choice.outcome==='accepted'){deferredInstallPrompt=null;toast('Zaka installed');}
      else{installDismissed=true;toast('Install dismissed — you can install later from your browser menu');}
      render();}}
  else if(a==='dismiss-install'){installDismissed=true;render();}
  else if(a==='add-money'){depositDraft={reference:L.reference('ZK-DEP'),amount:''};closeModal();go('deposit');}
  else if(a==='update-orange'){const reg=registeredOrange();
    simpleFormModal('Update registered Orange Money','orangeUpdateForm',
    phoneField('Orange Money number','number',reg?.number||'','required')+
    field('Account holder name','holder','text',reg?.holder||S.user.name,'required')+
    '<label>Enter your PIN to confirm<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required></label>'+
    '<p class="muted small">Your PIN is checked on this device. The new number remains unverified until checked.</p>',
    'Update number');}
  else if(a==='confirm-withdraw'){const d=withdrawDraft;if(!d)return;const reg=registeredOrange();
    const v=L.validateWithdrawal(d.amount,S.wallet,S.config.withdrawalMin,S.config.withdrawalMax);
    if(!v.ok){closeModal();return toast(v.error);}
    const t=addTx('Withdrawal','Withdrawals',-d.amount,'Pending Processing',
      'Withdrawal request '+d.reference+' to registered Orange Money '+L.maskPhone(reg.number)+
      '. Awaiting processing; balance not deducted and no money sent yet.','withdraw:'+d.reference);
    notifyEvent('withdrawal_received',{amount:d.amount,reference:d.reference});
    withdrawDraft=null;save();
    pendingModal('Withdrawal request submitted',t.id,d.amount,
      {status:'Pending Processing',body:'No money has been sent and your balance has not changed. Funds are deducted only when the withdrawal is processed after verification.'});}
  else if(a==='orange')amountModal('Orange Money payment','orange');
  else if(a==='bills')amountModal('Bill Payments','bills');
  else if(a==='airtime')amountModal('Buy Airtime','airtime');
  else if(a==='perm-continue'){S.settings.contacts=$('#permContacts').checked;
    S.settings.notifications=$('#permNotif').checked;S.permissionsSeen=true;save();render();}
  else if(a==='perm-skip'){S.permissionsSeen=true;save();render();}
  else if(a==='confirm-transfer'){const d=transferDraft,to=L.normalisePhone(d.beneficiary||d.number),amt=Number(d.amount);
    if(S.suspended){closeModal();return toast('Account suspended — contact support');}
    const v=L.validatePayment(amt,S.wallet);if(!v.ok){closeModal();return toast(v.error);}
    const t=addTx('Transfer to '+L.maskPhone(to),'Transfers',-v.amount,'Pending Verification',
      (d.description||'Transfer request')+' · Awaiting verification. No money has been sent yet.');
    notify('Transfer pending verification',`${L.formatBWP(v.amount)} to ${L.maskPhone(to)} · Reference ${t.id}`);
    save();pendingModal('Transfer submitted for verification',t.id,v.amount,
      {body:'No money has been sent to '+to+' yet and your balance has not changed. The transfer completes only after verification.'});}
  else if(a==='accounts-nav')go('accounts');
  else if(a==='loan-prev'){const f=$('#loanStepForm');if(f)Object.assign(loanData,formData(f));
    loanStep=Math.max(1,loanStep-1);render();}
  else if(a==='loan-status'){currentLoanId=el.dataset.id;closeModal();go('loanStatus');}
  else if(a==='loan-fee'){currentLoanId=el.dataset.id;closeModal();go('loanFee');}
  else if(a==='loan-payment'){currentLoanId=el.dataset.id;closeModal();go('loanPayment');}
  else if(a==='savings-deposit')amountModal('Deposit to savings','save-deposit');
  else if(a==='savings-withdraw')amountModal('Withdraw from savings','save-withdraw');
  else if(a==='goal-delete'){S.goals.splice(i,1);save();render();}
  else if(a==='goal-edit'){const g=S.goals[i];
    simpleFormModal('Edit goal','goalEditForm',field('Goal name','name','text',g.name,'required')+
    field('Target (P)','target','number',g.target,'required'),'Save');$('#goalEditForm').dataset.i=i;}
  else if(a==='goal-add'){simpleFormModal('Add to goal','goalAddForm',
    field('Amount (P)','amount','number','','required min="1"')+
    '<p class="muted small">Recorded as Pending Verification — balances update only after verification.</p>',
    'Submit for verification');$('#goalAddForm').dataset.i=i;}
  else if(a==='invite'){
    S.rewards.history.unshift({label:'Invite submitted',points:0,status:'Pending Verification',date:new Date().toISOString()});
    const t=addTx('Invite submitted','Rewards',0,'Pending Verification',
      'Invite awaiting verification. No points credited yet.');
    save();render();pendingModal('Invite submitted for verification',t.id,null,
      {body:'No points have been credited. Points are added only after the invite is verified.'});}
  else if(a==='edit-profile'){const u=S.user;
    simpleFormModal('Edit profile','editProfileForm',
    field('Full name','name','text',u.name,'required')+field('Username','username','text',u.username||'')+
    field('Date of birth','dob','date',u.dob||'')+field('Omang','omang','text',u.omang||'','data-sensitive="1" autocomplete="off"')+
    field('Email','email','email',u.email||'')+phoneField('Phone','phone',u.phone,'required'),'Save profile');}
  else if(a==='account-primary'){S.accounts.forEach((x,j)=>x.primary=j===i);save();render();}
  else if(a==='account-delete'){S.accounts.splice(i,1);
    if(S.accounts[0]&&!S.accounts.some(x=>x.primary))S.accounts[0].primary=true;save();render();}
  else if(a==='account-edit'){const x=S.accounts[i];
    simpleFormModal('Edit account','accountEditForm',field('Label','label','text',x.label)+
    phoneField('Number','number',x.number,'required')+field('Holder','holder','text',x.holder),'Save');
    $('#accountEditForm').dataset.i=i;}
  else if(a==='fav-delete'){S.favourites.splice(i,1);save();render();}
  else if(a==='fav-edit'){const x=S.favourites[i];
    simpleFormModal('Edit favourite','favEditForm',field('Name','name','text',x.name)+
    phoneField('Number','number',x.number,'required'),'Save');$('#favEditForm').dataset.i=i;}
  else if(a==='fav-use'){transferDraft={number:S.favourites[i].number};S.permissionsSeen=true;save();go('transfer');}
  else if(a==='tx-filter'){txFilter=el.dataset.cat;render();}
  else if(a==='statement'){
    const rows=[['Reference','Date','Type','Category','Amount (P)','Status','Description'],
      ...S.transactions.map(t=>[t.id,t.date,t.type,t.category,t.amount,t.status,t.desc])];
    const csv='Zaka statement — pending items have not moved money\n'+
      rows.map(r=>r.map(x=>`"${String(x).replace(/"/g,'""')}"`).join(',')).join('\n');
    const aEl=document.createElement('a');
    aEl.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    aEl.download='zaka-statement.csv';aEl.click();URL.revokeObjectURL(aEl.href);
    toast('Statement downloaded');}
  else if(a==='notif-read'){S.notifications[i].read=true;save();render();}
  else if(a==='notif-read-all'){S.notifications.forEach(n=>n.read=true);save();render();}
  else if(a==='save-prefs'){S.settings.notifications=$('#prefNotif').checked;
    S.settings.contacts=$('#prefContacts').checked;S.settings.marketing=$('#prefMarketing').checked;
    save();toast('Preferences saved');}
  else if(a==='view-data')modal(`<h2>My data on this device</h2>
    <pre style="white-space:pre-wrap;word-break:break-word">${esc(JSON.stringify({...S,pin:'[hashed — hidden]',password:'[hashed — hidden]'},null,2))}</pre>`);
  else if(a==='delete-data'){const r={id:L.reference('ZK-DEL'),status:'Pending Verification',date:new Date().toISOString()};
    S.dataRequests.unshift(r);notify('Data deletion requested',r.id);save();render();
    toast('Deletion request recorded: '+r.id);}
  else if(a==='theme'){S.settings.theme=el.dataset.theme;save();render();toast('Theme: '+el.dataset.theme);}
  else if(a==='save-settings'){S.settings.language=$('#langSel').value;
    S.settings.hideBalance=$('#hideBal').checked;S.settings.notifications=$('#setNotif').checked;
    save();toast('Settings saved');}
  else if(a==='change-pin')simpleFormModal('Change PIN','changePinForm',
    '<label>Current PIN<input name="current" type="password" inputmode="numeric" maxlength="4" required></label>'+
    '<label>New PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" required></label>'+
    '<label>Confirm new PIN<input name="pin2" type="password" inputmode="numeric" maxlength="4" required></label>',
    'Change PIN');
  else if(a==='lock'){if(DB.session)DB.session.locked=true;S.locked=true;save();go('login');toast('Locked — login with your number and PIN');}
  else if(a==='logout'){L.clearSession(DB);
    transferDraft={};loanData={};loanStep=1;currentLoanId=null;depositDraft=null;withdrawDraft=null;pendingIntent=null;txFilter='All';
    S=guestState();save();closeModal();go('welcome');
    toast('Logged out — login or create an account');}
});

if('serviceWorker' in navigator){
  // Reload once when a new worker takes control so users never stay on a
  // stale cached build; skip the reload on first-ever install.
  const hadController=!!navigator.serviceWorker.controller;let swReloaded=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(hadController&&!swReloaded){swReloaded=true;window.location.reload();}
  });
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('service-worker.js?v=10',{updateViaCache:'none'})
      .then(reg=>reg.update()).catch(()=>{});
  });
}
/* Copy/paste protection: app text cannot be selected/copied, long-press
   menus are blocked, and PIN/password/Omang fields block copy, cut and
   paste. Normal editable inputs still allow typing and pasting. */
function installCopyProtection(){
  const sensitive=el=>!!(el&&el.closest&&el.closest(
    'input[type="password"],.pinbox,[data-sensitive]'));
  const editable=el=>!!(el&&el.closest&&el.closest('input,textarea,select,[contenteditable="true"]'));
  const block=e=>{e.preventDefault();};
  document.addEventListener('copy',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
  document.addEventListener('cut',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
  document.addEventListener('paste',e=>{if(sensitive(e.target))block(e);});
  document.addEventListener('contextmenu',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
  document.addEventListener('selectstart',e=>{if(sensitive(e.target)||!editable(e.target))block(e);});
  document.addEventListener('dragstart',e=>{if(!editable(e.target))block(e);});
}
installCopyProtection();
/* PWA install prompt: keep the browser's deferred prompt and offer an
   in-app Install button (welcome/home/profile) instead of an automatic
   banner. Standalone display is set in manifest.webmanifest. */
window.addEventListener('beforeinstallprompt',e=>{
  e.preventDefault();deferredInstallPrompt=e;installDismissed=false;
  if(['welcome','home','profile'].includes(view))render();
});
window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;render();});
view='splash';
render();
