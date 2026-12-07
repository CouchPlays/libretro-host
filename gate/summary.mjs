#!/usr/bin/env node
// Prints the gate results (results/*.json) as Markdown tables.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'results');
const rows = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, ...JSON.parse(fs.readFileSync(path.join(dir, f))) }));
const envOf = (r) => (r.browser ? `${r.browser}${r.throttle > 1 ? ' x' + r.throttle : ''}${r.f.includes('-csp') ? ' csp' : ''}` : 'node') + (r.fixups === false ? ' no-fixups' : '');
const ok = (x) => (x === -1 ? '✔' : `✘@${x}`);
console.log('| core / cart | env | pass | 2 inst (+36 h clock) | headless | save→fresh load→replay | rewind | rollback (checkpoints) | chain |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows.filter((r) => !r.error)) console.log(`| ${r.core} / ${r.cart} | ${envOf(r)} | ${r.pass ? 'PASS' : 'FAIL'} | ${ok(r.twoInstances.firstDiff)} | ${ok(r.headless.firstDiff)} | ${ok(r.saveLoadReplay.firstDiff)} | ${ok(r.rewindReplay.firstDiff)} | ${ok(r.rollback.firstDiff)} (${r.rollback.checkpoints}) | ${r.chain} |`);
console.log('\n| core / cart | env | frame ms avg / p95 | headless ms | serialize (in place / +copy) ms | unserialize ms | 8-frame rollback ms avg / p95 | state B (used) |');
console.log('|---|---|---|---|---|---|---|---|');
for (const r of rows.filter((r) => !r.error)) {
  const c = r.cost;
  console.log(`| ${r.core} / ${r.cart} | ${envOf(r)} | ${c.frameMs.avg.toFixed(2)} / ${c.frameMs.p95.toFixed(2)} | ${c.headlessMs.avg.toFixed(2)} | ${c.serializeMs ? c.serializeMs.avg.toFixed(3) : '–'} / ${c.serializeCopyMs.avg.toFixed(3)} | ${c.unserializeMs.avg.toFixed(3)} | ${c.rollback8Ms.avg.toFixed(1)} / ${c.rollback8Ms.p95.toFixed(1)} | ${c.stateBytes} (${c.stateBytesUsed}) |`);
}
console.log('\n| core | wasm raw | gzip -9 | brotli 11 | glue brotli |');
console.log('|---|---|---|---|---|');
const seen = new Set();
for (const r of rows) if (r.size && !seen.has(r.core)) { seen.add(r.core); console.log(`| ${r.core} | ${r.size.raw} | ${r.size.gzip} | ${r.size.brotli} | ${r.size.glue ? r.size.glue.brotli : '(in wasm-bindgen js)'} |`); }
for (const r of rows.filter((r) => r.error)) console.log(`\nERROR ${r.f}: ${r.error.slice(0, 200)}`);
