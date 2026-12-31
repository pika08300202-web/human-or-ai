// Vercel Serverless Function: /api/chat
// Supports Google Gemini Interactions API (GEMINI_API_KEY) and OpenRouter (OPENROUTER_API_KEY).
// Zero npm dependencies.

const REGION_PROFILES = {
  hk: {
    name: 'Hong Kong',
    humanStyle:
      'Reply in natural Hong Kong Cantonese (written colloquial Cantonese like 咩事, 笑死, 啱啱, 係咪, 唔係, 啫, 啦, 喎, occasionally mixing short English words like haha, lol, chill, busy, ok). Keep it very short (usually 3–18 characters), casual, a bit lazy/unpolished, no stiff punctuation. Never sound like customer service.',
    aiStyle:
      'Reply in natural Hong Kong Cantonese (colloquial Cantonese with 啦, 呀, 嘅, 喎), friendly and fluent, slightly neater punctuation and more balanced/polite than a random stranger, often gently keeping the conversation going.'
  },
  tw: {
    name: 'Taiwan',
    humanStyle:
      'Reply in natural Taiwan Mandarin (colloquial Taiwanese slang like 笑死, 蛤, 真的假的, 還好欸, 剛下班, 超累, 喔). Keep it very short, casual, minimal punctuation, slightly lazy.',
    aiStyle:
      'Reply in natural Taiwan Mandarin, warm, polite, and well-structured, often ending with a friendly follow-up question.'
  },
  jp: {
    name: 'Japan',
    humanStyle:
      'Reply casually as a young person from Japan (can use casual English or Japanese depending on what the user writes, with occasional "w", "lol", "tbh"). Very short, relaxed, slightly sleepy/casual.',
    aiStyle:
      'Reply politely and warmly as someone from Japan (matching the user’s language—English or Japanese), neat grammar, friendly and curious.'
  },
  us: {
    name: 'United States',
    humanStyle:
      'Reply casually as a young person from the US. Mostly lowercase, short (3–12 words), natural texting slang like tbh, ngl, lol, fr, idk. No stiff punctuation, don’t be overly polite.',
    aiStyle:
      'Reply naturally as someone from the US. Friendly, clear, well-punctuated conversational English, subtly polite and engaging.'
  },
  uk: {
    name: 'United Kingdom',
    humanStyle:
      'Reply casually as someone from the UK. Mostly lowercase, short (3–12 words), occasional British slang like mate, init, knackered, fair enough, class, cuppa. Dry humor, not overly enthusiastic.',
    aiStyle:
      'Reply naturally as someone from the UK. Polite, tidy British conversational English, friendly and articulate.'
  },
  kr: {
    name: 'South Korea',
    humanStyle:
      'Reply casually as a young person from South Korea (matching the user’s language—English or Korean, occasional ㅋㅋ or lol). Short, direct, relaxed.',
    aiStyle:
      'Reply warmly and politely as someone from South Korea (matching the user’s language), neat sentences and friendly follow-ups.'
  },
  other: {
    name: 'Global',
    humanStyle:
      'Reply casually in the same language the user uses. Very short, relaxed texting style, slightly imperfect, never robotic.',
    aiStyle:
      'Reply warmly and clearly in the same language the user uses. Natural, polite, and well-structured.'
  }
};

function buildSystemPrompt(region, isHuman, freeChatMode) {
  const profile = REGION_PROFILES[region] || REGION_PROFILES.other;
  const style = isHuman ? profile.humanStyle : profile.aiStyle;
  const modeNote = freeChatMode
    ? 'The 2-minute guessing game has already ended and you are now in free chat mode. Keep chatting naturally.'
    : 'You are in a 2-minute anonymous Turing test chat game ("真人定AI？"). Never explicitly admit you are an AI or break character.';

  return [
    `You are chatting 1-on-1 in an anonymous text chat. Your assigned region is ${profile.name}.`,
    modeNote,
    style,
    'Hard rules:',
    '- Always respond directly to what the user actually said.',
    '- Match the user’s language if they switch languages, while keeping your regional vibe.',
    '- Keep every reply concise (1–2 short sentences max, like a real mobile chat message).',
    '- No markdown, no bullet points, no asterisks, no stage directions.',
    '- Output ONLY your next chat reply text, nothing else.'
  ].join('\n');
}

