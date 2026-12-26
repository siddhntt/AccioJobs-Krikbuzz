import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load .env from monorepo root if present
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z
    .string()
    .default('postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(8).default('dev-super-secret-change-me-in-production'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().min(6).default('AdminPassword123!'),
  ADMIN_NAME: z.string().default('Match Admin'),
  ENABLE_SIMULATOR: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  DEMO_OVERS: z.coerce.number().int().min(2).max(20).default(5),
  DEMO_BALL_INTERVAL_MS: z.coerce.number().int().min(500).max(3000).default(2500),
  LLM_PROVIDER: z.enum(['gemini', 'groq', 'none']).default('gemini'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash-lite'),
  GROQ_API_KEY: z.string().optional().default(''),
  GROQ_MODEL: z.string().default('llama-3.1-8b-instant'),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(4000),
  SERVE_STATIC: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  INSTANCE_ID: z.string().default(process.env.HOSTNAME || 'api-1'),
});

export const env = envSchema.parse(process.env);
