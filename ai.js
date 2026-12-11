// Claude calls (daily questions, turning lecture notes into cards).
// The API key is typed into Settings and stays in this browser.
import { settings } from './store.js';

export const MODELS = [
  ['claude-opus-5-5', 'Claude Opus 5.5 (best questions, about $5/month at 15 a day)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (very good, about $2-3/month)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (cheapest, pennies a month)']
];
let _client;
async function client() {
  if (!settings.akey) throw new Error('Add your Anthropic API key in ⚙️ Settings first.');
  let mod;
  try { mod = await import('./vendor/anthropic.js?v=2'); }
  catch (e) { throw new Error("The hub couldn't load its Claude helper file. Refresh the page (pull down on a phone) and try again."); }
  const { Anthropic } = mod;
  if (!_client || _client._k !== settings.akey) {
    _client = new Anthropic({ apiKey: settings.akey, dangerouslyAllowBrowser: true });
    _client._k = settings.akey;
  }
  return _client;
}

async function callJSON({ system, content, schema, maxTokens = 32000, effort = 'medium', onProgress }) {
  const c = await client();
  const model = settings.model || 'claude-opus-5-5';
  const params = {
    model, max_tokens: maxTokens, system,
    messages: [{ role: 'user', content }],
    output_config: { effort, format: { type: 'json_schema', schema } }
  };
  let stream;
  try {
    // Opus/Sonnet 5.5: if a safety check declines, the API retries on a fallback model.
    stream = model === 'claude-haiku-5-5'
      ? c.messages.stream(params)
      : c.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    let n = 0;
    stream.on('text', t => { n += t.length; onProgress && onProgress(n); });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request. Try again or change the topic.');
    if (msg.stop_reason === 'max_tokens') throw new Error('The answer was cut off. Try again with fewer items.');
    const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
    return JSON.parse(text);
  } catch (e) {
    throw new Error(friendly(e));
  }
}
function friendly(e) {
  const s = e && (e.status || (e.error && e.error.status));
  if (s === 401) return 'Your Anthropic API key was not accepted. Paste it again in ⚙️ Settings.';
  if (s === 402 || /credit balance/i.test(e.message || '')) return 'Your Anthropic account is out of credit. Add credit at console.anthropic.com → Billing.';
  if (s === 429) return 'Too many requests right now. Wait a minute and try again.';
  if (s === 529 || s === 503) return 'Claude is busy right now. Try again in a few minutes.';
  if (/connection error|failed to fetch|network/i.test((e && e.message) || '')) return "Couldn't reach Anthropic. Check your internet connection, and turn off any ad or content blocker for this page, then try again.";
  return (e && e.message) || String(e);
}

export async function testKey() {
  const c = await client();
  try {
    const m = await c.messages.create({ model: settings.model, max_tokens: 64, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], output_config: { effort: 'low' } });
    return m.content.filter(b => b.type === 'text').map(b => b.text).join('').trim() || 'ok';
  } catch (e) { throw new Error(friendly(e)); }
}

/* ---------- daily questions ---------- */
const Q_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['questions'],
  properties: {
    questions: {
      type: 'array', items: {
        type: 'object', additionalProperties: false,
        required: ['slot', 'stem', 'question', 'options', 'answer', 'explanations', 'takeaway'],
        properties: {
          slot: { type: 'integer' },
          stem: { type: 'string', description: 'Clinical vignette' },
          question: { type: 'string', description: 'The lead-in question' },
          options: { type: 'array', items: { type: 'string' }, description: 'Exactly 5 answer choices, no letter prefixes' },
          answer: { type: 'integer', description: 'Index 0-4 of the correct option' },
          explanations: { type: 'array', items: { type: 'string' }, description: 'Exactly 5, one per option, why it is right or wrong' },
          takeaway: { type: 'string', description: 'One-line high-yield teaching point' }
        }
      }
    }
  }
};
const Q_SYSTEM = `You write PANCE board-style practice questions for a physician assistant student.
Rules:
- Each slot gives a topic, its NCCPA blueprint category, a task area, and the student's own study notes for that topic. Test what is in the notes; you may add standard, current guideline-based facts where the notes are thin. If a note looks outdated, follow current guidelines and say so in the explanation.
- Write a realistic clinical vignette (age, sex, setting, history, exam, and labs or imaging when relevant), then a single-best-answer lead-in that matches the task area: history & physical (what finding/question), diagnostic studies (best initial or confirmatory test, interpreting results), most likely diagnosis, health maintenance (screening, prevention, counseling), clinical intervention (procedure, disposition, non-drug management), pharmaceutical therapeutics (drug of choice, mechanism, adverse effect, interaction, contraindication), basic science (pathophysiology, mechanism), professional practice (ethics, law, communication).
- Exactly 5 options, all the same kind of thing (all diagnoses, all drugs, etc.), plausible distractors, one clearly best answer. Do not put letters in the options. Vary the position of the correct answer.
- Exactly 5 explanations, one per option in the same order, each 1-2 sentences.
- Do not give away the answer in the stem with the disease name. Avoid "all of the above"/"none of the above".
- Keep the same slot numbers you are given.`;

