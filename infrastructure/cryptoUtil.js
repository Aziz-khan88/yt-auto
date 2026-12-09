const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function getMasterKey() {
    const raw = (process.env.MASTER_ENCRYPTION_KEY || '').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
        throw new Error('MASTER_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
    }
    if (/^0+$/.test(raw)) {
        throw new Error('MASTER_ENCRYPTION_KEY cannot be the insecure all-zeros placeholder');
    }
    return Buffer.from(raw, 'hex');
}

function encrypt(plaintext) {
    if (plaintext === null || plaintext === undefined || plaintext === '') return '';
    const key = getMasterKey();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decrypt(payload) {
    if (!payload) return '';
    const parts = String(payload).split(':');
    if (parts.length !== 3) {
        const err = new Error('Invalid encrypted payload format (expected iv:tag:ciphertext)');
        err.code = 'CRYPTO_INVALID_FORMAT';
        throw err;
    }
    const [ivHex, tagHex, dataHex] = parts;
    if (!/^[0-9a-fA-F]+$/.test(ivHex) || !/^[0-9a-fA-F]+$/.test(tagHex) || !/^[0-9a-fA-F]*$/.test(dataHex)) {
        const err = new Error('Encrypted payload contains non-hex characters');
        err.code = 'CRYPTO_INVALID_FORMAT';
        throw err;
    }
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
        const err = new Error(`Invalid IV (${iv.length}B) or auth tag (${tag.length}B) length`);
        err.code = 'CRYPTO_INVALID_FORMAT';
        throw err;
    }
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

module.exports = {
    encrypt,
    decrypt,
    encryptPassword: encrypt,
    decryptPassword: decrypt,
    getMasterKey
};