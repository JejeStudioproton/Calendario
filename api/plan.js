// Función del servidor: recibe el texto del plan y se lo pasa a Google Gemini.
// La clave NO está en el código: se lee de la variable de entorno GEMINI_API_KEY (la pones tú en Vercel).
const KINDS = ['aprender', 'practicar', 'simulacro', 'repasar', 'repaso_final', 'preparar', 'hacer', 'revisar'];
const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      id: { type: 'STRING' },
      analisis: { type: 'STRING' },
      resumen: { type: 'STRING' },
      aviso: { type: 'STRING' },
      pasos: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            titulo: { type: 'STRING' },
            detalle: { type: 'STRING' },
            tipo: { type: 'STRING', enum: KINDS },
            minutos: { type: 'INTEGER' }
          },
          required: ['titulo', 'tipo', 'minutos'],
          propertyOrdering: ['titulo', 'detalle', 'tipo', 'minutos']
        }
      }
    },
    required: ['id', 'resumen', 'pasos'],
    propertyOrdering: ['id', 'analisis', 'resumen', 'aviso', 'pasos']
  }
};

async function callGemini(model, key, prompt, withSchema) {
  const generationConfig = { temperature: 0.35, responseMimeType: 'application/json', maxOutputTokens: 8192 };
  if (withSchema) generationConfig.responseSchema = SCHEMA;
  return fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig })
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ code: 'method' }); return; }
  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.status(500).json({ code: 'no_key' }); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const prompt = body && typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt) { res.status(400).json({ code: 'empty' }); return; }
  if (prompt.length > 30000) { res.status(413).json({ code: 'too_large' }); return; }
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  try {
    // Primero con esquema (respuesta garantizada en el formato correcto). Si Gemini rechaza el esquema, se reintenta sin él.
    let r = await callGemini(model, key, prompt, true);
    if (r.status === 400) r = await callGemini(model, key, prompt, false);
    if (r.status === 500 || r.status === 503) { await new Promise(ok => setTimeout(ok, 1200)); r = await callGemini(model, key, prompt, true); }
    if (r.status === 429) { res.status(429).json({ code: 'rate_limited' }); return; }
    if (!r.ok) {
      let detail = '';
      try { const j = await r.json(); detail = (j && j.error && j.error.message) || ''; } catch (e) {}
      res.status(502).json({ code: 'upstream', status: r.status, detail });
      return;
    }
    const d = await r.json();
    const parts = d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts;
    const text = parts ? parts.map(p => p.text || '').join('') : '';
    if (!text) { res.status(502).json({ code: 'empty_completion' }); return; }
    res.status(200).json({ text });
  } catch (e) {
    res.status(502).json({ code: 'upstream', detail: String(e && e.message || e) });
  }
};
