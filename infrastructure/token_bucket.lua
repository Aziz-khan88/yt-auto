-- infrastructure/token_bucket.lua
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local requested = tonumber(ARGV[3]) or 1

if not capacity or capacity <= 0 or not refill_rate or refill_rate <= 0 or requested <= 0 then
    return redis.error_reply('ERR invalid token_bucket parameters')
end

local t = redis.call('TIME')
local now = (tonumber(t[1]) * 1000) + math.floor(tonumber(t[2]) / 1000)

local data = redis.call('HMGET', key, 'tokens', 'last_refill')
local tokens = tonumber(data[1])
local last_refill = tonumber(data[2])

if tokens == nil or last_refill == nil then
    tokens = capacity
    last_refill = now
else
    local elapsed = math.max(0, (now - last_refill) / 1000.0)
    tokens = math.min(capacity, tokens + (elapsed * refill_rate))
    last_refill = now
end

local ttl = math.max(60, math.ceil((capacity / refill_rate) * 2) + 60)

if tokens >= requested then
    tokens = tokens - requested
    redis.call('HSET', key, 'tokens', tostring(tokens), 'last_refill', tostring(last_refill))
    redis.call('EXPIRE', key, ttl)
    return {1, tostring(tokens), 0}
else
    local retry_after_ms = math.ceil(((requested - tokens) / refill_rate) * 1000)
    redis.call('HSET', key, 'tokens', tostring(tokens), 'last_refill', tostring(last_refill))
    redis.call('EXPIRE', key, ttl)
    return {0, tostring(tokens), retry_after_ms}
end