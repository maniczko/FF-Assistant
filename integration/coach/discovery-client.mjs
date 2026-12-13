/**
 * FF-231: Read-only Executive Communication Coach environment discovery client.
 * Never logs API keys, raw Fireflies audio URLs, or transcript text.
 */

const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const FIREFLIES_GRAPHQL_URL = 'https://api.fireflies.ai/graphql';

function stripSecrets(text) {
  return String(text ?? '')
    .replace(/sk-(?:proj|live|svcacct)-[A-Za-z0-9_-]{8,}/gi, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .slice(0, 240);
}

export async function probeOpenAiModels({
  apiKey,
  fetchImpl = globalThis.fetch,
  targetModels = ['gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-5.4-mini', 'gpt-transcribe'],
  timeoutMs = 10000
} = {}) {
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    return { ok: false, status: 0, errorCode: 'openai_key_missing', availableTargetModels: {}, totalModels: 0 };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(OPENAI_MODELS_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      signal: controller.signal
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        errorCode: res.status === 401 ? 'openai_unauthorized' : `openai_http_${res.status}`,
        availableTargetModels: {},
        totalModels: 0
      };
    }
    const body = await res.json();
    const ids = new Set((body?.data || []).map(item => String(item?.id || '').trim()).filter(Boolean));
    const availableTargetModels = {};
    for (const model of targetModels) {
      availableTargetModels[model] = ids.has(model);
    }
    const audioCapableCandidates = [...ids]
      .filter(id => /astra|audio|transcribe|realtime/i.test(id))
      .slice(0, 20);

    return {
      ok: true,
      status: res.status,
      errorCode: null,
      totalModels: ids.size,
      availableTargetModels,
      audioCapableCandidates
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorCode: err?.name === 'AbortError' ? 'openai_timeout' : 'openai_network_error',
      detail: stripSecrets(err?.message),
      availableTargetModels: {},
      totalModels: 0
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeFirefliesCapabilities({
  apiKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000
} = {}) {
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    return { ok: false, status: 0, errorCode: 'fireflies_key_missing', isProAudioAvailable: false };
  }
  const query = `
    query CoachDiscovery {
      user {
        user_id
        is_admin
        num_transcripts
      }
      transcripts(limit: 3) {
        id
        duration
        audio_url
        sentences {
          index
        }
      }
    }
  `;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(FIREFLIES_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify({ query }),
      signal: controller.signal
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        errorCode: res.status === 401 ? 'fireflies_unauthorized' : `fireflies_http_${res.status}`,
        isProAudioAvailable: false
      };
    }
    const payload = await res.json();
    if (Array.isArray(payload?.errors) && payload.errors.length && !payload?.data) {
      return {
        ok: false,
        status: 200,
        errorCode: 'fireflies_graphql_error',
        isProAudioAvailable: false
      };
    }
    const user = payload?.data?.user || null;
    const transcripts = Array.isArray(payload?.data?.transcripts) ? payload.data.transcripts : [];
    const transcriptsWithAudioUrl = transcripts.filter(t => typeof t?.audio_url === 'string' && t.audio_url.startsWith('https://')).length;
    const transcriptsWithSentences = transcripts.filter(t => Array.isArray(t?.sentences) && t.sentences.length > 0).length;

    return {
      ok: Boolean(user),
      status: res.status,
      errorCode: null,
      isAdmin: Boolean(user?.is_admin),
      numTranscripts: Number(user?.num_transcripts ?? 0),
      sampledTranscriptCount: transcripts.length,
      transcriptsWithAudioUrl,
      transcriptsWithSentences,
      isProAudioAvailable: transcriptsWithAudioUrl > 0 || transcripts.length === 0 && Boolean(user)
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorCode: err?.name === 'AbortError' ? 'fireflies_timeout' : 'fireflies_network_error',
      detail: stripSecrets(err?.message),
      isProAudioAvailable: false
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runCoachDiscovery({
  openAiKey = '',
  firefliesKey = '',
  fetchImpl = globalThis.fetch,
  targetModels = undefined
} = {}) {
  const [openai, fireflies] = await Promise.all([
    probeOpenAiModels({ apiKey: openAiKey, fetchImpl, targetModels }),
    probeFirefliesCapabilities({ apiKey: firefliesKey, fetchImpl })
  ]);

  const astraReady = Boolean(openai.ok && openai.availableTargetModels?.['gpt-6.3-astra']);
  const terraReady = Boolean(openai.ok && openai.availableTargetModels?.['gpt-6.1-terra']);
  const firefliesReady = Boolean(fireflies.ok && fireflies.transcriptsWithSentences > 0);

  return {
    checkedAtUtc: new Date().toISOString(),
    openai,
    fireflies,
    readiness: {
      astraAudioAvailable: astraReady,
      terraTextAvailable: terraReady,
      firefliesTranscriptsReady: firefliesReady,
      recommendedPrimaryMode: astraReady ? 'hybrid_astra_plus_dsp' : (terraReady ? 'text_plus_dsp_fallback' : 'offline_dsp_only')
    }
  };
}
