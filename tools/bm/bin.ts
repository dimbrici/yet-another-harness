// The `bm` bin of the @dimbrici/bm package. esbuild bundles this file, not
// cli.ts, into dist/bm.js, so the entry point runs main() exactly once.
import { main } from './cli.ts';

process.exitCode = await main(process.argv.slice(2));
