const { spawn } = require('child_process');
const path = require('path');

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024; // 2 MB cap per stream

function buildChildEnv(damruEngineDir) {
    const allowed = [
        'PATH', 'HOME', 'USER', 'TMPDIR', 'TEMP', 'TMP',
        'DISPLAY', 'PLAYWRIGHT_BROWSERS_PATH', 'DAMRU_ENGINE',
        'DAMRU_HEADLESS', 'PYTHONUNBUFFERED', 'LANG', 'LC_ALL'
    ];
    const env = {};
    for (const key of allowed) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    env.PYTHONPATH = process.env.PYTHONPATH
        ? `${damruEngineDir}${path.delimiter}${process.env.PYTHONPATH}`
        : damruEngineDir;
    return env;
}

function killProcessTree(child, signal) {
    if (!child || child.killed) return;
    try {
        if (process.platform !== 'win32' && child.pid) {
            process.kill(-child.pid, signal);
        } else {
            child.kill(signal);
        }
    } catch {
        try {
            child.kill(signal);
        } catch {}
    }
}

function runDamruJob({ jobId, profile, videoUrl, timeoutMs = 180000, headless = true }) {
    return new Promise((resolve, reject) => {
        const pythonBin = process.env.PYTHON_BIN || 'python3';
        const repoRoot = path.resolve(__dirname, '..');
        const damruEngineDir = path.join(repoRoot, 'damru_engine');

        const payload = {
            job_id: String(jobId),
            profile_id: profile.profile_id,
            video_url: videoUrl,
            proxy: {
                host: profile.proxy_host,
                port: profile.proxy_port,
                region: profile.proxy_region
            },
            timezone_id: profile.timezone_id,
            locale_id: profile.locale_id,
            device_profile: profile.damru_device_profile || 'random',
            google_email: profile.google_email,
            google_password: profile.google_password,
            session_cookies: profile.session_cookies || '',
            headless: headless !== false
        };

        const child = spawn(pythonBin, ['-m', 'damru.worker'], {
            cwd: repoRoot,
            env: buildChildEnv(damruEngineDir),
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32'
        });

        let stdout = '';
        let stderr = '';
        let settled = false;
        let killTimer = null;

        const finish = (err, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutTimer);
            if (killTimer) clearTimeout(killTimer);
            if (err) reject(err);
            else resolve(val);
        };

        const timeoutTimer = setTimeout(() => {
            killProcessTree(child, 'SIGTERM');
            killTimer = setTimeout(() => killProcessTree(child, 'SIGKILL'), 5000);
            finish(new Error(`Damru worker timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
            if (stdout.length < MAX_OUTPUT_BYTES) {
                stdout += chunk.toString('utf8').slice(0, MAX_OUTPUT_BYTES - stdout.length);
            }
        });

        child.stderr.on('data', (chunk) => {
            if (stderr.length < MAX_OUTPUT_BYTES) {
                stderr += chunk.toString('utf8').slice(0, MAX_OUTPUT_BYTES - stderr.length);
            }
        });

        // Prevent unhandled EPIPE crash if Python exits immediately
        child.stdin.on('error', () => {});

        child.on('error', (err) => finish(new Error(`Failed to spawn Damru worker: ${err.message}`)));

        child.on('close', (code, signal) => {
            const lines = stdout.trim().split('\n').filter(Boolean);
            const lastLine = lines[lines.length - 1] || '';
            try {
                const parsed = JSON.parse(lastLine);
                return finish(null, parsed);
            } catch {
                return finish(
                    new Error(
                        `Damru worker exited (code=${code}, signal=${signal}) without valid JSON. stderr=${stderr.slice(-500)}`
                    )
                );
            }
        });

        child.stdin.end(JSON.stringify(payload));
    });
}

module.exports = { runDamruJob };