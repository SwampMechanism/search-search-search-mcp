// Grades GAIA Level 3 answers produced by the run in this repository against the gold answers.
// Usage: node grade.mjs <answers.json> [gold-path]
// answers.json: { "results": [ { task_id, answer, ... } ] } or a bare array of such objects.
// Exits 0 and prints a per-question table plus the strict score.

import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const answersPath = process.argv[2];
const goldPath = process.argv[3] ?? path.join(root, 'gaia-level3.json');
if (!answersPath) {
  console.error('usage: node grade.mjs <answers.json> [gold.json]');
  process.exit(2);
}

const raw = JSON.parse(fs.readFileSync(answersPath, 'utf8'));
const answers = Array.isArray(raw) ? raw : raw.results ?? [];
const gold = JSON.parse(fs.readFileSync(goldPath, 'utf8'));

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[^a-z0-9'\s.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '');

const numbers = (s) => (String(s ?? '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

function verdict(gold, answer) {
  if (!answer || !String(answer).trim()) return { kind: 'empty', detail: 'no answer' };
  const g = norm(gold);
  const a = norm(answer);
  if (g === a) return { kind: 'exact', detail: '' };

  const gn = numbers(gold);
  const an = numbers(answer);
  if (gn.length === 1 && an.length === 1) {
    const tol = Math.max(Math.abs(gn[0]) * 0.005, 0.001);
    if (Math.abs(gn[0] - an[0]) <= tol) return { kind: 'numeric', detail: `${an[0]} vs ${gn[0]}` };
  }

  const gset = g.split(/[,;]/).map((x) => x.trim()).filter(Boolean).sort().join('|');
  const aset = a.split(/[,;]/).map((x) => x.trim()).filter(Boolean).sort().join('|');
  if (gset === aset) return { kind: 'list', detail: 'same items, different order/spacing' };

  if (a.startsWith(g) || g.startsWith(a)) return { kind: 'prefix', detail: `${a} vs ${g}` };
  if (g.includes(a) || a.includes(g)) return { kind: 'substring', detail: `${a} vs ${g}` };
  return { kind: 'wrong', detail: `${a} vs ${g}` };
}

const byId = new Map(answers.map((r) => [r.task_id, r]));
const rows = [];
for (const item of gold) {
  const got = byId.get(item.task_id);
  const v = verdict(item.answer, got?.answer);
  rows.push({ task_id: item.task_id, gold: item.answer, answer: got?.answer ?? null, verdict: v.kind, detail: v.detail, notes: got?.notes ?? '', search_calls: got?.search_calls ?? null });
}

const strict = ['exact'];
const passed = rows.filter((r) => strict.includes(r.verdict));
const near = rows.filter((r) => ['numeric', 'list', 'prefix', 'substring'].includes(r.verdict));

const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad('#', 3)}${pad('task', 10)}${pad('verdict', 11)}${pad('gold', 34)}${pad('answer', 34)}calls`);
rows.forEach((r, i) => {
  console.log(`${pad(i + 1, 3)}${pad(r.task_id.slice(0, 8), 10)}${pad(r.verdict, 11)}${pad(r.gold, 34)}${pad(r.answer ?? '—', 34)}${r.search_calls ?? '-'}`);
});

console.log('');
console.log(`score: ${passed.length}/${rows.length} (${((100 * passed.length) / rows.length).toFixed(2)}%)`);
console.log(`near miss (manual review): ${near.length}`);
near.forEach((r) => console.log(`  - ${r.task_id.slice(0, 8)}: ${r.detail}`));

const failing = rows.filter((r) => !strict.includes(r.verdict));
if (failing.length) {
  console.log('');
  console.log('failures with agent notes:');
  for (const r of failing) {
    console.log(`  * ${r.task_id.slice(0, 8)} [${r.verdict}] gold="${r.gold}" got="${r.answer ?? '—'}"`);
    if (r.notes) console.log(`    notes: ${r.notes.slice(0, 400)}`);
  }
}

const outPath = path.join(root, 'gaia-graded.json');
fs.writeFileSync(outPath, JSON.stringify({ score: passed.length, total: rows.length, near_misses: near.length, rows }, null, 2));
console.log(`\nwrote ${outPath}`);
process.exit(passed.length === rows.length ? 0 : 1);
