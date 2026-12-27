import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const L = createRequire(import.meta.url)('../assets/js/logic.js');

test('required frontend files exist', () => {
  for (const f of ['index.html','admin.html','offline.html','manifest.webmanifest','service-worker.js',
    'assets/css/app.css','assets/js/app.js','assets/js/admin.js','assets/js/logic.js',
    'icons/icon-192.png','icons/icon-512.png','icons/icon.svg'])
    assert.ok(fs.existsSync(path.join(root,f)), f);
});
test('TEST MODE labelling everywhere, no real-money claims', () => {
  for (const f of ['index.html','admin.html','offline.html','assets/js/app.js','assets/js/admin.js']) {
    assert.match(read(f), /TEST MODE|SANDBOX/i, f);
  }
  assert.match(read('index.html'), /Simulated money only/);
  assert.match(read('index.html'), /No upfront fee is collected/);
  assert.match(read('assets/js/app.js'), /No guaranteed returns/);
});
test('relative paths for GitHub Pages + design tokens', () => {
  assert.doesNotMatch(read('index.html'), /(?:src|href)="\//);
  const css = read('assets/css/app.css');
  for (const c of ['#15191F','#1D232B','#222B35','#087EA4','#55C7E8','#AAB5C0','#35414D']) assert.ok(css.includes(c), c);
  assert.match(css, /position:fixed/); // bottom nav
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.start_url, './index.html');
});
test('fee breakdown 20% default and configurable', () => {
  assert.deepEqual(L.feeBreakdown(1000), {amount:1000,feePercent:20,fee:200,net:800,totalRepayable:1000});
  assert.equal(L.feeBreakdown(500,10).fee, 50);
  assert.equal(L.feeBreakdown(0).fee, 0);
});
test('masking, references, PIN helpers, phone', () => {
  assert.equal(L.mask('123456789'), '••••••789');
  assert.match(L.reference('PF','abc123'), /^PF-ABC123$/);
  assert.ok(L.isValidPin('1234') && !L.isValidPin('123'));
  assert.deepEqual(L.parsePinHash(L.pinHashFormat('deadbeef','salt1')), {algo:'sha256',salt:'salt1',hash:'deadbeef'});
  assert.ok(L.isBotswanaPhone('+26771234567') && !L.isBotswanaPhone('+267123'));
  assert.equal(L.normalisePhone('71234567'), '+26771234567');
});
test('transfer outcome rules', () => {
  assert.equal(L.transferOutcome(100, 50), 'failed');
  assert.equal(L.transferOutcome(6000, 10000), 'pending');
  assert.equal(L.transferOutcome(100, 1000), 'success');
  assert.equal(L.transferOutcome(0, 1000), 'failed');
});
test('savings projection + BWP format', () => {
  const r = L.savingsProjection(1000, 0, 12, 0);
  assert.equal(r.projected, 1000);
  assert.match(L.formatBWP(1234.5), /BWP 1,234\.50/);
});
test('key features present in app/admin source', () => {
  const app = read('assets/js/app.js'), admin = read('assets/js/admin.js');
  for (const s of ['Get Started','Forgot PIN','Orange Money','Bill Payments','Buy Airtime','Wallet Details',
    'Apply for Loan','Financial overview','No transactions found','Request Statement','Close and Lock','not available',
    'Unverified','No guaranteed returns','Load demo data']) assert.ok(app.toLowerCase().includes(s.toLowerCase()), s);
  for (const s of ['Enter sandbox admin','Loan review','Support inbox','Broadcast','Suspend'])
    assert.ok(admin.includes(s), s);
});

test('loan multi-step + demo payment safety', () => {
  const app = read('assets/js/app.js');
  for (const s of ['Step ${loanStep} of 7','Personal information','Omang information','Employment & income',
    'Review application','Submit application','DEMO PAYMENT — NO REAL MONEY REQUIRED','00000000',
    'Test recipient only. This number is not an active Orange Money account. Do not send actual money.',
    'Confirm Demo Payment','Demo Payment Completed','Approved (simulated)','Rejected (simulated)',
    'does not guarantee']) assert.ok(app.includes(s), s);
  // the only recipient number on the demo payment screen is the fictional placeholder
  assert.ok(!/recipient[^<]{0,40}\+?267\d{8}/i.test(app));
  assert.match(read('service-worker.js'), /pula-sandbox-v2/);
});
