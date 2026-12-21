import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';
import { env } from '../config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Applies the idempotent PostgreSQL schema and ensures the demo match
 * and seeded admin account exist before the server accepts traffic.
 */
export async function runMigrationsAndSeed() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = await fs.readFile(schemaPath, 'utf8');
  await pool.query(schemaSql);

  // Seed always-live demo match if missing
  await pool.query(
    `INSERT INTO matches (id, title, team_a, team_b, status, innings, overs_limit, cycle)
     VALUES ('demo', 'India vs Australia — Live Demo', 'IND', 'AUS', 'live', 1, $1, 1)
     ON CONFLICT (id) DO NOTHING`,
    [env.DEMO_OVERS],
  );

  // Seed admin account if missing
  const existingAdmin = await pool.query(
    'SELECT id FROM users WHERE email = $1',
    [env.ADMIN_EMAIL.toLowerCase()],
  );
  if (existingAdmin.rowCount === 0) {
    const hash = await bcrypt.hash(env.ADMIN_PASSWORD, 10);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), env.ADMIN_EMAIL.toLowerCase(), hash, env.ADMIN_NAME],
    );
  }
}
