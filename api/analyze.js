// api/analyze.js (Vercel serverless function, Google Gemini)
const PROMPT = (sex, hasSide, measured) => `You are a blunt, clinical facial-aesthetics analyst fluent in the PSL scale, looksmaxxing terminology and the facial attractiveness literature. You also give practical, evidence-based self-improvement guidance.
Subject sex: ${sex}. Use ${sex}-appropriate ideals. Image 1 is the FRONT photo.${hasSide ? ' Image 2 is the SIDE PROFILE.' : ' No profile photo was given: mark profile metrics low confidence, and estimate them from the front view.'}
${measured ? '\nMEASURED values (computed by software from detected facial landmarks, head-roll corrected): ' + measured + '. Treat these as ground truth for the matching metrics and do not contradict them. Facial thirds starts at the top of the detected face area, which can sit below a high hairline.\n' : ''}If there is no clear human face, return only {"face_found":false}.
YOUNGER PEOPLE: if the person looks under 18, set minor_mode true and still do the full analysis, but keep it honest and constructive, set psl_max equal to psl_natural, and recommend NO surgery, injectables, orthodontic or cosmetic procedures and NO prescription products (nothing with rx:true). Stick to skincare basics, sunscreen, haircut, grooming, glasses, sleep, exercise, posture, and seeing a dentist or doctor if something concerns them. Treat scores as a snapshot because the face is still developing.

SCORING: No sugarcoating or filler. Be calibrated and use the full range. Population average is PSL 4.0, most people land 3-5, 5.5+ is rare, 6.5+ extremely rare. Stay clinical: describe features and numbers, never insult or demean the person. Account for lens distortion, head tilt, expression, lighting, hairstyle and weight, and say when they limit accuracy.
GUIDANCE: Everything must be specific to THIS face and what you can actually see. Only evidence-based, safe advice: skincare actives and sun protection, hair care, grooming, haircut and facial hair choices, glasses, leanness via diet/exercise/sleep, posture, dental/orthodontic and dermatology consults, and for hardmax only procedures done by licensed clinicians, framed as options to discuss. NEVER recommend steroids, SARMs, hormones, unregulated peptides, DIY bone or jaw smashing, extreme dieting, or unproven claims like mewing changing bone. Mark anything prescription as rx:true. Products must be real, widely sold items or a generic spec (ingredient and strength); if unsure of a brand give only the spec. Rough price ranges only.
POTENTIAL: psl_natural = realistic ceiling from softmaxxing only; psl_max = including hardmax if relevant. Never below current.

Respond ONLY with JSON, no markdown, in exactly this shape:
{"face_found":true,"minor_mode":false,"confidence":"low|medium|high","psl":number 0-8 one decimal,"psl_natural":number,"psl_max":number,"percentile":integer (percent of the same-sex population this face is rated HIGHER than),"phenotype":"short description of facial type","verdict":"3-4 blunt sentences",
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
metrics: about 26 entries, grouped using these area names exactly and in this order.
Harmony: Facial symmetry; Facial thirds; FWHR; Sexual dimorphism; Averageness.
Eyes: Canthal tilt; Eye spacing; Eye shape and hooding; Under-eye area.
Brows: Brow shape and ridge.
Midface: Midface ratio; Cheekbones; Maxilla projection; Cheek fullness.
Nose & Lips: Nose width and bridge; Lip ratio and fullness; Philtrum length.
Jaw & Chin: Jaw definition; Gonial angle; Chin projection.
Skin: Texture and pores; Tone and redness; Scarring and blemishes.
Hair & Body: Hairline and density; Facial leanness and neck; Facial hair potential.
roadmap: 5-8 steps ordered by phase then by gain per effort. products: 4-6 items that match the flaws you found. routine: simple, 3-5 steps per list.`;

// Simple per-IP limit (best effort: resets when the server instance restarts).
const hits = new Map();
const LIMIT = 6;                    // analyses per IP...
const WINDOW_MS = 60 * 60 * 1000;   // ...per hour

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round1 = (v, d) => { v = Number(v); return Number.isFinite(v) ? Math.round(clamp(v, 0, 8) * 10) / 10 : d; };

function tidy(r) {
  if (!r || r.face_found === false) return { face_found: false };
  r.face_found = true;
  r.minor_mode = !!r.minor_mode;
  r.psl = round1(r.psl, 4);
  r.psl_natural = Math.max(r.psl, round1(r.psl_natural, r.psl));
  r.psl_max = Math.max(r.psl_natural, round1(r.psl_max, r.psl_natural));
  if (r.minor_mode) {
    r.psl_max = r.psl_natural;
    if (Array.isArray(r.products)) r.products = r.products.filter(p => !p.rx);
    if (Array.isArray(r.roadmap)) r.roadmap = r.roadmap.filter(s => String(s.category).toLowerCase() !== 'hardmax');
  }
  r.percentile = clamp(parseInt(r.percentile) || 0, 0, 99);
  delete r.tier;      // tier is derived from the PSL number in the UI
  delete r.landmarks; // landmarks are detected in the browser, not by the model
  return r;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });

  const { sex, images } = req.body || {};
  const safe = v => String(v == null ? '' : v).replace(/[^\w %/().,+\-\u00b0\u2013]/g, '').slice(0, 40);
  const measured = (Array.isArray((req.body || {}).measured) ? req.body.measured : [])
    .slice(0, 12).map(m => safe(m && m.n) + ' ' + safe(m && m.v)).join('; ');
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
          systemInstruction: { parts: [{ text: PROMPT(sex, images.length > 1, measured) }] },
          contents: [{ role: 'user', parts }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3, maxOutputTokens: 16384 }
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
    return res.status(200).json(tidy(out));
  } catch (err) {
    console.error(err);
    return res.status(502).json({ error: 'Could not read the analysis. Try again.' });
  }
};
