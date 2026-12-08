/**
 * initDb.js — TITAN-X Profile Seeder
 * Seeds 60 automation profiles across 3 regions with realistic
 * Damru device fingerprints, proxy configs, and Google accounts.
 *
 * Usage: node infrastructure/initDb.js
 */

require('dotenv').config();
const { Pool } = require('pg');
const crypto   = require('crypto');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function encrypt(text) {
    const keyHex = process.env.MASTER_ENCRYPTION_KEY || '';
    if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
        throw new Error('MASTER_ENCRYPTION_KEY must be a 64-character hex string');
    }
    const key = Buffer.from(keyHex, 'hex');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let enc = cipher.update(text, 'utf8', 'hex');
    enc += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return iv.toString('hex') + ':' + tag + ':' + enc;
}

// ── Device fingerprint pool (realistic Android 14 devices) ─────────────────
const DAMRU_DEVICES = [
  'samsung_galaxy_s24',
  'samsung_galaxy_s23_ultra',
  'samsung_galaxy_a54',
  'google_pixel_8',
  'google_pixel_8_pro',
  'google_pixel_7a',
  'oneplus_12',
  'oneplus_11',
  'xiaomi_14',
  'xiaomi_13t_pro',
  'oppo_find_x7',
  'vivo_x100',
  'motorola_edge_50_pro',
  'sony_xperia_1_vi',
  'nothing_phone_2',
];

// ── Regional proxy config ──────────────────────────────────────────────────
const REGIONS = [
  {
    region:   'US-EAST',
    timezone: 'America/New_York',
    locale:   'en-US',
    hosts:    ['proxy-use1.secureproxy.io', 'proxy-use2.secureproxy.io', 'proxy-use3.secureproxy.io'],
    port:     1080,
  },
  {
    region:   'US-WEST',
    timezone: 'America/Los_Angeles',
    locale:   'en-US',
    hosts:    ['proxy-usw1.secureproxy.io', 'proxy-usw2.secureproxy.io', 'proxy-usw3.secureproxy.io'],
    port:     1080,
  },
  {
    region:   'EU-WEST',
    timezone: 'Europe/London',
    locale:   'en-GB',
    hosts:    ['proxy-euw1.secureproxy.io', 'proxy-euw2.secureproxy.io', 'proxy-euw3.secureproxy.io'],
    port:     1080,
  },
];

// ── Helpers ────────────────────────────────────────────────────────────────
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function randomEmail(index, region) {
  const prefixes = ['viewer', 'watch', 'media', 'stream', 'tube', 'play', 'view', 'auto', 'bot', 'net'];
  const domains  = ['gmail.com'];
  const suffix   = crypto.randomBytes(3).toString('hex');
  const prefix   = pick(prefixes);
  const reg      = region.replace('-', '').toLowerCase();
  return `${prefix}.${reg}.${suffix}${index}@${pick(domains)}`;
}

function generateProfileId(index, region) {
  const reg = region.replace('-', '').toLowerCase();
  const hex = crypto.randomBytes(4).toString('hex');
  return `${reg}-p${String(index).padStart(3, '0')}-${hex}`;
}

// ── Build profile rows ─────────────────────────────────────────────────────
function buildProfiles(count = 60) {
  const profiles = [];
  const perRegion = Math.floor(count / REGIONS.length);
  let idx = 1;

  for (const regionConfig of REGIONS) {
    const assignedHosts = shuffle(regionConfig.hosts);
    for (let i = 0; i < perRegion; i++) {
      profiles.push({
        profile_id:          generateProfileId(idx, regionConfig.region),
        proxy_region:        regionConfig.region,
        proxy_host:          assignedHosts[i % assignedHosts.length],
        proxy_port:          regionConfig.port,
        timezone_id:         regionConfig.timezone,
        locale_id:           regionConfig.locale,
        google_email:        randomEmail(idx, regionConfig.region),
        google_password:     encrypt(crypto.randomBytes(12).toString('base64').slice(0, 16) + '!1'),
        recovery_email:      `recovery.${crypto.randomBytes(4).toString('hex')}@protonmail.com`,
        damru_device_profile: pick(DAMRU_DEVICES),
        current_status:      'idle',
        failure_count:       0,
      });
      idx++;
    }
  }

  return profiles;
}

// ── Insert with conflict skip ──────────────────────────────────────────────
async function seedProfiles(profiles) {
  const db = await pool.connect();
  let inserted = 0;
  let skipped  = 0;

  console.log(`[SEED] Preparing to insert ${profiles.length} profiles...`);

  try {
    await db.query('BEGIN');

    for (const p of profiles) {
      const result = await db.query(`
        INSERT INTO automation_profiles (
          profile_id, proxy_region, proxy_host, proxy_port,
          timezone_id, locale_id,
          google_email, google_password, recovery_email,
          damru_device_profile, current_status, failure_count
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT DO NOTHING
      `, [
        p.profile_id, p.proxy_region, p.proxy_host, p.proxy_port,
        p.timezone_id, p.locale_id,
        p.google_email, p.google_password, p.recovery_email,
        p.damru_device_profile, p.current_status, p.failure_count
      ]);

      if (result.rowCount > 0) inserted++;
      else skipped++;
    }

    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }

  return { inserted, skipped };
}

// ── Verify ────────────────────────────────────────────────────────────────
async function printSummary() {
  const { rows } = await pool.query(`
    SELECT proxy_region, COUNT(*) as count, damru_device_profile
    FROM automation_profiles
    GROUP BY proxy_region, damru_device_profile
    ORDER BY proxy_region, count DESC
  `);

  const byRegion = {};
  for (const r of rows) {
    if (!byRegion[r.proxy_region]) byRegion[r.proxy_region] = 0;
    byRegion[r.proxy_region] += parseInt(r.count);
  }

  console.log('\n[SEED] ─── Profile distribution ───────────────────');
  for (const [region, count] of Object.entries(byRegion)) {
    console.log(`  ${region.padEnd(12)} → ${count} profiles`);
  }

  const total = await pool.query('SELECT COUNT(*) FROM automation_profiles');
  console.log(`\n[SEED] Total in DB: ${total.rows[0].count} profiles`);
  console.log('[SEED] ────────────────────────────────────────────\n');
}

// ── Main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log('[TITAN-X] initDb.js — Profile Seeder\n');

  try {
    // Verify DB connection
    await pool.query('SELECT 1');
    console.log('[SEED] Database connected ✓');

    const profiles = buildProfiles(60);
    const { inserted, skipped } = await seedProfiles(profiles);

    console.log(`[SEED] Inserted : ${inserted}`);
    console.log(`[SEED] Skipped  : ${skipped} (already exist)`);

    await printSummary();
    console.log('[SEED] Done. TITAN-X is loaded and ready to run.');
  } catch (e) {
    console.error('[SEED] Fatal error:', e.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
