require('dotenv').config();

const crypto = require('crypto');
const { Pool } = require('pg');
const { encrypt } = require('./cryptoUtil');

const REGIONS = [
    { code: 'US-EAST', slug: 'use', hosts: ['proxy-use1.secureproxy.io', 'proxy-use2.secureproxy.io', 'proxy-use3.secureproxy.io'], tz: 'America/New_York', locale: 'en-US' },
    { code: 'US-WEST', slug: 'usw', hosts: ['proxy-usw1.secureproxy.io', 'proxy-usw2.secureproxy.io', 'proxy-usw3.secureproxy.io'], tz: 'America/Los_Angeles', locale: 'en-US' },
    { code: 'EU-WEST', slug: 'euw', hosts: ['proxy-euw1.secureproxy.io', 'proxy-euw2.secureproxy.io', 'proxy-euw3.secureproxy.io'], tz: 'Europe/London', locale: 'en-GB' }
];

const DAMRU_DEVICES = [
    'samsung_galaxy_s24', 'google_pixel_8', 'oneplus_12',
    'xiaomi_14', 'nothing_phone_2', 'samsung_galaxy_s23',
    'google_pixel_7a', 'motorola_edge_40', 'sony_xperia_1_v',
    'asus_zenfone_10', 'oppo_find_x7', 'vivo_x100',
    'realme_gt5', 'honor_magic_6', 'samsung_galaxy_a55'
];

function buildProfiles(perRegion = 20) {
    const rows = [];
    for (const region of REGIONS) {
        for (let i = 1; i <= perRegion; i++) {
            const idx = String(i).padStart(3, '0');
            const profileId = `prof_${region.slug}_${idx}`;
            const email = `titan.${region.slug}.${idx}@example.invalid`;
            const recovery = `recovery.${region.slug}.${idx}@example.invalid`;
            const rawPass = crypto.randomBytes(12).toString('base64url');
            rows.push({
                profile_id: profileId,
                proxy_region: region.code,
                proxy_host: region.hosts[(i - 1) % region.hosts.length],
                proxy_port: 1080,
                timezone_id: region.tz,
                locale_id: region.locale,
                google_email: email,
                google_password: encrypt(rawPass),
                recovery_email: recovery,
                damru_device_profile: DAMRU_DEVICES[(i - 1) % DAMRU_DEVICES.length]
            });
        }
    }
    return rows;
}

async function main() {
    if (!process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL is required');
    }
    const profiles = buildProfiles(20);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    pool.on('error', (err) => console.error('[initDb Pool Error]', err.message));

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        let inserted = 0;
        for (const p of profiles) {
            const res = await client.query(
                `INSERT INTO public.automation_profiles (
                    profile_id, proxy_region, proxy_host, proxy_port,
                    timezone_id, locale_id, google_email, google_password,
                    recovery_email, damru_device_profile
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                ON CONFLICT (profile_id) DO NOTHING`,
                [
                    p.profile_id, p.proxy_region, p.proxy_host, p.proxy_port,
                    p.timezone_id, p.locale_id, p.google_email, p.google_password,
                    p.recovery_email, p.damru_device_profile
                ]
            );
            inserted += res.rowCount;
        }
        await client.query('COMMIT');
        console.log(`Seed complete: ${inserted} inserted, ${profiles.length - inserted} already existed.`);
        console.warn('WARNING: Seeded rows use placeholder proxies/emails. Update with real credentials before live dispatch.');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
        await pool.end();
    }
}

main().catch((err) => {
    console.error('initDb failed:', err.message);
    process.exit(1);
});