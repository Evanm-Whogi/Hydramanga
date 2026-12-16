// Applies pending Drizzle migrations (same journal/table as `drizzle-kit migrate`)
// without needing drizzle-kit, so the production image can ship without dev dependencies.
import path from 'path';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

dotenv.config();

async function main(): Promise<void> {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
        // Trigram indexes/similarity() in the migrations need pg_trgm.
        await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
        await migrate(drizzle(pool), { migrationsFolder: path.resolve(process.cwd(), 'src/db/migrations') });
    } finally {
        await pool.end();
    }
}

main().then(
    () => console.log('Database migrations are up to date'),
    (err) => {
        console.error('Database migration failed:', err);
        process.exit(1);
    },
);
