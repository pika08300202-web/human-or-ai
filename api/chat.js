// Vercel Serverless Function: /api/chat
// Supports OpenRouter (works in Hong Kong, free models via openrouter/free)
// and Google Gemini API as fallback. Zero npm dependencies.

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
    '- No markdown, no bullet points, no asterisks, no stage directions.'
  ].join('\n');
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

async function callGemini(apiKey, systemPrompt, recentHistory, message, isHuman) {
  const contents = recentHistory.map((m) => ({
    role: m.role,
    parts: [{ text: m.text.slice(0, 300) }]
  }));
  contents.push({
    role: 'user',
    parts: [{ text: message.slice(0, 300) }]
  });

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: isHuman ? 1.05 : 0.75,
        maxOutputTokens: 120
      }
    })
  });

  if (!upstream.ok) {
    const errText = await upstream.text();
    return { status: upstream.status, error: 'Upstream Gemini error', detail: errText.slice(0, 200) };
  }

  const data = await upstream.json();
  const reply =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts &&
    data.candidates[0].content.parts.map((p) => p.text || '').join('').trim();

  if (!reply) {
    return { status: 502, error: 'Empty reply from Gemini' };
  }
  return { status: 200, reply };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const openRouterKey = process.env.OPENROUTER_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!openRouterKey && !geminiKey) {
    return res.status(503).json({ error: 'No AI API key configured' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { region = 'hk', isHuman = true, freeChatMode = false, history = [], message = '' } = body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Missing message' });
    }

    const recentHistory = (Array.isArray(history) ? history.slice(-16) : []).filter(
      (m) => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'model')
    );

    const systemPrompt = buildSystemPrompt(region, Boolean(isHuman), Boolean(freeChatMode));
    const result = openRouterKey
      ? await callOpenRouter(openRouterKey, systemPrompt, recentHistory, message, Boolean(isHuman))
      : await callGemini(geminiKey, systemPrompt, recentHistory, message, Boolean(isHuman));

    if (result.status !== 200) {
      return res.status(result.status).json({ error: result.error, detail: result.detail });
    }

    return res.status(200).json({ reply: result.reply });
  } catch (err) {
    return res.status(500).json({ error: 'Internal server error' });
  }
};
