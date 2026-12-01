import { self_test } from "./adapters/sarkariresult.mjs";
console.log(`SarkariResult self-test passed (${await self_test()} fixtures).`);
