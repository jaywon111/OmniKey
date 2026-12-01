const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

export async function redisCmd(...parts) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    throw new Error('Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN');
  }
  const encoded = parts.map((p) => encodeURIComponent(String(p))).join('/');
  const res = await fetch(`${REDIS_URL}/${encoded}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(`Upstash Redis error: ${data.error || res.status}`);
  }
  return data.result;
}
