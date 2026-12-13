import { createOpenAIHintGenerator } from '../live/openai-hint-client.mjs';
import { LiveBudgetGuard, readLiveBudgetConfig } from '../live/budget-guard.mjs';

export async function analyze({archive, ids, question, key, budgetPath, ledgerPath, model, includeTranscript=false, fetchImpl}) {
  if (!key) throw Error('openai_key_required');
  if (typeof question !== 'string' || !question.trim() || question.length > 1500) throw Error('invalid_question');
  const selected = new Set(ids);
  const meetings = archive.entries().filter(m=>selected.has(m.id));
  if (!meetings.length || meetings.length !== selected.size) throw Error('unknown_meeting');
  const budget = new LiveBudgetGuard({config:readLiveBudgetConfig(budgetPath),ledgerPath});
  model ||= budget.modelId;
  if (model !== budget.modelId) throw Error('pricing_unavailable');
  const quota = Math.floor(11300 / meetings.length);
  if (quota < 90) throw Error('scope_too_large');
  const sections = [];
  let shortened = 0;
  for (const [i,m] of meetings.entries()) {
    const d = await archive.getDetail(m.id,{full:includeTranscript});
    const body = ['['+(i+1)+'] '+m.title,m.start,m.client,m.project,d.summary,d.decisions,d.tasks,d.notes,includeTranscript ? d.transcript : ''].filter(Boolean).join('\n');
    if (body.length > quota) shortened++;
    sections.push(body.slice(0,quota));
  }
  const context = sections.join('\n\n');
  const instruction = question.trim() + '\nOdpowiedz po polsku na podstawie materiału. Cytuj numery spotkań [1], [2]. Wskaż braki, rozróżniaj decyzje, propozycje oraz zadania bez potwierdzenia wykonania.';
  const reservation = budget.reserve({meetingId:'calendar:'+meetings[0].id,context:context+'\n'+instruction,modelId:model});
  if (!reservation.ok) throw Error(reservation.code);
  let result, generate;
  try {
    generate = createOpenAIHintGenerator({apiKey:key,model,fetchImpl,timeoutMs:60000,returnUsage:true,maxOutputTokensCap:budget.maxOutputTokens});
    result = await generate({context, command:{instruction,profile:'extended',maxAnswerChars:9000,maxOutputTokens:budget.maxOutputTokens}});
    return {answer:result.text, shortened, sources:meetings.map(m=>({title:m.title,url:m.notionUrl}))};
  } finally { budget.settle({reservationId:reservation.reservationId,usage:result?.usage}); generate?.close(); }
}
