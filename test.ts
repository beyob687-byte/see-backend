import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main() {
    const db = await prisma.$queryRaw`SELECT current_database() AS name`;
    console.log("Connected to:", db);

    const tables = await prisma.$queryRaw`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public'`;
    console.log("Tables:", tables);
}

main()
    .catch((e) => console.error("FAILED:", e))
    .finally(() => prisma.$disconnect());