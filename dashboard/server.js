// 1. Add DB pool error listener immediately after `new Pool(...)`:
dbPool.on('error', (err) => console.error('[Dashboard DB Pool Error]', err.message));

// 2. Protect Prometheus /metrics with requireAuth:
app.get('/metrics', requireAuth, async (req, res) => {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
});

// 3. Restrict unquarantine so it cannot clobber an actively leased profile:
app.post('/api/profiles/:id/unquarantine', requireAuth, async (req, res) => {
    try {
        const result = await dbPool.query(
            `UPDATE public.automation_profiles
             SET current_status = 'idle',
                 failure_count = 0,
                 account_quarantine_reason = NULL,
                 lease_expires_at = NULL
             WHERE profile_id = $1 AND current_status = 'quarantine'
             RETURNING profile_id`,
            [req.params.id]
        );
        if (result.rowCount === 0) {
            return res.status(409).json({ error: 'Profile not found or not in quarantine' });
        }
        return res.json({ status: 'ok', profile_id: result.rows[0].profile_id });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// 4. Authenticate WebSockets via first message instead of URL `?token=...`,
//    and skip DB/Redis polling when no authenticated WS clients exist:
wss.on('connection', (ws) => {
    ws.isAuthenticated = false;
    const authTimer = setTimeout(() => {
        if (!ws.isAuthenticated) ws.close(4001, 'Auth timeout');
    }, 5000);

    ws.on('message', (raw) => {
        if (ws.isAuthenticated) return;
        try {
            const msg = JSON.parse(raw.toString('utf8'));
            if (msg.type === 'auth' && typeof msg.token === 'string') {
                ws.user = verifyToken(msg.token);
                ws.isAuthenticated = true;
                clearTimeout(authTimer);
                ws.send(JSON.stringify({ type: 'auth_ok' }));
                return;
            }
        } catch {}
        clearTimeout(authTimer);
        ws.close(4003, 'Unauthorized');
    });

    ws.on('close', () => clearTimeout(authTimer));
});

// In your WS broadcast interval, check authenticated clients first:
const authedClients = [...wss.clients].filter((c) => c.readyState === 1 && c.isAuthenticated);
if (authedClients.length === 0) return;