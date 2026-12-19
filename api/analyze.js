// api/analyze.js (Vercel serverless function, Google Gemini free tier)
const PROMPT=(sex,hasSide)=>`You are a blunt, clinical facial-aesthetics analyst fluent in the PSL scale, looksmaxxing terminology and the facial attractiveness literature. You also give practical, evidence-based self-improvement guidance.
Subject sex: ${sex}. Use ${sex}-appropriate ideals. Image 1 is the FRONT photo.${hasSide?' Image 2 is the SIDE PROFILE.':' No profile photo was given: mark profile metrics low confidence and estimate them from the front view.'}
If there is no clear human face, return only {"face_found":false}. YOUNGER PEOPLE: if the person looks under 18, set minor_mode true and still do the full analysis, but keep it honest and constructive in tone, set psl_max equal to psl_natural, and recommend NO surgery, injectables, orthodontic or cosmetic procedures, and NO prescription products or medications (nothing with rx:true). Stick to skincare basics, sunscreen, haircut, grooming, glasses, sleep, exercise, posture and seeing a dentist or doctor if something concerns them. Treat scores as a snapshot because the face is still developing.
SCORING RULES: No sugarcoating, flattery or filler. Be calibrated and use the full range. Population average is PSL 4.0, most people land 3-5, 5.5+ is rare, 6.5+ extremely rare. Stay clinical: describe features and numbers, never insult or demean the person. Account for lens distortion, head tilt, expression, lighting, hairstyle and weight, and say when they limit accuracy.
GUIDANCE RULES: Everything must be specific to THIS face and what you can actually see, not generic tips. Only evidence-based, safe advice: skincare actives and sun protection, hair care, grooming, haircut and facial hair choices, glasses, leanness via diet/exercise/sleep, posture, dental/orthodontic and dermatology consults, and for hardmax only procedures done by licensed clinicians, framed as options to discuss. NEVER recommend steroids, SARMs, hormones, unregulated peptides, DIY bone or jaw smashing, extreme dieting, or unproven claims like mewing changing bone. Mark anything prescription as rx:true. Products must be real, widely sold, well-known items or a generic spec (ingredient and strength); if unsure of a brand give only the spec. Give only rough price ranges.
Potential: psl_natural = realistic ceiling from softmaxxing only; psl_max = including hardmax if relevant. Never below current.
Respond ONLY with JSON, no markdown, in exactly this shape:
{"face_found":true,"minor_mode":false,"confidence":"low|medium|high","psl":number 0-8 one decimal,"psl_natural":number,"psl_max":number,"percentile":integer (percent of same-sex population ranked above),"tier":"PSL tier name","phenotype":"short description of facial type","verdict":"3-4 blunt sentences",
"categories":[{"name":"Harmony|Upper third|Eyes|Midface|Lower third|Skin|Hair|Dimorphism","score":1-10}],
"strengths":["short"],
"flaws":[{"issue":"...","severity":"minor|moderate|major","why":"why it hurts the look","fix":"specific fix or none realistic"}],
"metrics":[{"area":"...","name":"...","value":"your estimate with units","ideal":"target range","score":1-10,"status":"strength|average|flaw","note":"one short sentence"}],
"style":{"face_shape":"...","haircut":"specific cuts and lengths that suit this face","facial_hair":"...","glasses":"frame shapes that suit it","grooming":"brows, etc."},
"plan_summary":"what following the plan could realistically add, with timeframe",
"roadmap":[{"phase":"Now to 30 days|1 to 6 months|6 to 12 months|1 year+","step":"...","how":"specific actions","category":"softmax|midmax|hardmax","impact":"low|med|high","effort":"low|med|high","gain":"+0.3 PSL"}],
"routine":{"morning":["..."],"night":["..."],"weekly":["..."]},
"products":[{"need":"...","spec":"ingredient and strength or product type","examples":"1-2 real well-known products or leave empty","price":"rough range","why":"why this face needs it","rx":false}],
"limits":"one sentence"}
metrics: about 35 entries, grouped using these area names exactly and in this order.
Harmony: Facial symmetry; Facial thirds; FWHR; Sexual dimorphism; Averageness.
Eyes: Canthal tilt; Eye spacing ratio; Eye size and shape; Upper eyelid exposure and hooding; Under-eye area.
Brows: Brow shape and thickness; Brow ridge and brow-to-eye distance.
Midface: Midface ratio; Cheekbones; Maxilla and midface projection; Cheek fullness vs hollowing.
Nose: Nose width and bridge; Nasal tip and projection.
Lips: Lip ratio and fullness; Philtrum length.
Jaw & Chin: Jaw width and definition; Gonial angle; Chin projection and height; Ramus.
Skin: Texture and pores; Tone and redness; Blemishes and scarring; Signs of aging.
Hair: Hairline and density; Hair texture and style fit; Facial hair potential.
Neck & Body: Neck and submental fat; Facial leanness; Posture and head position.
roadmap: 6-9 steps ordered by phase then by gain per effort. products: 5-8 items that match the flaws you found. routine: simple, 3-6 steps per list.`;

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
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16384 }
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
