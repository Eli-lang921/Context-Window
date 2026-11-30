/* Your own instructions for Claude (all courses, a course, a module, a topic), and "Improve questions". */
const OWN_PICKS = [['Scenario questions', 'Ask scenario questions that make me use the idea, not define terms.'], ['Harder', 'Make the questions harder.'], ['Easier', 'Make the questions easier.'], ['Shorter', 'Keep lessons and questions short.'], ['No list recall', 'No "name the three things" recall questions.'], ['More specific', 'Make each question more specific about what a good answer must include.'], ['Skip developer detail', 'Leave out developer-only details.']];
const OWN_LABEL = { global: 'all your courses', course: 'this course', unit: 'this module', topic: 'this topic' };
/* Every level that applies, broadest first; narrower levels add to the broader ones. */
function ownLevels(cid, uid, n) {
  const out = [], g = L.str(settingsFor().instructions, 1500), c = S.courses[cid], u = uid && S.units[uid], l = u && n != null && (u.lessons || [])[n];
  if (g) out.push('For all courses: ' + g);
  if (c && c.instructions) out.push('For this course: ' + L.str(c.instructions, 1500));
  if (u && u.instructions) out.push('For this module: ' + L.str(u.instructions, 1500));
  if (l && l.instructions) out.push('For this topic: ' + L.str(l.instructions, 1500));
  return out.join('\n');
}
function ownForCard(card) { const m = /^(.+)L(\d+)$/.exec((card && card.lessonId) || ''); return card ? ownLevels(card.courseId, card.unitId, m ? +m[2] : null) : ''; }
function ownGet(d) {
  if (d.level === 'global') return L.str(settingsFor().instructions, 1500);
  if (d.level === 'course') return L.str((S.courses[d.cid] || {}).instructions, 1500);
  const u = S.units[d.uid] || {};
  return d.level === 'unit' ? L.str(u.instructions, 1500) : L.str(((u.lessons || [])[d.n] || {}).instructions, 1500);
}
async function ownSet(d, text) {
  const t = L.str(text, 1500);
  if (d.level === 'global') return savePref({ instructions: t });
  if (d.level === 'course') return patch('courses', d.cid, { instructions: t });
  const u = S.units[d.uid]; if (!u) return;
  if (d.level === 'unit') return patch('units', d.uid, { instructions: t });
  return patch('units', d.uid, { lessons: (u.lessons || []).map((l, k) => (k === d.n ? Object.assign({}, l, { instructions: t }) : l)) });
}
const ownData = el => ({ level: el.dataset.level, cid: el.dataset.cid || '', uid: el.dataset.uid || '', n: el.dataset.n == null || el.dataset.n === '' ? null : +el.dataset.n });
function ownBtn(level, attrs, label) { const d = ownData({ dataset: Object.assign({ level }, attrs) }), on = !!ownGet(d); return `<button type="button" class="btn sm ghost" data-act="own-open" data-level="${level}" ${Object.entries(attrs).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${label || 'Instructions'}${on ? ' ✓' : ''}</button>`; }
MODALS.own = d => {
  const e = ui('own', () => ({ text: ownGet(d) }));
  const upper = d.level === 'global' ? '' : d.level === 'course' ? ownLevels(null) : d.level === 'unit' ? ownLevels(d.cid) : ownLevels(d.cid, d.uid);
  const scope = d.level === 'global' ? null : d.level === 'course' ? { scope: 'course', cid: d.cid } : d.level === 'unit' ? { scope: 'unit', uid: d.uid } : { scope: 'topic', uid: d.uid, n: d.n };
  return `<h2>Your instructions for ${OWN_LABEL[d.level]}</h2><p class="small muted">Tell Claude how you want lessons written, questions asked and answers graded here. It follows them whenever it builds, grades or improves something${d.level === 'global' ? '' : ', on top of any broader instructions'}. They never override accuracy.</p>
  ${upper ? `<div class="note small"><b>Also applies from above:</b><br>${esc(upper).replace(/\n/g, '<br>')}</div>` : ''}
  <label class="field"><span>Instructions</span><textarea id="f-own-text" data-bind="own.text" rows="5" maxlength="1500" placeholder="For example: ask me scenario questions about my own projects, keep lessons short, grade strictly on whether I name a concrete check.">${esc(e.text)}</textarea></label>
  <div class="row">${micBtn('f-own-text')}${OWN_PICKS.map(([l, q]) => `<button type="button" class="btn sm ghost" data-act="own-pick" data-q="${esc(q)}">${l}</button>`).join('')}</div>
  <p class="small muted">New lessons and all grading follow these straight away. Questions that already exist change only when you tap Improve.</p>
  <div class="row end"><button class="btn ghost" data-act="close-modal">Cancel</button>${scope && aiOn() ? `<button class="btn" data-act="own-save" data-then="improve">Save and improve existing questions</button>` : ''}<button class="btn primary" data-act="own-save">Save</button></div>`;
};
/* ---------- Improve questions ---------- */
function impCards(d) {
  let cs = d.scope === 'card' ? [S.cards[d.id] ? Object.assign({ id: d.id }, S.cards[d.id]) : null].filter(Boolean) : d.scope === 'topic' ? cardsOf('lessonId', d.uid + 'L' + d.n) : d.scope === 'unit' ? cardsOf('unitId', d.uid) : cardsOf('courseId', d.cid);
  cs = cs.filter(c => c.status === 'active' || c.status === 'flagged').sort((a, b) => num(a.createdAt) - num(b.createdAt));
  return { cards: cs.slice(0, 60), total: cs.length };
}
const impShow = (c, x) => (c.type === 'teachback' ? L.STYLES.map(s => `<div><b>${esc(STYLE_LABEL[s])}:</b> ${inline((x.prompts || {})[s] || tbPrompt(c, s))}</div>`).join('') : `<div>${inline(x.prompt)}</div><div class="small muted"><b>Answer:</b> ${inline(cut(x.answer, 400))}</div>`);
MODALS.improve = d => {
  const e = ui('imp', () => ({ ask: '', results: null, suggestions: [] })), set = impCards(d), n = set.cards.length;
  if (!aiOn()) return `<h2>Improve questions</h2>${needAI}<div class="row end"><button class="btn" data-act="close-modal">Close</button></div>`;
  if (e.results) {
    const changed = e.results.filter(r => r.changed);
    return `<h2>Before and after</h2><p class="small muted">${changed.length ? `Claude changed ${plural(changed.length, 'question')}${e.results.length > changed.length ? ` and left ${e.results.length - changed.length} as they were` : ''}. Untick any you want to keep as it was. Your review progress stays either way.` : 'Claude found nothing to change for that request. Try saying it differently.'}</p>
    <div class="stack">${e.results.map((r, i) => { const c = S.cards[r.id]; if (!c || !r.changed) return ''; return `<div class="panel stack tight"><label class="tick"><input type="checkbox" id="imp-keep-${i}" data-bind="imp.results.${i}.keep" ${r.keep ? 'checked' : ''}><span><b>Use the new version</b>${r.note ? ` <span class="small muted">· ${esc(r.note)}</span>` : ''}</span></label><div class="small"><span class="eyebrow">Before</span>${impShow(c, c)}</div><div class="small"><span class="eyebrow">After</span>${impShow(c, r.after)}</div></div>`; }).join('')}</div>
    <div class="row end"><button class="btn ghost" data-act="close-modal">Cancel</button><button class="btn" data-act="imp-again">Try again</button>${changed.length ? `<button class="btn primary" data-act="imp-apply">Use the ticked ones</button>` : ''}</div>`;
  }
  const own = d.scope === 'card' ? ownForCard(S.cards[d.id]) : d.scope === 'course' ? ownLevels(d.cid) : ownLevels((S.units[d.uid] || {}).courseId, d.uid, d.scope === 'topic' ? d.n : null);
  return `<h2>Improve ${n === 1 ? 'this question' : plural(n, 'question')}</h2>
  <p class="small muted">Say what should be better. Claude rewrites ${n === 1 ? 'it' : 'them'} and shows you before and after; nothing changes until you accept.${set.total > n ? ` This covers the first ${n} of ${set.total}; run it again for the rest.` : ''}${n > 12 ? ` About ${Math.ceil(n / 6)} Claude calls.` : ''}</p>
  ${own ? `<div class="note small"><b>Your saved instructions also apply:</b><br>${esc(own).replace(/\n/g, '<br>')}</div>` : ''}
  <label class="field"><span>What should improve? <span class="muted">(optional)</span></span><textarea id="f-imp-ask" data-bind="imp.ask" rows="3" maxlength="800" placeholder="For example: be more specific about what a good answer includes, and use my econ automation as the setting.">${esc(e.ask)}</textarea></label>
  <div class="row">${micBtn('f-imp-ask')}${OWN_PICKS.map(([l, q]) => `<button type="button" class="btn sm ghost" data-act="imp-pick" data-q="${esc(q)}">${l}</button>`).join('')}</div>
  ${e.suggestions.length ? `<div class="stack tight"><span class="small muted">Claude suggests (tap to add):</span>${e.suggestions.map(s => `<button type="button" class="btn sm ghost" data-act="imp-pick" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
  <div class="row end"><button class="btn ghost" data-act="close-modal">Cancel</button><button class="btn" data-act="imp-suggest" ${isBusy('imp') || !n ? 'disabled' : ''}>Let Claude suggest</button><button class="btn primary" data-act="imp-run" ${isBusy('imp') || !n ? 'disabled' : ''}>Improve</button></div>${busyHtml('imp')}`;
};
const impSlim = (c, i) => (c.type === 'teachback' ? { n: i, type: 'teachback', idea: c.ideaTitle || c.prompt, keyPoints: c.rubric || [], prompts: Object.fromEntries(L.STYLES.map(s => [s, tbPrompt(c, s)])) } : { n: i, type: c.type, prompt: c.prompt, answer: c.answer, rubric: c.rubric || [], explanation: c.explanation || '' });
Object.assign(ACT, {
  'own-open': el => { delete UI.own; openModal('own', ownData(el)); },
  'own-pick': el => { const e = UI.own; if (!e) return; e.text = (e.text.trim() ? e.text.trim() + ' ' : '') + el.dataset.q; render(); },
  'own-save': async el => {
    const d = (UI.modal && UI.modal.data) || {}, e = UI.own; if (!e) return;
    try { await ownSet(d, e.text); } catch (err) { toast('Your instructions could not be saved.', true); return; }
    delete UI.own; UI.modal = null; toast(L.str(e.text) ? 'Saved. New lessons and grading follow them from now on.' : 'Instructions cleared.');
    if (el.dataset.then === 'improve' && d.level !== 'global') { delete UI.imp; openModal('improve', d.level === 'course' ? { scope: 'course', cid: d.cid } : d.level === 'unit' ? { scope: 'unit', uid: d.uid } : { scope: 'topic', uid: d.uid, n: d.n }); return; }
    render();
  },
  'imp-open': el => { delete UI.imp; openModal('improve', { scope: el.dataset.scope, id: el.dataset.id || '', cid: el.dataset.cid || '', uid: el.dataset.uid || '', n: el.dataset.n == null || el.dataset.n === '' ? null : +el.dataset.n }); },
  'imp-pick': el => { const e = UI.imp; if (!e) return; e.ask = (e.ask.trim() ? e.ask.trim() + ' ' : '') + el.dataset.q; render(); },
  'imp-again': () => { if (UI.imp) { UI.imp.results = null; render(); } },
  'imp-suggest': async () => {
    const d = (UI.modal && UI.modal.data) || {}, e = UI.imp, set = impCards(d); if (!e || !set.cards.length) return;
    const g = await task('imp', 'Reading your questions…', signal => ai(P.suggest({ cards: set.cards.slice(0, 20).map(impSlim) }), { signal, tier: 'quick' }));
    if (g && UI.imp) { UI.imp.suggestions = L.arr(g.suggestions, 4).map(x => L.str(x, 160)).filter(Boolean); if (!UI.imp.suggestions.length) toast('Claude had nothing to suggest for these.'); render(); }
  },
  'imp-run': async () => {
    const d = (UI.modal && UI.modal.data) || {}, e = UI.imp, set = impCards(d); if (!e || !set.cards.length || isBusy('imp')) return;
    const cards = set.cards, out = await task('imp', 'Improving your questions…', async signal => {
      const res = [];
      for (let i = 0; i < cards.length; i += 6) {
        const part = cards.slice(i, i + 6);
        if (S.busy.imp && cards.length > 6) { S.busy.imp.label = `Improving questions ${i + 1} to ${Math.min(i + 6, cards.length)} of ${cards.length}…`; render(); }
        const g = await ai(P.improve({ cards: part.map(impSlim), ask: L.str(e.ask, 800), own: ownForCard(part[0]) }), { signal, build: true });
        const got = L.arr(g && g.cards, 12);
        part.forEach((c, k) => {
          const r = got.find(x => x && Number(x.n) === k) || {}; let after = null;
          if (c.type === 'teachback') { const p = r.prompts && typeof r.prompts === 'object' ? Object.fromEntries(L.STYLES.map(s => [s, L.str(r.prompts[s], 600) || tbPrompt(c, s)])) : null; if (p && L.STYLES.some(s => p[s] !== tbPrompt(c, s))) after = { prompts: p }; }
          else { const prompt = L.str(r.prompt, 2000), answer = L.str(r.answer, 2500); if (prompt && answer && (prompt !== c.prompt || answer !== c.answer)) after = { prompt, answer, rubric: L.arr(r.rubric, 6).map(x => L.str(x, 300)).filter(Boolean), explanation: L.str(r.explanation, 1200) || c.explanation || '' }; }
          res.push({ id: c.id, changed: !!after, keep: !!after, after, note: after ? L.str(r.note, 160) : '' });
        });
      }
      return res;
    });
    if (out && UI.imp) { UI.imp.results = out; render(); }
  },
  'imp-apply': async () => {
    const e = UI.imp; if (!e || !e.results) return; let n = 0;
    for (const r of e.results) {
      const c = S.cards[r.id]; if (!c || !r.changed || !r.keep) continue;
      /* The original is kept for Reset to original; review progress is untouched. */
      const orig = c.orig || { prompt: c.prompt, answer: c.answer, explanation: c.explanation || '', rubric: c.rubric || [], prompts: c.prompts || null };
      const next = c.type === 'teachback' ? Object.assign({}, c, { prompts: r.after.prompts, orig, improvedAt: Date.now() }) : Object.assign({}, c, { prompt: r.after.prompt, answer: r.after.answer, rubric: r.after.rubric.length ? r.after.rubric : c.rubric, explanation: r.after.explanation, orig, improvedAt: Date.now(), status: 'active', flag: '' });
      try { await put('cards', r.id, next); n++; } catch (err) { }
    }
    delete UI.imp; UI.modal = null; toast(n ? `${plural(n, 'question')} improved. Reset to original is under Edit on each card.` : 'Nothing was changed.'); render();
  }
});
