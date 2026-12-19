// api/analyze.js (Vercel serverless function, Google Gemini free tier)
const PROMPT=(sex,hasSide)=>`You are a blunt, clinical facial-aesthetics analyst fluent in the PSL scale, looksmaxxing terminology and the facial attractiveness literature (symmetry, averageness, sexual dimorphism, canthal tilt, FWHR, midface ratio, eye spacing ratio, thirds, gonial angle, chin/maxilla projection, hunter eyes, skin, hair framing).
Subject sex: ${sex}. Use ${sex}-appropriate ideals. Image 1 is the FRONT photo.${hasSide?' Image 2 is the SIDE PROFILE.':' No profile photo was given, so profile metrics must be marked low confidence and estimated from the front view.'}
Rules: NO sugarcoating, flattery or filler. Be calibrated and use the full range. Population average is PSL 4.0; most people land 3-5; 5.5+ is rare, 6.5+ extremely rare. Do not inflate to be nice. Be direct about flaws and name them plainly. Stay clinical: describe features and numbers, never insult the person or call them names, and do not make claims about their worth. Account for the photo: lens distortion, head tilt, expression, lighting, hairstyle and weight, and say so when it limits accuracy.
"Potential": psl_natural = realistic ceiling from softmaxxing only (skin, hair, grooming, leanness/body fat, posture, glasses, facial hair, sleep, mewing-style posture claims are weak, do not count them); psl_max = ceiling including hardmax (orthodontics, fillers, rhinoplasty, jaw/chin surgery, etc.) if relevant. Never below current score.
Respond ONLY with JSON, no markdown:
{"face_found":bool,"confidence":"low|medium|high","psl":number 0-8 one decimal,"psl_natural":number,"psl_max":number,"percentile":integer (percent of same-sex population you rank above),"tier":"PSL tier name e.g. Low-tier normie / Mid-tier normie / High-tier normie / Chadlite / Chad","verdict":"2-3 blunt sentences","strengths":["short"],"flaws":[{"issue":"...","severity":"minor|moderate|major","fix":"...or none"}],"metrics":[{"name":"...","value":"your estimate with units","ideal":"target range","score":1-10,"status":"strength|average|flaw","note":"one short sentence"}],"roadmap":[{"step":"...","category":"softmax|midmax|hardmax","impact":"low|med|high","effort":"low|med|high","gain":"e.g. +0.3 PSL"}],"limits":"one sentence on what limits accuracy"}
metrics (in order): Facial symmetry; Canthal tilt; FWHR (facial width-to-height); Midface ratio; Eye spacing ratio; Facial thirds; Jaw width vs cheekbone width; Gonial angle; Chin projection; Maxilla / midface projection; Eye area (brow-to-eye, hunter eyes); Lips (ratio and fullness); Skin quality; Hair and hairline framing; Sexual dimorphism.
roadmap: 4-6 steps ordered by gain per effort. If no clear face, set face_found false.`;


// Simple per-IP limit (best effort: resets when the server instance restarts).
const hits = new Map();
const LIMIT = 6;                    // analyses per IP...
const WINDOW_MS = 60 * 60 * 1000;   // ...per hour

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });

  const { sex, images } = req.body || {};
  if (!['male', 'female'].includes(sex) || !Array.isArray(images) || images.length < 1 || images.length > 2) {
    return res.status(400).json({ error: 'Bad request.' });
  }
  const parts = [];
  for (const d of images) {
    const m = typeof d === 'string' && d.length < 4000000 &&
      /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+\/=]+)$/.exec(d);
    if (!m) return res.status(400).json({ error: 'Bad image.' });
    parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) return res.status(429).json({ error: 'Limit reached. Try again in an hour.' });
  recent.push(now);
  hits.set(ip, recent);

  parts.push({ text: 'Analyze the face now. Respond with the JSON only.' });

  // Change the model by setting a MODEL environment variable in Vercel.
  const model = process.env.MODEL || 'gemini-3.1-flash-lite';
  try {
    const r = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: PROMPT(sex, images.length > 1) }] },
          contents: [{ role: 'user', parts }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8192 }
        })
      }
    );
    const data = await r.json();
    if (!r.ok) {
      console.error('Gemini error', r.status, JSON.stringify(data));
      const quota = r.status === 429;
      return res.status(quota ? 429 : 502).json({
        error: quota ? 'Free daily/minute limit reached. Try again later.' : 'The AI service returned an error. Try again.'
      });
    }
    if (data.promptFeedback && data.promptFeedback.blockReason) {
      return res.status(422).json({ error: 'The AI blocked this photo. Try a different one.' });
    }
    const cand = (data.candidates || [])[0] || {};
    const text = ((cand.content || {}).parts || []).map(p => p.text || '').join('');
    const out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    return res.status(200).json(out);
  } catch (err) {
    console.error(err);
    return res.status(502).json({ error: 'Could not read the analysis. Try again.' });
  }
};
