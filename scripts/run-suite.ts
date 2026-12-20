// Prints what the evidence runner records for the given test files, as JSON. Used by the test of the runner itself.
import { runSuite } from '../src/evidence-run.ts';

console.log(JSON.stringify(await runSuite(process.argv.slice(2), (name, reason) => console.error(`FAILED: ${name}\n${reason}`))));
