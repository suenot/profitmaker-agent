/** Writes the JSON Schemas of src/contract.ts to docs/contracts/v1; --check fails when a file is stale. */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { SCHEMAS } from '../src/contract.ts';

const dir = join(import.meta.dir, '../docs/contracts/v1');
const files = new Map(
  Object.entries(SCHEMAS).map(([name, schema]) => [`${name}.schema.json`, JSON.stringify(z.toJSONSchema(schema, { target: 'draft-2020-12' }), null, 2) + '\n']),
);

if (process.argv.includes('--check')) {
  const have = new Set(readdirSync(dir));
  const stale = [...files].filter(([f, text]) => !have.has(f) || readFileSync(join(dir, f), 'utf8') !== text).map(([f]) => f);
  const extra = [...have].filter((f) => !files.has(f));
  if (stale.length || extra.length) {
    console.error(`docs/contracts/v1 is stale (${[...stale, ...extra].join(', ')}): run bun run contracts`);
    process.exit(1);
  }
  console.log(`${files.size} files match`);
} else {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of files) writeFileSync(join(dir, f), text);
  console.log(`wrote ${files.size} files`);
}
