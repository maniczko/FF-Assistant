/**
 * FF-113: IntentClassifier for closed turns (see turn-detector.mjs).
 *
 * Decides whether a turn needs a reaction from the user:
 *   intent    'question' | 'action' | 'none'
 *   addressee 'user' | 'other' | 'group' | 'unknown'
 *   trigger   'auto'  – prepare a hint without asking (clear request to the user),
 *             'offer' – show a discreet "Przygotować podpowiedź?" (FF-116), nothing is sent,
 *             'none'  – stay silent.
 * Defaults are cautious (LC-Q18/Q19): rhetorical questions, questions to someone
 * else, overlapping speech and unknown speakers never fire automatically.
 *
 * It classifies the utterance only. Reason codes describe the text, never the
 * person; no text is logged or kept. Local and $0 (no model call).
 */

const fold = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

// --- sentence handling -------------------------------------------------------
export function splitSentences(text) {
  const parts = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.?!…]+(?:[.?!…]+["'”’)]*|$)/gu) || [];
  return parts.map(s => s.trim()).filter(Boolean);
}

// Leading interrogatives. Matched on folded (no diacritics) lower-case text.
const PL_WH = /^(?:a\s+|i\s+|no\s+to\s+|to\s+)?(czy|kto|kogo|komu|kim|co|czego|czemu|czym|jak|jaki|jaka|jakie|jakiego|jakiej|jakim|jakich|kiedy|gdzie|dokad|skad|dlaczego|po co|ile|ilu|ktory|ktora|ktore|ktorego|ktorej|ktorym|ktorych|w jaki sposob|na kiedy|od kiedy|do kiedy|na ile)\b/;
const EN_WH_INV = /^(?:and\s+|so\s+|but\s+)?(?:(what|who|whom|whose|how|when|where|why|which)(\s+\w+)?\s+(is|are|was|were|do|does|did|can|could|would|will|should|shall|have|has|had|may|might|much|many|long|soon|often)\b|(what|who|where|how|when|why)'(s|re)\b)/;
const EN_YESNO = /^(?:and\s+|so\s+|but\s+)?(do|does|did|can|could|would|will|should|shall|is|are|was|were|have|has|had|may|might)\s+(you|we|i|they|it|he|she|this|that|there|anyone|anybody|someone|somebody|everyone)\b/;
const INDIRECT_Q = /\b(chcial(?:bym|abym)\s+(?:wiedziec|zapytac|dopytac)|zastanawiam sie,?\s+(?:czy|jak|kiedy|ile|co)|ciekawi mnie,?\s+(?:czy|jak|kiedy|ile|co)|pytanie (?:mam|brzmi|jest takie)|mam pytanie|i (?:was )?wonder(?:ing)? (?:if|whether|how|when|what)|i'?d like to (?:know|ask)|(?:the|my|our) question is|quick question)\b/;
// Subordinate clause openers that look like questions but are statements ("Kiedy skończymy, wyślę…").
// A wh-word followed by one word and a comma is a discourse marker: 'Co ciekawe,', 'Co więcej,', 'Jak widać,'.
const DISCOURSE_MARKER = /^(?:co|jak|kto)\s+\p{L}+,/u;
const STATEMENT_OPENERS = /^(co do\b|jak (?:juz )?(?:mowilem|mowilam|wspomnialem|wspomnialam|ustalilismy|wiadomo|widac|wspomniano)\b|jak tylko\b|kiedy tylko\b|gdzie indziej\b|what we (?:need|want|have|did)\b|what i (?:mean|meant|need|want)\b|how we (?:did|do)\b|as (?:i|we) said\b)/;

// Requests, PL/EN. Polite modals in 2nd person singular / plural.
const REQUEST_2SG = /\b(mozesz|moglbys|moglabys|dasz rade|dalbys rade|dalabys rade|zerkniesz|rzucisz okiem|wyslesz|przeslesz|przygotujesz|potwierdzisz|sprawdzisz|podeslesz|ogarniesz|bedziesz mogl|bedziesz mogla|could you|can you|would you(?: mind)?|will you)\b/;
const REQUEST_2PL = /\b(mozecie|moglibyscie|dacie rade|wyslecie|przeslecie|przygotujecie|potwierdzicie|sprawdzicie|can you all|could you all|can any of you)\b/;
const IMPERATIVE = /\b(prosze o|prosilbym o|prosilabym o|wyslij|przeslij|podeslij|przygotuj|potwierdz|sprawdz|daj (?:mi |nam )?znac|zrob|zajmij sie|dopilnuj|please (?:send|share|prepare|confirm|check|review|update|let)|send me|send us|let (?:me|us) know|make sure|get back to (?:me|us)|follow up)\b/;
// 'I need to check…' is the speaker's own task, not a request: 'need to' does not count.
const NEED_BY = /\b(potrzebuje(?:my)?|potrzebowal(?:bym|abym|ibysmy)|we need|i need)\b(?!\s+to\b).*\b(do|na|przed|by|before|until)\s+(jutra|dzis|dzisiaj|konca|poniedzialku|wtorku|srody|czwartku|piatku|soboty|niedzieli|tomorrow|today|eod|end of|monday|tuesday|wednesday|thursday|friday|\d)/;

// Not a request for help: small talk, meeting logistics, back-channel.
// A greeting in front ('Dzień dobry, możemy zaczynać?') does not change what the sentence is.
const SMALLTALK = /^(?:(?:dzien dobry|dobry wieczor|czesc|hej|witam|witajcie|hello|hi|good morning|good afternoon)[,!.]?\s+(?:\p{L}+,\s+)?)?(?:(?:a|i|no)\s+)?(jak sie (?:masz|macie|czujesz)|co slychac|jak (?:minal|tam) (?:weekend|urlop|dzien)|how are (?:you|things)|how(?:'s| is| was) (?:it going|your (?:day|weekend))|sorry,? (?:can|could) you repeat|(?:czy )?(?:slychac|widac) mnie|(?:czy )?(?:slyszycie|slyszysz|widzicie|widzisz) mnie|(?:czy )?(?:widzicie|widzisz) (?:moj|mój) ekran|(?:czy )?moge (?:udostepnic|pokazac|wspoldzielic) (?:ekran|prezentacje|slajdy)|can i share (?:my )?(?:screen|slides)|can (?:you|everyone) (?:hear|see) (?:me|my screen)|do you see my screen|is my (?:screen|audio) (?:ok|visible)|(?:jestescie|jestesmy)(?: (?:wszyscy|juz|juz wszyscy|w komplecie))?[?.!]*$|are we all here|(?:czy )?wszyscy (?:juz )?(?:sa|jestesmy|jestescie)|is everyone (?:here|in|on)|na czym (?:skonczylismy|stanelismy|bylismy)|gdzie (?:skonczylismy|bylismy)|where were we|mozemy zaczynac|can we start|zaczynamy)\b/u;
const BACKCHANNEL = /^(tak|nie|no|aha|okej|ok|jasne|serio|naprawde|prawda|right|really|yes|no|yeah|ok(?:ay)?|sure|got it|exactly|dokladnie|rozumiem|mhm|hmm)[.?!]*$/;
// Rhetorical / discourse questions.
const TAG_Q = /(,\s*|\s)(prawda|nie|no nie|tak|wiesz|wiecie|right|isn'?t it|aren'?t they|don'?t you think|you know|yeah|ok|okej|(?:is|are|was|were|do|does|did|have|has|had|can|could|will|would|should)n'?t (?:it|he|she|they|we|you|i|that|there))\s*\?\s*$/;
const RHETORICAL = /\b(kto by (?:\p{L}+ ){0,2}(?:pomysla|przypuszcza|spodziewa|uwierzy|zgadl|zgadla)\p{L}*|kto nie (?:lubi|chce|kocha)|who (?:doesn'?t|does not|wouldn'?t|would not) (?:love|like|want)|co tu duzo mowic|co ja (?:moge|mam) (?:powiedziec|zrobic)|czy to nie (?:jest )?(?:piekne|oczywiste|zabawne|swietne)|no bo jak inaczej|a jak myslisz,? co sie stalo|wiecie,? co|wiesz,? co|zgadnij(?:cie)?,? co|i co\?|who would have thought|what can (?:you|we|i) do|guess what|what could (?:possibly )?go wrong|who has (?:the )?time for|kto ma (?:na to|na takie rzeczy|teraz) czas|you know what|why not\?|dlaczego nie\?|czemu nie\?|what'?s not to like|isn'?t that (?:great|obvious|funny))/u;
const SELF_ANSWER_START = /^(to |ze |otoz|odpowiedz|bo |poniewaz|dlatego|prosta sprawa|prosto|po prostu|tak[,.]|nie[,.]|because|well[, ]|the answer|simple|simply|it'?s |it is |that'?s |yes[,.]|no[,.])/;

// Addressee
// 'zespół' / 'the team' are topics far more often than addressees, so they are not group markers.
const GROUP = /\b(ktos|ktokolwiek|czy ktos|wszyscy|kazdy z was|ktos z was|anyone|anybody|everyone|everybody|any of you|all of you|somebody|someone)\b/;
const SECOND_SG = /\b(mozesz|moglbys|moglabys|masz|wiesz|myslisz|sadzisz|uwazasz|zrobisz|wyslesz|przeslesz|potwierdzisz|sprawdzisz|dasz|bedziesz|chcesz|planujesz|twoim|twoja|twoje|twoj|ty|ciebie|tobie|cie)\b/;
// Bare 'was' is left out: it is also English 'was'. 'dla was', 'u was' … still count.
const SECOND_PL = /\b(mozecie|macie|wiecie|myslicie|sadzicie|uwazacie|zrobicie|wyslecie|chcecie|planujecie|wasz|wasza|wasze|wam|(?:dla|u|od|do|przez|z) was)\b/;
const EN_YOU = /\b(you|your|yours)\b/;

// FF-114: the speaker label is a hint, not proof.
// Fireflies' placeholder labels for speakers it could not identify.
const GENERIC_LABEL = /^(?:speaker|mowca|uczestnik|participant|unknown|nieznany|guest|gosc)\s*[-_#]?\s*\d*$/;
// A question someone else asked, passed on ("Szef zapytał, czy zdążycie…"): who must answer is not clear.
const REPORTED_Q = /\b(?:zapytal|zapytala|spytal|spytala|pytal|pytala|pyta|pytaja|asked|asks|was asking|is asking|wants to know|chce wiedziec|chca wiedziec)\b(?:\s+\p{L}+){0,3}\s*[:,]?\s*["„“]?\s*(?:czy|whether|if|co|kiedy|jak|ile|what|when|how)\b/u;

// 'No i co teraz? Teraz czekamy…' – the next sentence opens with a content word of the question: the speaker answers it.
function echoesQuestion(question, next) {
  const first = next.match(/^[\p{L}]+/u)?.[0];
  if (!first || first.length < 4) return false;
  return (question.match(/[\p{L}]+/gu) || []).includes(first);
}

function firstName(label) {
  return fold(label).replace(/[^\p{L}\s-]/gu, ' ').trim().split(/\s+/)[0] || '';
}

function vocativeNames(sentence) {
  const f = fold(sentence).trim();
  const names = [];
  const lead = f.match(/^(?:a\s+|i\s+|no\s+)?([\p{L}-]{2,})\s*,/u);
  if (lead) names.push(lead[1]);
  const tail = f.match(/,\s*([\p{L}-]{2,})\s*[?.!]*$/u);
  if (tail) names.push(tail[1]);
  for (const mid of f.matchAll(/,\s*([\p{L}-]{2,})\s*,/gu)) names.push(mid[1]);
  const pyt = f.match(/\b(?:pytanie do|question for|pytam|asking)\s+([\p{L}-]{2,})/u);
  if (pyt) names.push(pyt[1]);
  return names;
}

// Polish vocatives: "Marek" -> "Marku", "Iwo" -> "Iwo", "Anna" -> "Anno", "Kasia" -> "Kasiu".
function nameForms(name) {
  const n = fold(name);
  if (!n) return [];
  const forms = new Set([n]);
  // vocative and genitive ('pytanie do Marka', 'do Anny')
  if (n.endsWith('ek')) { forms.add(n.slice(0, -2) + 'ku'); forms.add(n.slice(0, -2) + 'ka'); }
  if (/[^aeiouy]$/.test(n)) { forms.add(n + 'u'); forms.add(n + 'ie'); forms.add(n + 'a'); }
  if (n.endsWith('a')) { for (const e of ['o', 'u', 'y', 'i']) forms.add(n.slice(0, -1) + e); }
  return [...forms];
}

/**
 * @param {{text:string,speakerLabel:string|null,speakerKnown?:boolean,isSelf?:boolean,overlap?:boolean,endsAs?:string,closedBy?:string}} turn
 * @param {{ selfNames?: string[], participants?: string[], previousSpeakerIsSelf?: boolean }} [ctx]
 *   selfNames: how others address the user (first name, nickname); participants: all speaker labels in the meeting;
 *   previousSpeakerIsSelf: the turn just before this one was the user's (a 2nd-person reply is then most likely to them).
 *   rosterDeclared: participants come from the meeting's declared list, not only from labels seen so far
 *   (default: true when participants are given). FF-114: without it a "1:1" may just be a third person who has not spoken.
 * @returns frozen { intent, addressee, trigger, confidence, reasons, addresseeBasis, uncertain, uncertainty }
 */
export function classifyTurn(turn, { selfNames = [], participants = [], previousSpeakerIsSelf = false, rosterDeclared } = {}) {
  const reasons = [];
  const uncertainty = [];
  // addresseeBasis: how the addressee was found — 'explicit' (a name or a group marker in the
  // text), 'inferred' (only from speaker labels / turn order), 'none' (not found).
  let addresseeBasis = 'none';
  const result = (intent, addressee, trigger, confidence) => Object.freeze({
    intent, addressee, trigger, confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
    reasons: Object.freeze(reasons.slice()),
    addresseeBasis,
    uncertain: uncertainty.length > 0,
    uncertainty: Object.freeze(uncertainty.slice())
  });
  if (!turn || typeof turn.text !== 'string') return result('none', 'unknown', 'none', 0);
  if (turn.isSelf) { reasons.push('own_speech'); return result('none', 'unknown', 'none', 1); }

  const text = turn.text.trim();
  const sentences = splitSentences(text);
  const folded = sentences.map(fold);
  const words = fold(text).match(/[\p{L}\p{N}']+/gu) || [];
  if (!words.length) { reasons.push('empty'); return result('none', 'unknown', 'none', 1); }
  if (BACKCHANNEL.test(fold(text).trim())) { reasons.push('backchannel'); return result('none', 'unknown', 'none', 0.9); }
  if (folded.every(s => SMALLTALK.test(s) || BACKCHANNEL.test(s))) { reasons.push('smalltalk_or_logistics'); return result('none', 'unknown', 'none', 0.85); }

  // Find question and request sentences.
  let questionIdx = -1, requestIdx = -1, rhetorical = 0, sawQuestion = false;
  for (let i = 0; i < folded.length; i++) {
    const s = folded[i];
    const raw = sentences[i];
    if (SMALLTALK.test(s)) continue;
    const marked = /\?\s*["'”’)]*$/.test(raw);
    const statementOpener = STATEMENT_OPENERS.test(s) || (!marked && (DISCOURSE_MARKER.test(s) || /^(kiedy|gdy|jak|gdzie|when|where|if|jesli|jezeli)\b[^,]*,/.test(s)));
    const wh = PL_WH.test(s) || EN_WH_INV.test(s) || EN_YESNO.test(s);
    const isQuestion = !statementOpener && (marked || wh || INDIRECT_Q.test(s));
    const isRequest = REQUEST_2SG.test(s) || REQUEST_2PL.test(s) || IMPERATIVE.test(s) || NEED_BY.test(s);
    if (isQuestion) {
      sawQuestion = true;
      const next = folded[i + 1];
      const tag = marked && TAG_Q.test(s) && !wh && !REQUEST_2SG.test(s);
      const fixed = RHETORICAL.test(s);
      const selfAnswered = next !== undefined && !isRequest && (SELF_ANSWER_START.test(next) || echoesQuestion(s, next));
      if (tag || fixed || selfAnswered) {
        rhetorical++;
        reasons.push(tag ? 'tag_question' : fixed ? 'rhetorical_phrase' : 'self_answered');
        continue;
      }
      questionIdx = i;
      if (marked) reasons.push('question_mark'); else reasons.push(INDIRECT_Q.test(s) ? 'indirect_question' : 'interrogative_no_mark');
    }
    if (isRequest && !isQuestion) { requestIdx = i; reasons.push('request'); }
    else if (isRequest && isQuestion) { reasons.push('request'); }
  }

  const focusIdx = Math.max(questionIdx, requestIdx);
  if (focusIdx < 0) {
    if (sawQuestion && rhetorical) return result('none', 'unknown', 'none', 0.75);
    reasons.push('no_request');
    return result('none', 'unknown', 'none', 0.8);
  }
  const intent = questionIdx >= 0 && questionIdx >= requestIdx ? 'question' : 'action';

  // Addressee: vocative names first, then group / 2nd-person markers in the focus sentence.
  const focus = folded[focusIdx];
  const selfForms = new Set(selfNames.flatMap(nameForms));
  const others = participants.filter(p => p && p !== turn.speakerLabel)
    .map(firstName).filter(n => n && !selfForms.has(n));
  const otherForms = new Set(others.flatMap(nameForms));
  let addressee = 'unknown';
  const voc = [...vocativeNames(sentences[focusIdx]), ...(focusIdx > 0 ? vocativeNames(sentences[0]) : [])];
  const namesUser = voc.some(n => selfForms.has(n));
  const namesOther = voc.some(n => otherForms.has(n));
  if (namesUser && namesOther) { addressee = 'group'; addresseeBasis = 'explicit'; reasons.push('named_user_and_other'); uncertainty.push('conflicting_names'); }
  else if (namesUser) { addressee = 'user'; addresseeBasis = 'explicit'; reasons.push('named_user'); }
  else if (namesOther) { addressee = 'other'; addresseeBasis = 'explicit'; reasons.push('named_other'); }
  else if (GROUP.test(focus) || REQUEST_2PL.test(focus) || SECOND_PL.test(focus)) { addressee = 'group'; addresseeBasis = 'explicit'; reasons.push('group_address'); }
  else if (SECOND_SG.test(focus) || EN_YOU.test(focus)) { reasons.push('second_person'); }

  const listeners = new Set(participants.filter(Boolean)).size; // includes the user
  const oneToOne = listeners > 0 && listeners <= 2;
  const declared = rosterDeclared ?? participants.length > 0;
  if (addressee === 'unknown' && oneToOne) {
    addressee = 'user'; addresseeBasis = 'inferred'; reasons.push('one_to_one');
    // Only two speaker labels seen so far, but nobody said who is in the meeting: a third
    // person may simply not have spoken yet.
    if (!declared) uncertainty.push('roster_unknown');
  } else if (addressee === 'unknown' && previousSpeakerIsSelf && reasons.includes('second_person')) {
    addressee = 'user'; addresseeBasis = 'inferred'; reasons.push('follows_user_turn');
    // In a group the only evidence is that the user spoke last; the labels may be wrong.
    uncertainty.push('turn_order_only');
  }
  if (addressee === 'unknown') uncertainty.push('addressee_unknown');

  // FF-114: the speaker label is only a hint.
  const label = fold(turn.speakerLabel || '').trim();
  const labelLooksLikeUser = Boolean(label) && selfForms.has(firstName(turn.speakerLabel));
  if (labelLooksLikeUser) uncertainty.push('label_resembles_user');   // e.g. 'Iwo (telefon)': probably the user on a 2nd device
  if (label && GENERIC_LABEL.test(label)) uncertainty.push('generic_speaker_label');
  if (REPORTED_Q.test(focus)) uncertainty.push('reported_question');

  let confidence = 0.55;
  if (reasons.includes('question_mark')) confidence += 0.2;
  if (reasons.includes('request')) confidence += 0.1;
  if (addressee === 'user') confidence += 0.15;
  if (focusIdx === folded.length - 1) confidence += 0.05; else reasons.push('not_at_turn_end');

  let trigger;
  if (addressee === 'other') trigger = 'none';
  else if (addressee === 'user') trigger = 'auto';
  else trigger = 'offer';

  // Cautious downgrades.
  if (turn.overlap) { reasons.push('overlap'); confidence -= 0.3; if (trigger === 'auto') trigger = 'offer'; }
  if (turn.speakerKnown === false || turn.speakerLabel == null) { reasons.push('speaker_unknown'); confidence -= 0.2; if (trigger === 'auto') trigger = 'offer'; }
  if (turn.endsAs === 'incomplete') { reasons.push('turn_incomplete'); confidence -= 0.15; if (trigger === 'auto') trigger = 'offer'; }
  if (turn.closedBy === 'max_length') { reasons.push('long_monologue'); if (trigger === 'auto') trigger = 'offer'; }
  if (turn.overlap) uncertainty.push('overlap');
  if (turn.speakerKnown === false || turn.speakerLabel == null) uncertainty.push('speaker_unknown');

  // FF-114: when the addressee is uncertain there is no automatic hint, at most an offer.
  // A label that looks like the user is most likely the user's own speech: stay silent.
  if (uncertainty.length) {
    confidence -= 0.1;
    if (uncertainty.includes('label_resembles_user')) trigger = 'none';
    else if (trigger === 'auto') trigger = 'offer';
  }

  return result(intent, addressee, trigger, confidence);
}
