import { self_test } from "./adapters/sarkariresult.mjs";
console.log(`SarkariResult self-test passed (${await self_test()} fixtures).`);
import { self_test as testbook } from "./adapters/testbook.mjs";
console.log(`Testbook self-test passed (${await testbook()} fixtures).`);
