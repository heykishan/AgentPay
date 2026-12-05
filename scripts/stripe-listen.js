// Forwards Stripe's webhook events to the local server, using the Stripe CLI.
//   npm run stripe:listen       (in its own terminal; reads STRIPE_SECRET_KEY from .env)
//
// The CLI signs what it forwards with its own whsec_ secret. This script saves that secret to .env as
// STRIPE_WEBHOOK_SECRET, so start (or restart) the server after it says so. No `stripe login` needed: the CLI uses the key.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const key = process.env.STRIPE_SECRET_KEY || '';
if (!/^(sk|rk)_test_/.test(key)) {
  console.error('Set STRIPE_SECRET_KEY to a test key (sk_test_… or rk_test_…) in .env first.');
  process.exit(1);
}

const local = path.join(os.homedir(), '.local', 'bin', 'stripe');
const bin = fs.existsSync(local) ? local : 'stripe';
const env = { ...process.env, STRIPE_API_KEY: key }; // the CLI reads its key from here, which keeps it out of `ps`
const events = ['checkout.session.completed', 'customer.subscription.created', 'invoice.paid', 'invoice.payment_failed'];
const port = process.env.PORT || 4242;

let secret;
try {
  secret = execFileSync(bin, ['listen', '--print-secret'], { env, encoding: 'utf8' }).trim();
} catch (err) {
  console.error(`Couldn't run the Stripe CLI (${bin}): ${err.message}`);
  process.exit(1);
}

// Save the secret to .env, keeping any other webhook secret already there (e.g. a Dashboard endpoint's).
const envFile = path.resolve('.env');
const text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
const line = text.match(/^STRIPE_WEBHOOK_SECRET=(.*)$/m);
const have = line ? line[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
if (have.includes(secret)) console.log('Webhook secret already in .env.');
else {
  const value = [...have, secret].join(',');
  const next = line ? text.replace(line[0], `STRIPE_WEBHOOK_SECRET=${value}`) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}STRIPE_WEBHOOK_SECRET=${value}\n`;
  fs.writeFileSync(envFile, next);
  console.log('Saved the CLI webhook secret to .env. Start, or restart, the server (npm start) so it picks it up.');
}

console.log(`Forwarding ${events.join(', ')} to http://localhost:${port}/api/stripe/webhook\n`);
const child = spawn(bin, ['listen', '--events', events.join(','), '--forward-to', `localhost:${port}/api/stripe/webhook`], { env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
