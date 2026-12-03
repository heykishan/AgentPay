// Netlify Function: the AgentPay API, the blog and agent discovery. The dashboards are static files in public/
// (see netlify.toml). State is a SQLite snapshot in Netlify Blobs; see src/serverless.js for how it stays consistent.
import { getStore } from '@netlify/blobs';
import { createServerlessHandler } from '../../src/serverless.js';

// Lambda runs in UTC. Daily buckets ("today", the 30-day chart) follow this zone. Set APP_TZ in the Netlify UI to change it.
process.env.TZ = process.env.APP_TZ || 'Asia/Kolkata';

let handler;

export default async (request) => {
  handler ??= createServerlessHandler({ store: getStore({ name: 'agentpay', consistency: 'strong' }) });
  return handler(request);
};

export const config = {
  path: ['/api/*', '/blog', '/blog/*', '/.well-known/agentpay.json'],
};
