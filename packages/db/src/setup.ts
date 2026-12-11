import { getDb, localDataDir, migrateDb } from "./client.ts";
import { isSeeded, seedProfileFromEnv, writeSeed } from "./seed/index.ts";

async function main() {
  const db = await getDb();
  await migrateDb(db);
  console.log(process.env.DATABASE_URL ? "Migrated Postgres at DATABASE_URL." : "Migrated local PGlite at " + localDataDir());
  if (await isSeeded(db)) console.log("Already seeded.");
  else {
    await writeSeed(db, { profile: seedProfileFromEnv() });
    console.log("Seeded the demo scenario.");
  }
  process.exit(0);
}

main().catch(error => {
  console.error("Database setup failed:", error);
  process.exit(1);
});
