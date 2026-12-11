// The `yeah` bin of the @dimbrici/yeah package. esbuild bundles this file, not
// cli.ts, into dist/yeah.js, so the entry point runs main() exactly once.
import { main } from './cli.ts';

process.exitCode = await main(process.argv.slice(2));
