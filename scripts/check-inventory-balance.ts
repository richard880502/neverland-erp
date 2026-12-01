import { prisma } from "../lib/prisma";
import { inventoryBalanceDifferences } from "../lib/inventory-balance";

async function main() {
  const differences = await inventoryBalanceDifferences();
  console.info("[inventory-balance] mismatched groups:", differences.length);
  if (differences.length) {
    console.error(differences.slice(0, 20));
    process.exitCode = 1;
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