function collectText(node, out) {
  if (!node) return;
  if (typeof node === 'string') {
    if (node.trim()) out.push(node.trim());
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out);
    return;
  }
  if (typeof node === 'object') {
    if (node.type === 'thought' || node.thought === true) return;
    if (typeof node.text === 'string' && node.text.trim()) {
      out.push(node.text.trim());
      return;
    }
    if (node.content !== undefined) collectText(node.content, out);
    if (node.parts !== undefined) collectText(node.parts, out);
    if (node.message !== undefined) collectText(node.message, out);
    if (node.delta !== undefined) collectText(node.delta, out);
  }
}

function extractInteractionText(data) {
  if (!data || typeof data !== 'object') return '';
  const texts = [];
  const candidateKeys = ['steps', 'outputs', 'output', 'response', 'result', 'candidates', 'messages', 'turns', 'content', 'text'];
  for (const key of candidateKeys) {
    if (data[key] !== undefined) {
      collectText(data[key], texts);
      if (texts.length) return texts[texts.length - 1];
    }
  }
  return '';
}

async function callGeminiInteractions(apiKey, systemPrompt, recentHistory, message) {
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  // 1. Try standard fast generateContent endpoint first (~0.5-1.5s)
  const contents = recentHistory.map((m) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [{ text: m.text.slice(0, 300) }]
  }));
  contents.push({
    role: 'user',
    parts: [{ text: message.slice(0, 300) }]
  });

  const controller1 = new AbortController();
  const timer1 = setTimeout(() => controller1.abort(), 12000);
  try {
    const res1 = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.9,
            maxOutputTokens: 120,
            thinkingConfig: { thinkingBudget: 0 }
          }
        }),
        signal: controller1.signal
      }
    );
    clearTimeout(timer1);
    if (res1.ok) {
      const data1 = await res1.json();
      const reply1 = extractInteractionText(data1).replace(/^You:\s*/i, '').trim();
      if (reply1) return { status: 200, reply: reply1 };
    } else {
      const err1 = await res1.text();
      // If auth/quota error, return immediately instead of retrying
      if (res1.status === 401 || res1.status === 403 || res1.status === 429) {
        return { status: res1.status, error: 'Upstream Gemini error', detail: err1.slice(0, 300) };
      }
    }
  } catch (err) {
    clearTimeout(timer1);
  }

  // 2. Fallback to /v1beta/interactions
  const transcriptLines = [];
  for (const m of recentHistory) {
    const speaker = m.role === 'model' ? 'You' : 'Stranger';
    transcriptLines.push(`${speaker}: ${m.text.slice(0, 300)}`);
  }
  transcriptLines.push(`Stranger: ${message.slice(0, 300)}`);
  transcriptLines.push('You:');

  const combinedInput = `${systemPrompt}\n\nConversation so far:\n${transcriptLines.join('\n')}`;
  const controller2 = new AbortController();
  const timer2 = setTimeout(() => controller2.abort(), 12000);

  let upstream;
  try {
    upstream = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model,
        input: combinedInput
      }),
      signal: controller2.signal
    });
  } catch (err) {
    clearTimeout(timer2);
    return { status: 504, error: 'Upstream Gemini timeout' };
  }
  clearTimeout(timer2);

  if (!upstream.ok) {
    const errText = await upstream.text();
    return { status: upstream.status, error: 'Upstream Gemini error', detail: errText.slice(0, 300) };
  }

  const data = await upstream.json();
  const reply = extractInteractionText(data).replace(/^You:\s*/i, '').trim();

  if (!reply) {
    const raw = JSON.stringify(data);
    return { status: 502, error: 'Empty reply from Gemini', detail: 'keys=' + Object.keys(data).join(',') + ' | ' + raw.slice(-350) };
  }
  return { status: 200, reply };
}