export async function generateQuestions(slots, recentStems, onProgress) {
  const payload = slots.map(s => ({ slot: s.slot, topic: s.topic, blueprint: s.blueprint, task_area: s.taskName, notes: s.notes }));
  const content = `Write one question for each of these ${slots.length} slots.\n\n<slots>\n${JSON.stringify(payload, null, 1)}\n</slots>\n\n` +
    (recentStems.length ? `Recently used questions on some of these topics (write different ones):\n<recent>\n${recentStems.join('\n')}\n</recent>` : '');
  const out = await callJSON({ system: Q_SYSTEM, content, schema: Q_SCHEMA, maxTokens: 48000, onProgress });
  return out.questions;
}

/* ---------- lecture notes / PDF → topic cards ---------- */
export function cardSchema(subIds) {
  return {
    type: 'object', additionalProperties: false, required: ['cards'],
    properties: {
      cards: {
        type: 'array', items: {
          type: 'object', additionalProperties: false,
          required: ['name', 'aka', 'blueprint', 'kind', 'one', 'who', 'sx', 'dx', 'tx', 'patho', 'comp', 'alike', 'pearls', 'buzz', 'questions'],
          properties: {
            name: { type: 'string' }, aka: { type: 'string' },
            blueprint: { type: 'string', enum: subIds },
            kind: { type: 'string', enum: ['disease', 'lab', 'pattern', 'drug', 'concept'] },
            one: { type: 'string' }, who: { type: 'array', items: { type: 'string' } }, sx: { type: 'array', items: { type: 'string' } },
            dx: { type: 'array', items: { type: 'string' } }, tx: { type: 'array', items: { type: 'string' } }, patho: { type: 'array', items: { type: 'string' } },
            comp: { type: 'array', items: { type: 'string' } }, alike: { type: 'array', items: { type: 'string' } }, pearls: { type: 'array', items: { type: 'string' } },
            buzz: { type: 'array', items: { type: 'string' } },
            questions: {
              type: 'array', items: {
                type: 'object', additionalProperties: false, required: ['stem', 'question', 'options', 'answer', 'explanations'],
                properties: { stem: { type: 'string' }, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, answer: { type: 'integer' }, explanations: { type: 'array', items: { type: 'string' } } }
              }
            }
          }
        }
      }
    }
  };
}
const C_SYSTEM = `You turn a physician assistant student's lecture material into study cards for PANCE review.
- Make one card per distinct disease, lab test, lab pattern, drug class or key concept the material teaches. Do not skip any that the material covers.
- Use the material as the main source. Short bullets, plain language, PANCE-relevant. Bold key words with <b>…</b>. If you add an important standard fact that is not in the material, wrap it in <span class="gap">…</span> so the student can tell it apart.
- Fields: one = one-line summary; who = who gets it / risk factors; sx = presentation & exam; dx = diagnosis (best initial test, gold standard, key findings); tx = treatment (first line, alternatives, what to avoid); patho = pathophysiology; comp = complications & prognosis; alike = how to tell it from look-alikes; pearls = PANCE pearls and anything the lecturer emphasized; buzz = 3-6 short buzzwords. Leave a list empty if it does not apply.
- blueprint = the best-fitting NCCPA PANCE blueprint category id from the allowed list.
- questions = the number of PANCE-style questions requested per card (5 options, answer index 0-4, one explanation per option).`;

export async function cardsFromMaterial({ text, file, lecture, nQ, subIds, hint, onProgress }) {
  const content = [];
  if (file) {
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
    if (file.type === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } });
    else if (file.type.startsWith('image/')) content.push({ type: 'image', source: { type: 'base64', media_type: file.type, data: b64 } });
    else content.push({ type: 'text', text: '<material>\n' + (await file.text()) + '\n</material>' });
  }
  if (text) content.push({ type: 'text', text: '<material>\n' + text + '\n</material>' });
  content.push({ type: 'text', text: `Lecture/course: ${lecture || 'not given'}.${hint ? ' Blueprint area hint: ' + hint + '.' : ''} Write ${nQ} practice question(s) per card. Make the cards now.` });
  const out = await callJSON({ system: C_SYSTEM, content, schema: cardSchema(subIds), maxTokens: 64000, onProgress });
  return out.cards;
}
