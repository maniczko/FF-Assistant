import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePraatTextGrid,
  estimatePolishSyllablesFromText,
  computeLocalArticulationRate,
  evaluatePolishStressPlacement,
  evaluateMfaFeasibilityDecision
} from '../coach/mfa-alignment-spike.mjs';

const SAMPLE_TEXTGRID = `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3.2
tiers? <exists>
size = 2
item []:
    item [1]:
        class = "IntervalTier"
        name = "words"
        xmin = 0
        xmax = 3.2
        intervals: size = 5
        intervals [1]:
            xmin = 0.0
            xmax = 0.2
            text = ""
        intervals [2]:
            xmin = 0.2
            xmax = 0.8
            text = "spotkanie"
        intervals [3]:
            xmin = 0.8
            xmax = 1.6
            text = "sp"
        intervals [4]:
            xmin = 1.6
            xmax = 2.3
            text = "matematyka"
        intervals [5]:
            xmin = 2.3
            xmax = 3.2
            text = "sp"
    item [2]:
        class = "IntervalTier"
        name = "phones"
        xmin = 0
        xmax = 3.2
        intervals: size = 20
        intervals [1]:
            xmin = 0.0
            xmax = 0.2
            text = ""
        intervals [2]:
            xmin = 0.2
            xmax = 0.27
            text = "s"
        intervals [3]:
            xmin = 0.27
            xmax = 0.34
            text = "p"
        intervals [4]:
            xmin = 0.34
            xmax = 0.43
            text = "ɔ"
        intervals [5]:
            xmin = 0.43
            xmax = 0.50
            text = "t"
        intervals [6]:
            xmin = 0.50
            xmax = 0.56
            text = "k"
        intervals [7]:
            xmin = 0.56
            xmax = 0.65
            text = "a"
        intervals [8]:
            xmin = 0.65
            xmax = 0.72
            text = "ɲ"
        intervals [9]:
            xmin = 0.72
            xmax = 0.80
            text = "ɛ"
        intervals [10]:
            xmin = 0.8
            xmax = 1.6
            text = "sp"
        intervals [11]:
            xmin = 1.6
            xmax = 1.67
            text = "m"
        intervals [12]:
            xmin = 1.67
            xmax = 1.75
            text = "a"
        intervals [13]:
            xmin = 1.75
            xmax = 1.81
            text = "t"
        intervals [14]:
            xmin = 1.81
            xmax = 1.89
            text = "ɛ"
        intervals [15]:
            xmin = 1.89
            xmax = 1.95
            text = "m"
        intervals [16]:
            xmin = 1.95
            xmax = 2.04
            text = "a"
        intervals [17]:
            xmin = 2.04
            xmax = 2.11
            text = "t"
        intervals [18]:
            xmin = 2.11
            xmax = 2.17
            text = "ɨ"
        intervals [19]:
            xmin = 2.17
            xmax = 2.23
            text = "k"
        intervals [20]:
            xmin = 2.23
            xmax = 2.30
            text = "a"
`;

test('FF-275: parses Praat TextGrid words/phones and excludes pause intervals from local articulation rate', () => {
  const tg = parsePraatTextGrid(SAMPLE_TEXTGRID);
  assert.equal(tg.tiers.length, 2);
  assert.equal(tg.words.length, 5);
  assert.equal(tg.phones.length, 20);

  const rate = computeLocalArticulationRate({ words: tg.words, phones: tg.phones, pauseThresholdMs: 250 });
  assert.equal(rate.windows.length, 2);
  assert.equal(rate.windows[0].text, 'spotkanie');
  assert.equal(rate.windows[0].syllableCount, 3);
  assert.equal(rate.windows[0].phoneCount, 8);
  assert.equal(rate.windows[0].syllablesPerSec, 5); // 3 syllables / 0.6s active speech
  assert.equal(rate.windows[1].text, 'matematyka');
  assert.equal(rate.windows[1].syllableCount, 5); // ma-te-ma-ty-ka
  assert.ok(rate.speechTimeSec < 1.5, 'Pauses must not inflate active speech duration');
});

