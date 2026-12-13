/**
 * FF-237 / REQ-VC24: Pure-Node Fireflies Drive PDF Text Extractor (zlib FlateDecode + BT/ET)
 * and Fireflies Pro GraphQL sentence matching/enrichment.
 */
import zlib from 'node:zlib';

function unescapePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] || '')) { oct += raw[++i]; }
      if (/[0-7]/.test(raw[i + 1] || '')) { oct += raw[++i]; }
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodeHexPdfString(hexBody) {
  const clean = hexBody.replace(/\s+/g, '');
  if (!clean) return '';
  const buf = Buffer.from(clean.length % 2 === 1 ? `${clean}0` : clean, 'hex');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    }
    return out;
  }
  return buf.toString('utf8');
}

function extractTextOperators(contentStr) {
  const lines = [];
  const btBlocks = [...contentStr.matchAll(/BT\b([\s\S]*?)ET\b/g)];
  const targets = btBlocks.length ? btBlocks.map(m => m[1]) : [contentStr];

  for (const blk of targets) {
    const tokens = [];
    // Extract literal strings (...) Tj or TJ arrays [...] TJ or hex strings <...> Tj
    const litRegex = /\((?:\\.|[^\\()])*\)(?=\s*(?:Tj|'|"))|\[(?:[^\]]*)\](?=\s*TJ)|<([0-9A-Fa-f\s]+)>(?=\s*Tj)/g;
    let m;
    while ((m = litRegex.exec(blk)) !== null) {
      const full = m[0];
      if (full.startsWith('<')) {
        tokens.push(decodeHexPdfString(m[1]));
      } else if (full.startsWith('(')) {
        tokens.push(unescapePdfLiteral(full.slice(1, -1)));
      } else if (full.startsWith('[')) {
        let joined = '';
        const inner = [...full.matchAll(/\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>/g)];
        for (const sub of inner) {
          if (sub[0].startsWith('(')) joined += unescapePdfLiteral(sub[0].slice(1, -1));
          else if (sub[1]) joined += decodeHexPdfString(sub[1]);
        }
        tokens.push(joined);
      }
    }
    if (tokens.length) lines.push(tokens.join(' '));
  }
  return lines.join('\n');
}

export function extractTextFromPdfBuffer(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || !pdfBuffer.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
    throw Error('invalid_pdf_header');
  }
  const latin = pdfBuffer.toString('latin1');
  const extractedParts = [];

  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    const rawStart = match.index + match[0].indexOf(match[1]);
    const rawLen = match[1].length;
    // Strip trailing EOL before endstream
    let sliceEnd = rawStart + rawLen;
    if (pdfBuffer[sliceEnd - 1] === 0x0a) sliceEnd -= 1;
    if (pdfBuffer[sliceEnd - 1] === 0x0d) sliceEnd -= 1;
    const rawBytes = pdfBuffer.subarray(rawStart, Math.max(rawStart, sliceEnd));

    let decodedStr = null;
    try {
      decodedStr = zlib.inflateSync(rawBytes).toString('utf8');
    } catch {
      try {
        decodedStr = zlib.inflateRawSync(rawBytes).toString('utf8');
      } catch {
        decodedStr = rawBytes.toString('utf8');
      }
    }

    if (decodedStr && (decodedStr.includes('Tj') || decodedStr.includes('TJ') || decodedStr.includes('BT'))) {
      const parsed = extractTextOperators(decodedStr);
      if (parsed.trim()) extractedParts.push(parsed.trim());
    }
  }

  return extractedParts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function parseFirefliesPdfTranscript(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const turns = [];
  let currentSpeaker = null;
  let currentTime = null;

  for (const line of lines) {
    // Pattern 1: "Iwo 01:12: Text..." or "Speaker Name [00:01:12]: Text..."
    const inlineMatch = /^([A-Za-zÀ-ÖØ-öø-ÿĄĆĘŁŃÓŚŹŻąćęłńóśźż0-9._ -]{1,40}?)\s*(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?)\s*[:·-]?\s+(.+)$/.exec(line);
    if (inlineMatch) {
      turns.push({
        speaker: inlineMatch[1].trim(),
        timestamp: inlineMatch[2],
        text: inlineMatch[3].trim()
      });
      currentSpeaker = null;
      currentTime = null;
      continue;
    }

    // Pattern 2: Header line "Iwo 00:45" followed by text line
    const hdrMatch = /^([A-Za-zÀ-ÖØ-öø-ÿĄĆĘŁŃÓŚŹŻąćęłńóśźż0-9._ -]{1,40}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(line);
    if (hdrMatch) {
      currentSpeaker = hdrMatch[1].trim();
      currentTime = hdrMatch[2];
      continue;
    }

    if (currentSpeaker && currentTime) {
      turns.push({ speaker: currentSpeaker, timestamp: currentTime, text: line });
      currentSpeaker = null;
      currentTime = null;
    }
  }

  return {
    turns,
    plainText: turns.map(t => `${t.speaker} ${t.timestamp}: ${t.text}`).join('\n') || lines.join('\n')
  };
}

export function matchAndEnrichWithFirefliesSentences({
  pdfParsed,
  graphqlSentences = []
} = {}) {
  if (Array.isArray(graphqlSentences) && graphqlSentences.length > 0) {
    const enrichedTurns = graphqlSentences.map(s => ({
      index: s.index ?? 0,
      speaker: s.speaker_name || s.speaker || 'Speaker',
      startMs: Math.round(Number(s.start_time ?? 0) * 1000),
      endMs: Math.round(Number(s.end_time ?? 0) * 1000),
      text: String(s.text || '').trim()
    })).filter(t => t.text);

    return {
      source: 'fireflies_graphql_enriched',
      turns: enrichedTurns,
      plainText: enrichedTurns.map(t => {
        const sec = Math.floor(t.startMs / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        return `${t.speaker} ${mm}:${ss}: ${t.text}`;
      }).join('\n')
    };
  }

  return {
    source: 'pdf_extracted',
    turns: pdfParsed?.turns || [],
    plainText: pdfParsed?.plainText || ''
  };
}

export function buildTestPdfBuffer(lines = []) {
  const commands = lines.map((line, idx) => {
    const y = 760 - idx * 20;
    const utf16BeHex = Buffer.from(`\ufeff${line}`, 'utf16le').swap16().toString('hex');
    return `BT /F1 12 Tf 40 ${y} Td <${utf16BeHex}> Tj ET`;
  }).join('\n');
  const compressed = zlib.deflateSync(Buffer.from(commands, 'utf8'));
  const hdr = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1');
  const tail = Buffer.from(`\nendstream\nendobj\n%%EOF\n`, 'latin1');
  return Buffer.concat([hdr, compressed, tail]);
}
