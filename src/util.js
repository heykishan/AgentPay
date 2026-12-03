import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

export const DAY = 24 * 60 * 60 * 1000;
export const now = () => Date.now();

export function startOfDay(t = now()) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function startOfMonth(t = now()) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('base64url')}`;
export const newApiKey = () => `ak_test_${crypto.randomBytes(12).toString('base64url')}`;

export const fmt = (cents) => `$${(cents / 100).toFixed(2)}`;

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// In-process pub/sub that feeds the dashboards' live stream (SSE).
export const bus = new EventEmitter();
bus.setMaxListeners(100);
