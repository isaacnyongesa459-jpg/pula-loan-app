'use strict';
/**
 * Pula Finance Botswana backend — SANDBOX / TEST MODE ONLY.
 * Simulated money only. No real lending, Orange Money, or banking.
 *
 * Boots and answers /health even when DATABASE_URL is missing (data
 * endpoints then return an honest 503) and even before `npm install`
 * (a minimal built-in http fallback serves /health + 503s).
 */
const http = require('node:http');
const { databaseStatus } = require('./db');

const PORT = Number(process.env.PORT || 4000);

function healthBody() {
  return {
    status: 'ok', service: 'pula-finance-botswana-backend',
    mode: 'sandbox', simulatedMoney: true, realLending: false, realPayments: false,
    currency: 'BWP', database: databaseStatus(),
    message: 'Sandbox/test mode. No real money moves.',
  };
}

function startFallback(reason) {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health' || req.url === '/api/health') {
      res.writeHead(200); return res.end(JSON.stringify({ ...healthBody(), degraded: reason }));
    }
    res.writeHead(503);
    return res.end(JSON.stringify({ error: 'SERVER_NOT_FULLY_INSTALLED', mode: 'sandbox',
      message: 'Run npm install in backend/ (and set DATABASE_URL) to enable the API. /health still responds.' }));
  });
  server.listen(PORT, () => console.log(`[sandbox] fallback health server on :${PORT} (${reason})`));
  return server;
}

function start() {
  let express; let helmet; let cors; let rateLimit;
  try {
    express = require('express');
    helmet = require('helmet');
    cors = require('cors');
    rateLimit = require('express-rate-limit');
  } catch {
    return startFallback('dependencies_not_installed');
  }

  const { createRouter } = require('./routes');
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  const origins = (process.env.CORS_ORIGIN || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  app.use(cors({
    // Sandbox default allows any origin for the static frontend demo.
    // Set CORS_ORIGIN to the exact frontend origin(s) before any real use.
    origin: origins.length ? origins : true,
  }));
  app.use(express.json({ limit: '100kb' }));
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false }));

  app.get('/', (req, res) => res.json({ ...healthBody(), docs: 'See backend/docs/API.md', apiBase: '/api' }));
  app.get('/health', (req, res) => res.json(healthBody()));
  app.use('/api', createRouter());

  app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND', mode: 'sandbox' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.status) return res.status(err.status).json({ error: err.message, simulated: true });
    if (err && err.code === 'P2002') return res.status(409).json({ error: 'CONFLICT', message: 'That record already exists.' });
    console.error('[sandbox] unhandled error:', err && err.message);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Something went wrong in the sandbox API.' });
  });

  return app.listen(PORT, () => {
    console.log(`[sandbox] Pula Finance backend on :${PORT} (database: ${databaseStatus()})`);
    if (databaseStatus() !== 'configured') {
      console.log('[sandbox] DATABASE_URL not configured: /health works, /api data endpoints return 503.');
    }
  });
}

if (require.main === module) start();
module.exports = { start, healthBody };
