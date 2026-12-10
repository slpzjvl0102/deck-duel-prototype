// 런 데이터로 카드 쌍 연관도(SynergyTable)를 미리 계산한다. 기획서 "연관도 점수 만들기" 절차.
// 사용법: node tools/build-synergy.mjs [jsonl 경로] [minSupport] [sMax]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const input = process.argv[2] ?? path.join(root, 'tools/data/sts1-ironclad-wins-asc10.jsonl');
const minSupport = Number(process.argv[3] ?? 30);
const sMax = Number(process.argv[4] ?? 1.0);

// 덱풀 후보 카드: cards.ts의 inPool 카드와 같아야 한다 (런 데이터 ID 기준)
const cardsSrc = fs.readFileSync(path.join(root, 'packages/shared/src/cards.ts'), 'utf8');
const pool = new Set();
for (const m of cardsSrc.matchAll(/card\(\{\s*id: '([^']+)',([^\n]*)/g)) {
  if (!/inPool: false/.test(m[2])) pool.add(m[1]);
}

const runs = fs.readFileSync(input, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const sets = runs.map((r) => new Set(r.deck_no_starter.map((c) => c.replace(/\+\d+$/, '')).filter((c) => pool.has(c))));
const N = sets.length;
const single = new Map();
const pair = new Map();
for (const s of sets) {
  const arr = [...s].sort();
  for (const a of arr) single.set(a, (single.get(a) ?? 0) + 1);
  for (let i = 0; i < arr.length; i++)
    for (let j = i + 1; j < arr.length; j++) {
      const k = arr[i] + '|' + arr[j];
      pair.set(k, (pair.get(k) ?? 0) + 1);
    }
}
const pairs = {};
let kept = 0;
for (const [k, n] of pair) {
  if (n < minSupport) continue;
  const [a, b] = k.split('|');
  const lift = (n / N) / ((single.get(a) / N) * (single.get(b) / N));
  const s = Math.min(sMax, Math.max(0, Math.log(lift)));
  if (s > 0) {
    pairs[k] = { s: Math.round(s * 1000) / 1000, n };
    kept++;
  }
}
const missing = [...pool].filter((c) => !single.has(c));
const out = { source: path.basename(input), runs: N, minSupport, sMax, poolCards: pool.size, missingInData: missing, pairs };
fs.writeFileSync(path.join(root, 'packages/shared/src/data/synergy.json'), JSON.stringify(out, null, 1));
console.log(`runs=${N} poolCards=${pool.size} pairs(s>0)=${kept} missing=${missing.join(',')}`);