test('FF-275: estimates Polish syllables with palatalization awareness and checks paroxytonic vs -yka stress', () => {
  assert.equal(estimatePolishSyllablesFromText('spotkanie'), 3); // spo-tka-nie (not 4)
  assert.equal(estimatePolishSyllablesFromText('decyzja'), 3);   // de-cyz-ja
  assert.equal(estimatePolishSyllablesFromText('matematyka'), 5);

  const tg = parsePraatTextGrid(SAMPLE_TEXTGRID);
  const spotkanie = tg.words[1];
  const matematyka = tg.words[3];

  // Fails closed when acoustic contour is omitted
  const noAcoustics = evaluatePolishStressPlacement(spotkanie, tg.phones, []);
  assert.equal(noAcoustics.status, 'unobserved_acoustics');
  assert.equal(noAcoustics.expectedIndexFromStart, 1); // spo-[tka]-nie

  // Acoustic peak on penultimate syllable matches standard Polish paroxytonic stress
  const matched = evaluatePolishStressPlacement(spotkanie, tg.phones, [
    { f0ZScore: -0.2, energyZScore: 0.0, durationZScore: 0.0 },
    { f0ZScore: 1.4, energyZScore: 1.1, durationZScore: 0.8 },
    { f0ZScore: -0.5, energyZScore: -0.3, durationZScore: 0.2 }
  ]);
  assert.equal(matched.status, 'evaluated');
  assert.equal(matched.stressMatched, true);

  // Exception: ma-te-[ma]-ty-ka (5 syllables -> 3rd from end = idx 2)
  const ex = evaluatePolishStressPlacement(matematyka, tg.phones, [
    { f0ZScore: -0.4, energyZScore: -0.2, durationZScore: 0.0 },
    { f0ZScore: -0.1, energyZScore: 0.0, durationZScore: 0.0 },
    { f0ZScore: 1.6, energyZScore: 1.2, durationZScore: 1.0 },
    { f0ZScore: 0.0, energyZScore: 0.0, durationZScore: 0.0 },
    { f0ZScore: -0.6, energyZScore: -0.5, durationZScore: 0.1 }
  ]);
  assert.equal(ex.expectedIndexFromEnd, 3);
  assert.equal(ex.stressMatched, true);
});

test('FF-275: TextGrid parser rejects empty/malformed bounds and feasibility gate stays closed without T-05 corpus', () => {
  assert.throws(() => parsePraatTextGrid(''), /invalid_textgrid_empty/);
  assert.throws(() => parsePraatTextGrid(`item [1]:\nname = "words"\nintervals [1]:\nxmin = 2.0\nxmax = 1.0\ntext = "a"`), /invalid_textgrid_interval_bounds/);

  const localHostDecision = evaluateMfaFeasibilityDecision({
    hasMfaBinary: false,
    hasPolishAcousticModel: false,
    hasPolishDictionary: false
  });
  assert.equal(localHostDecision.bundleInDesktopP0Installer, false);
  assert.equal(localHostDecision.readyForProduction, false);
  assert.equal(localHostDecision.decision, 'HOLD_PENDING_HOST_AND_CORPUS_T05');

  const postCorpusGo = evaluateMfaFeasibilityDecision({
    hasMfaBinary: true,
    hasPolishAcousticModel: true,
    hasPolishDictionary: true,
    corpusValidationMedianBoundaryMs: 18.5,
    trainerAgreementRate: 0.91
  });
  assert.equal(postCorpusGo.readyForProduction, true);
  assert.equal(postCorpusGo.decision, 'GO_OPTIONAL_MODULE');

  // Negative checks: empty syllable objects cannot evaluate acoustic stress, and hostReady=false blocks GO
  const tg = parsePraatTextGrid(SAMPLE_TEXTGRID);
  const emptyObjs = evaluatePolishStressPlacement(tg.words[1], tg.phones, [{}, {}, {}]);
  assert.equal(emptyObjs.status, 'unobserved_acoustics');
  assert.equal(emptyObjs.confidence, 'textgrid_only');
  assert.equal(emptyObjs.stressMatched, null);

  const missingHostGate = evaluateMfaFeasibilityDecision({
    hasMfaBinary: false,
    hasPolishAcousticModel: false,
    hasPolishDictionary: false,
    corpusValidationMedianBoundaryMs: 18.5,
    trainerAgreementRate: 0.91
  });
  assert.equal(missingHostGate.hostReady, false);
  assert.equal(missingHostGate.readyForProduction, false);
  assert.equal(missingHostGate.decision, 'HOLD_PENDING_HOST_AND_CORPUS_T05');
});
