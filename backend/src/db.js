'use strict';
/** Lazy Prisma client. The server boots and /health responds even when
 *  DATABASE_URL is missing or @prisma/client is not installed/generated;
 *  data endpoints then return an honest 503 (see routes dbGuard). */
let client = null;
let loadError = null;

function databaseConfigured() { return Boolean(process.env.DATABASE_URL); }

function getPrisma() {
  if (!databaseConfigured()) return null;
  if (client) return client;
  if (loadError) return null;
  try {
    // eslint-disable-next-line global-require
    const { PrismaClient } = require('@prisma/client');
    client = new PrismaClient();
    return client;
  } catch (err) {
    loadError = err;
    return null;
  }
}

function databaseStatus() {
  if (!databaseConfigured()) return 'not_configured';
  return getPrisma() ? 'configured' : 'client_unavailable';
}

module.exports = { getPrisma, databaseConfigured, databaseStatus };
