'use strict';
/** Auth + admin RBAC middleware. Tokens are HMAC-signed (see lib.js);
 *  user sessions are also recorded in the Session table so logout and
 *  suspension revoke access server-side. */
const { verifyToken, hashToken } = require('../lib');
const { getPrisma } = require('../db');

function tokenSecret() { return process.env.JWT_SECRET || ''; }

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

async function requireAuth(req, res, next) {
  const token = bearer(req);
  const payload = token && verifyToken(token, tokenSecret());
  if (!payload || payload.role !== 'user' || !payload.sub) {
    return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sign in required.' });
  }
  const prisma = getPrisma();
  const session = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    return res.status(401).json({ error: 'SESSION_REVOKED', message: 'Session expired or revoked. Sign in again.' });
  }
  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user) return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Account not found.' });
  if (user.status === 'SUSPENDED') {
    return res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'This Pula Finance account is suspended. Contact support.' });
  }
  req.user = user;
  req.session = session;
  return next();
}

/** roles: e.g. requireAdmin('SUPER_ADMIN') or requireAdmin() for any admin. */
function requireAdmin(...roles) {
  return async (req, res, next) => {
    const token = bearer(req);
    const payload = token && verifyToken(token, tokenSecret());
    if (!payload || payload.role !== 'admin' || !payload.sub) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Admin sign-in required.' });
    }
    if (roles.length && !roles.includes(payload.adminRole)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Insufficient admin role.' });
    }
    req.admin = { id: payload.sub, email: payload.email, role: payload.adminRole };
    return next();
  };
}

module.exports = { requireAuth, requireAdmin, tokenSecret, bearer };
