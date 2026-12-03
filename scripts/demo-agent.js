// Runs the scripted demo agent against a running server.
//   npm run agent -- "Which parts of Chennai flood most often?"
// Env: BASE_URL (default http://localhost:4242), AGENT_KEY (default: the seeded Atlas key)
import { runSimAgent } from '../src/sim-agent.js';

const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 4242}`;
const apiKey = process.env.AGENT_KEY || 'ak_test_atlas_meridian_demo';
const question = process.argv.slice(2).join(' ') || 'Which parts of Chennai flood most often, and why?';
const money = (c) => `$${(c / 100).toFixed(2)}`;

console.log(`\nQ: ${question}\n`);
try {
  const r = await runSimAgent({ baseUrl, apiKey, question, onStep: (s) => console.log(`  · ${s.text}`) });
  console.log(`\n${r.answer}\n`);
  console.log('Answer receipt');
  for (const c of r.cited) console.log(`  [${c.ref}] ${c.title}\n      read ${money(c.read_cents)} + cite ${money(c.cite_cents)} = ${money(c.earned_cents)} to ${c.publisher}`);
  for (const u of r.uncited_reads) console.log(`  read, not cited: ${u.title} (${money(u.read_cents)})`);
  for (const b of r.blocked) console.log(`  blocked: ${b.title} (${money(b.price_cents)}, ${b.reason})`);
  console.log(`  previewed free: ${r.previewed.length}`);
  console.log(`  total: ${money(r.total_cents)}`);
  console.log(`\n  ${baseUrl}${r.receipt_url}\n`);
} catch (err) {
  console.error(`\n${err.message}\nIs the server running? Start it with: npm start\n`);
  process.exit(1);
}
