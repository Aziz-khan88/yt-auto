const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8r5V2m6x6p7r8t9u0v1w2x3y4z5A6B';
const JWT_SECRET = process.env.JWT_SECRET || '';
const ADMIN_USER = process.env.DASHBOARD_ADMIN_USER || 'admin';
const ADMIN_PASS_HASH = process.env.DASHBOARD_ADMIN_PASS_HASH || '';

if (JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long');
}

async function verifyCredentials(username, password) {
    const userMatch = typeof username === 'string' && username === ADMIN_USER;
    const hashToCompare = userMatch && ADMIN_PASS_HASH ? ADMIN_PASS_HASH : DUMMY_HASH;
    const passMatch = await bcrypt.compare(String(password || ''), hashToCompare);
    return Boolean(userMatch && ADMIN_PASS_HASH && passMatch);
}

function signToken(username) {
    return jwt.sign({ sub: username, role: 'admin' }, JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '12h'
    });
}

function verifyToken(token) {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
}

function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ error: 'Missing bearer token' });
    try {
        req.user = verifyToken(token);
        return next();
    } catch {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
}

module.exports = { verifyCredentials, signToken, verifyToken, requireAuth };