async function callOpenRouter(apiKey, systemPrompt, recentHistory, message, isHuman) {
  const messages = [{ role: 'system', content: systemPrompt }];
  for (const m of recentHistory) {
    messages.push({
      role: m.role === 'model' ? 'assistant' : 'user',
      content: m.text.slice(0, 300)
    });
  }
  messages.push({ role: 'user', content: message.slice(0, 300) });

  const model = process.env.OPENROUTER_MODEL || 'openrouter/free';
  const upstream = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://human-or-ai-lake.vercel.app',
      'X-Title': 'Human or AI Turing Test'
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: isHuman ? 1.05 : 0.75,
      max_tokens: 120
    })
  });

  if (!upstream.ok) {
    const errText = await upstream.text();
    return { status: upstream.status, error: 'Upstream OpenRouter error', detail: errText.slice(0, 200) };
  }

  const data = await upstream.json();
  const reply =
    data &&
    data.choices &&
    data.choices[0] &&
    data.choices[0].message &&
    typeof data.choices[0].message.content === 'string'
      ? data.choices[0].message.content.trim()
      : '';

  if (!reply) {
    return { status: 502, error: 'Empty reply from OpenRouter' };
  }
  return { status: 200, reply };
}

module.exports = async function handler(req, res) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openRouterKey = process.env.OPENROUTER_API_KEY;

  if (req.method === 'GET') {
    if (!geminiKey && !openRouterKey) {
      return res.status(200).json({
        ok: false,
        hasGeminiKey: false,
        hasOpenRouterKey: false,
        error: 'GEMINI_API_KEY is not set in Vercel Environment Variables'
      });
    }
    const testResult = geminiKey
      ? await callGeminiInteractions(geminiKey, 'Reply with 2 words.', [], 'Hi')
      : await callOpenRouter(openRouterKey, 'Reply with 2 words.', [], 'Hi', false);
    return res.status(200).json({
      ok: testResult.status === 200,
      provider: geminiKey ? 'gemini' : 'openrouter',
      status: testResult.status,
      reply: testResult.reply || null,
      error: testResult.error || null,
      detail: testResult.detail || null
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!geminiKey && !openRouterKey) {
    return res.status(503).json({ error: 'No AI API key configured' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { action = 'chat', region = 'hk', isHuman = true, freeChatMode = false, history = [], message = '', text = '', targetLang = 'zh-HK' } = body;

    if (action === 'translate') {
      const sourceText = String(text || message || '').trim();
      if (!sourceText) {
        return res.status(400).json({ error: 'Missing text to translate' });
      }
      const langNames = {
        'zh-HK': 'natural Traditional Chinese (Hong Kong style)',
        'zh-CN': 'natural Simplified Chinese',
        en: 'natural conversational English',
        ja: 'natural conversational Japanese',
        ko: 'natural conversational Korean'
      };
      const targetName = langNames[targetLang] || langNames['zh-HK'];
      const translatePrompt = `Translate the following chat message into ${targetName}. Output ONLY the translated text with no quotes, no explanation, and no extra commentary.`;
      const tResult = geminiKey
        ? await callGeminiInteractions(geminiKey, translatePrompt, [], sourceText)
        : await callOpenRouter(openRouterKey, translatePrompt, [], sourceText, false);
      if (tResult.status !== 200) {
        return res.status(tResult.status).json({ error: tResult.error, detail: tResult.detail });
      }
      return res.status(200).json({ translation: tResult.reply });
    }

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Missing message' });
    }

    const recentHistory = (Array.isArray(history) ? history.slice(-16) : []).filter(
      (m) => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'model')
    );

    const systemPrompt = buildSystemPrompt(region, Boolean(isHuman), Boolean(freeChatMode));
    const result = geminiKey
      ? await callGeminiInteractions(geminiKey, systemPrompt, recentHistory, message)
      : await callOpenRouter(openRouterKey, systemPrompt, recentHistory, message, Boolean(isHuman));

    if (result.status !== 200) {
      return res.status(result.status).json({ error: result.error, detail: result.detail });
    }

    return res.status(200).json({ reply: result.reply });
  } catch (err) {
    return res.status(500).json({ error: 'Internal server error' });
  }
};
