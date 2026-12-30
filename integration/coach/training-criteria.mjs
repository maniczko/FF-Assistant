/** Evaluate only explicit numerical criteria; unavailable evidence never passes. */
const METRICS = new Set(['hedgingPer100Words','blufLatencySec','hnrDb','fadePct','durationSec', 'paceWpm', 'pauseCount600ms', 'endingFadeCount', 'integratedLufs', 'rhetoricalPauseRatioPct']);
const OPERATORS = new Set(['min', 'max']);

export function evaluateTrainingCriteria(criteria, measurements) {
  if (!Array.isArray(criteria) || criteria.length === 0) {
    return { status: 'not_evaluated', checks: [], reason: 'criteria_missing' };
  }
  const checks = criteria.map(rule => {
    if (!METRICS.has(rule?.metric) || !OPERATORS.has(rule?.operator)
      || typeof rule?.value !== 'number' || !Number.isFinite(rule.value)) {
      return { status: 'not_evaluated', reason: 'unsupported_criterion' };
    }
    const observed = measurements?.[rule.metric];
    const allowNegative = rule.metric === 'integratedLufs';
    if (typeof observed !== 'number' || !Number.isFinite(observed) || (!allowNegative && observed < 0)) {
      return { metric: rule.metric, status: 'not_evaluated', reason: 'measurement_missing' };
    }
    const ok = rule.operator === 'min' ? observed >= rule.value : observed <= rule.value;
    return { metric: rule.metric, operator: rule.operator, threshold: rule.value, observed, status: ok ? 'passed' : 'failed' };
  });
  const status = checks.some(c => c.status === 'failed') ? 'failed'
    : checks.some(c => c.status === 'not_evaluated') ? 'not_evaluated' : 'passed';
  return { status, checks };
}
