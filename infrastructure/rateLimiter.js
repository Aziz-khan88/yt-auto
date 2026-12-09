// infrastructure/rateLimiter.js
const fs = require('fs');
const path = require('path');

const LUA_SCRIPT = fs.readFileSync(path.join(__dirname, 'token_bucket.lua'), 'utf8');

class RateLimiter {
    constructor(redis, { capacity = 10, refillRate = 0.5, keyPrefix = 'titan:ratelimit:' } = {}) {
        if (!Number.isFinite(capacity) || capacity <= 0) {
            throw new Error('RateLimiter capacity must be a positive number');
        }
        if (!Number.isFinite(refillRate) || refillRate <= 0) {
            throw new Error('RateLimiter refillRate must be a positive number');
        }
        this.redis = redis;
        this.capacity = capacity;
        this.refillRate = refillRate;
        this.keyPrefix = keyPrefix;
    }

    async acquire(bucketKey, requested = 1) {
        const key = `${this.keyPrefix}${String(bucketKey).toUpperCase()}`;
        const res = await this.redis.eval(
            LUA_SCRIPT,
            1,
            key,
            String(this.capacity),
            String(this.refillRate),
            String(requested)
        );
        return {
            allowed: Number(res[0]) === 1,
            remaining: parseFloat(res[1]),
            retryAfterMs: Number(res[2]) || 0
        };
    }

    async consume(bucketKey, requested = 1) {
        return this.acquire(bucketKey, requested);
    }
}

module.exports = RateLimiter;