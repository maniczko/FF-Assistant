/**
 * Calendar Pre-Warm Delta-Sync Scheduler ($0.00) + Coach 1-Line Anchor before meetings.
 * Triggers T-5 min before upcoming Calendar meetings with unambiguous client resolution.
 */

export function createNotionPreWarmScheduler({
  notionService,
  leadMinutes = 5,
  coachAnchorProvider = null,
  now = () => Date.now()
} = {}) {
  const warmedMeetingKeys = new Map();
  let inFlight = null;

  async function checkUpcoming({ events = [], activeProfileId = '' } = {}) {
    if (!notionService || !Array.isArray(events) || events.length === 0) {
      return Object.freeze({ ok: true, triggered: false, reason: 'no_events', brief: null, coachAnchor: null });
    }
    const tNow = now();
    const leadMs = Math.max(1, Number(leadMinutes) || 5) * 60 * 1000;
    const candidate = events.find(ev => {
      if (!ev || !ev.startUtc) return false;
      const startMs = Date.parse(ev.startUtc);
      if (!Number.isFinite(startMs)) return false;
      const delta = startMs - tNow;
      return delta >= -60000 && delta <= leadMs;
    });

    if (!candidate) {
      return Object.freeze({ ok: true, triggered: false, reason: 'outside_lead_window', brief: null, coachAnchor: null });
    }

    const key = `${candidate.id || candidate.title || 'ev'}|${candidate.startUtc}`;
    if (warmedMeetingKeys.has(key)) {
      return Object.freeze({ ok: true, triggered: false, reason: 'already_warmed', ...warmedMeetingKeys.get(key) });
    }
    if (inFlight) {
      return inFlight;
    }

    inFlight = (async () => {
      try {
        const syncRes = await notionService.sync();
        if (!syncRes.ok) {
          return Object.freeze({
            ok: false,
            triggered: true,
            reason: syncRes.code || 'sync_failed',
            brief: null,
            coachAnchor: null
          });
        }
        const brief = await notionService.buildBrief({
          meetingTitle: String(candidate.title || ''),
          attendees: Array.isArray(candidate.attendees) ? candidate.attendees : [],
          queryText: String(candidate.title || '')
        });
        if (!brief || brief.needsClientPick || !brief.resolvedClient) {
          return Object.freeze({
            ok: true,
            triggered: true,
            reason: 'client_ambiguous_fail_closed',
            brief: null,
            coachAnchor: null
          });
        }

        let coachAnchor = null;
        if (typeof coachAnchorProvider === 'function') {
          const rawAnchor = coachAnchorProvider({ profileId: activeProfileId, client: brief.resolvedClient });
          if (rawAnchor && (!activeProfileId || !rawAnchor.profileId || rawAnchor.profileId === activeProfileId)) {
            coachAnchor = Object.freeze({
              client: brief.resolvedClient,
              profileId: activeProfileId || rawAnchor.profileId || null,
              text: String(rawAnchor.text || '').slice(0, 180)
            });
          }
        }

        const cached = Object.freeze({ brief, coachAnchor, resolvedClient: brief.resolvedClient, warmedAt: new Date(now()).toISOString() });
        warmedMeetingKeys.set(key, cached);
        return Object.freeze({ ok: true, triggered: true, reason: 'warmed', ...cached });
      } catch (err) {
        return Object.freeze({ ok: false, triggered: true, reason: String(err?.code || 'prewarm_failed'), brief: null, coachAnchor: null });
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return {
    checkUpcoming,
    clear: () => warmedMeetingKeys.clear()
  };
}
