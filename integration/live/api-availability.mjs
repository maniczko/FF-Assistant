/**
 * FF-134: what to do when an AI provider is not available.
 *   permanent  the account or key cannot work now (key rejected, no key, no credit left): automatic
 *              suggestions with AI stop for good, nothing is retried in the background, and the user is
 *              offered the local workflow (keyword suggestions without AI, manual hint after a fix).
 *   transient  rate limit, timeout or outage: automatic suggestions pause until the user resumes.
 * A 429 is a rate limit unless the body says the credit is gone (OpenAI: insufficient_quota).
 */
export const PERMANENT_AI_CODES = Object.freeze(['ai_unauthorized', 'ai_quota_exhausted', 'openai_key_required']);
export const TRANSIENT_AI_CODES = Object.freeze(['ai_rate_limited', 'ai_timeout', 'ai_unavailable']);
export const isPermanentAiFailure = code => PERMANENT_AI_CODES.includes(code);

const QUOTA_RE = /insufficient_quota|billing_hard_limit|quota_exceeded/i;

// Reads at most the first 4 KiB of the error body; never throws, never returns body text.
export async function rateLimitErrorCode(response) {
  try {
    const body = typeof response?.text === 'function' ? String(await response.text()).slice(0, 4096) : '';
    if (QUOTA_RE.test(body)) return 'openai_quota_exhausted';
  } catch { /* the status alone decides */ }
  return 'openai_rate_limited';
}

export const isQuotaErrorCode = code => QUOTA_RE.test(String(code || ''));

// openai_* (thrown by the clients) -> ai_* (shown to the user).
export function toAiErrorCode(message, fallback = 'ai_unavailable') {
  switch (message) {
    case 'openai_unauthorized': return 'ai_unauthorized';
    case 'openai_quota_exhausted': return 'ai_quota_exhausted';
    case 'openai_rate_limited': return 'ai_rate_limited';
    case 'openai_timeout': return 'ai_timeout';
    default: return fallback;
  }
}
