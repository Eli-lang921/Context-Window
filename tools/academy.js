/* Loads Claude Academy courses (academy.claude.com) as study courses for Context Window, and checks them for updates.
   Usage:
     node tools/academy.js fetch <workdir> <slug> [<slug> ...]   download each course page and its lessons -> workdir/courses/<slug>.json
     node tools/academy.js build <workdir>                       turn workdir/courses/*.json into db docs  -> workdir/db/<collection>/<id>.json
     node tools/academy.js baseline <workdir> [outfile]          save titles and fingerprints only (no lesson text), safe to keep in the repo
     node tools/academy.js diff  <workdir> [outdir]              re-download and list lessons whose text changed, were added or removed
                                                                 (compares with <workdir>/baseline.json; the repo keeps one in academy/)
   A slug is the last part of the course address, for example claude-101.
   Each lesson keeps its address, the day it was fetched and a fingerprint (hash) of its text, so a later run can tell what changed.
   The course text belongs to Anthropic; it is loaded for the owner's personal study only. Needs curl and network access to academy.claude.com. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const L = require('../src/logic.js');
const BASE = 'https://academy.claude.com';
const [cmd, W, ...slugs] = process.argv.slice(2);
if (!cmd || !W) { console.error('usage: node tools/academy.js <fetch|build|diff> <workdir> [slugs]'); process.exit(1); }
const wr = (f, v) => { const p = path.join(W, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const get = url => execFileSync('curl', ['-sS', '-L', '-m', '60', '--retry', '2', '-A', 'Mozilla/5.0 (study loader)', url], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
const unesc = s => s.replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&([a-z]+);/gi, (m, n) => (ENT[n] != null ? ENT[n] : m));
/* HTML to plain text: block tags become paragraph breaks, headings become "## ", list items "- ", table cells " | ". */
function toText(html) {
  let t = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg|noscript|button|video|audio|iframe|form)\b[\s\S]*?<\/\1>/gi, ' ');
  t = t.replace(/<h[1-6][^>]*>/gi, '\n\n## ').replace(/<\/h[1-6]>/gi, '\n\n').replace(/<li[^>]*>/gi, '\n\n- ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ').replace(/<\/?(p|div|section|article|tr|table|thead|tbody|ul|ol|blockquote|figure|figcaption|details|summary|pre)\b[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '');
  t = unesc(t).replace(/[-]/g, '').replace(/\(opens in new tab\)/g, '').replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ \| (?=\n|$)/g, '').replace(/## \n+/g, '## ');
  return t.split('\n\n').map(p => p.trim()).filter(p => p && p !== '-' && p !== '##' && p !== 'Loading' && p !== 'SummaryTranscript').join('\n\n');
}
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
function readCourse(slug) {
  const url = `${BASE}/courses/${slug}`, h = get(url);
  const title = unesc((/<title>([^<]*)<\/title>/.exec(h) || [])[1] || slug).replace(/\s*·\s*Claude Academy\s*$/, '').trim();
  const desc = unesc((/<meta name="description" content="([^"]*)"/.exec(h) || [])[1] || '');
  const nav = (/<nav aria-label="Course outline"[\s\S]*?<\/nav>/.exec(h) || [''])[0];
  const sections = [];
  for (const part of nav.split(/<span class="text-caption[^"]*"[^>]*>/).slice(1)) {
    const st = unesc(part.slice(0, part.indexOf('</span>')).replace(/<[^>]+>/g, '')).trim(), lessons = [];
    for (const m of part.matchAll(new RegExp(`href="/courses/${slug}/([a-z0-9-]+)"[^>]*>([\\s\\S]*?)</a>`, 'g'))) lessons.push({ slug: m[1], title: unesc(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() });
    if (lessons.length) sections.push({ title: st || 'Lessons', lessons });
  }
  return { slug, url, title, desc, sections };
}
function readLesson(course, les) {
  const url = `${BASE}/courses/${course.slug}/${les.slug}`, h = get(url);
  const art = (/<article\b[\s\S]*?<\/article>/.exec(h) || [''])[0], main = (/<main\b[\s\S]*?<\/main>/.exec(h) || [''])[0];
  const text = toText(art), head = toText(main.slice(0, Math.max(0, main.indexOf('<article'))));
  /* The page's own "By the end, you'll be able to" list gives the topic's key ideas in the Academy's words. */
  const om = /By the end, you.ll be able to\n\n([\s\S]*)$/.exec(head), objectives = om ? om[1].split('\n\n').map(x => x.replace(/^- /, '').trim()).filter(x => x.length > 15 && x.length < 400) : [];
  return Object.assign({}, les, { url, objectives, text, hash: hash(text), hasVideo: /Video summary and transcript/.test(art), minutes: +(/\n\n(\d+) min\b/.exec(head) || [])[1] || null });
}
/* Video transcripts only load in a browser: open the lesson, switch each video to its Transcript tab and read it. */
async function addTranscripts(lessons) {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { console.log('  (playwright not available: video lessons keep their summaries only)'); return 0; }
  const browser = await chromium.launch(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}); let n = 0;
  try {
    const page = await browser.newPage();
    for (const l of lessons) {
      try {
        await page.goto(l.url, { waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForTimeout(2500);
        const groups = await page.$$('article [role="radiogroup"][aria-label="Video summary and transcript"]'), parts = [];
        for (const g of groups) {
          const tab = await g.$('text=Transcript'); if (!tab) continue;
          await tab.click({ timeout: 8000 }); await page.waitForTimeout(1500);
          const t = await g.evaluate(el => { let x = el; for (let i = 0; i < 6 && x; i++) { x = x.parentElement; const box = x && x.querySelector('.overflow-y-auto'); if (box) return box.innerText; } return ''; });
          if (t && t.trim().length > 200) parts.push(t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim());
        }
        if (parts.length) { l.text += parts.map((t, i) => '\n\n## Video transcript' + (parts.length > 1 ? ' ' + (i + 1) : '') + '\n\n' + t).join(''); l.transcripts = parts.length; l.hash = hash(l.text); n++; }
      } catch (e) { console.log('  (no transcript for "' + l.title + '": ' + String(e.message).slice(0, 80) + ')'); }
    }
  } finally { await browser.close(); }
  return n;
}
async function fetchCourse(slug) {
  const c = readCourse(slug); let kept = 0, dropped = [];
  for (const s of c.sections) { const out = []; for (const l of s.lessons) { const full = readLesson(c, l); if (full.text.length >= 600 || full.hasVideo) { out.push(full); kept++; } else dropped.push(l.title); } s.lessons = out; }
  c.sections = c.sections.filter(s => s.lessons.length); c.fetchedAt = new Date().toISOString().slice(0, 10);
  const withVideo = c.sections.flatMap(s => s.lessons).filter(l => l.hasVideo), transcripts = withVideo.length ? await addTranscripts(withVideo) : 0;
  return { c, kept, dropped, videos: withVideo.length, transcripts };
}

const run = async () => {
if (cmd === 'fetch') {
  for (const slug of slugs) { const { c, kept, dropped, videos, transcripts } = await fetchCourse(slug); wr(`courses/${slug}.json`, JSON.stringify(c, null, 1));
    console.log(`${c.title}: ${c.sections.length} modules, ${kept} lessons, ${c.sections.reduce((n, s) => n + s.lessons.reduce((k, l) => k + l.text.length, 0), 0)} chars; video lessons ${videos}, transcripts read ${transcripts}; skipped (no lesson text): ${dropped.join(', ') || 'none'}`); }
}

/* baseline: a small record of what was loaded (titles and fingerprints, no lesson text) that is safe to keep in the repo. */
if (cmd === 'baseline') {
  const dir = path.join(W, 'courses'), out = slugs[0] || path.join(W, 'baseline.json'), courses = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json')).sort()) { const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); courses.push({ slug: c.slug, title: c.title, url: c.url, fetchedAt: c.fetchedAt, lessons: c.sections.flatMap(s => s.lessons).map(l => ({ slug: l.slug, title: l.title, hash: l.hash, chars: l.text.length })) }); }
  fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify({ courses }, null, 1));
  console.log(`baseline for ${courses.length} courses, ${courses.reduce((n, c) => n + c.lessons.length, 0)} lessons -> ${out}`);
}

/* diff: compares the live Academy with <workdir>/baseline.json (or with <workdir>/courses/*.json when the full fetch is still there). */
if (cmd === 'diff') {
  const basePath = path.join(W, 'baseline.json'), dir = path.join(W, 'courses');
  const olds = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')).courses : fs.readdirSync(dir).filter(x => x.endsWith('.json')).map(f => { const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { slug: c.slug, lessons: c.sections.flatMap(s => s.lessons).map(l => ({ slug: l.slug, title: l.title, hash: l.hash, chars: l.text.length })) }; });
  const outDir = slugs[0] || path.join(require('os').tmpdir(), 'academy-latest'); let changes = 0;
  for (const old of olds) {
    const { c } = await fetchCourse(old.slug);
    const was = new Map(old.lessons.map(l => [l.slug, l])), now = new Map(c.sections.flatMap(s => s.lessons).map(l => [l.slug, l]));
    for (const [k, l] of now) { if (!was.has(k)) { console.log(`ADDED    ${old.slug}/${k}  "${l.title}"`); changes++; } else if (was.get(k).hash !== l.hash) { console.log(`CHANGED  ${old.slug}/${k}  "${l.title}"  (${was.get(k).chars} -> ${l.text.length} chars)`); changes++; } }
    for (const [k, l] of was) if (!now.has(k)) { console.log(`REMOVED  ${old.slug}/${k}  "${l.title}"`); changes++; }
    fs.mkdirSync(path.join(outDir, 'courses'), { recursive: true }); fs.writeFileSync(path.join(outDir, 'courses', old.slug + '.json'), JSON.stringify(c, null, 1));
  }
  console.log(changes ? `${changes} change(s). Fresh copies are in ${outDir}; run "build" on that folder to make replacement documents.` : 'No lesson changed since the baseline.');
}

if (cmd === 'build') {
  const KEYS = { 'ai-fluency-framework-foundations': 'aif', 'ai-capabilities-and-limitations': 'cap', 'introduction-to-claude-cowork': 'cow', 'claude-101': 'c101', 'ai-fluency-for-small-businesses': 'smb', 'introduction-to-agent-skills': 'skl', 'claude-code-101': 'cc1', 'building-effective-human-agent-teams': 'hat' };
  const T = L.studyDay(), NOW = Date.now(), dir = path.join(W, 'courses'), files = fs.readdirSync(dir).filter(x => x.endsWith('.json')), cfg = fs.existsSync(path.join(W, 'config.json')) ? JSON.parse(fs.readFileSync(path.join(W, 'config.json'), 'utf8')) : {};
  const depth = L.DEPTHS.includes(cfg.depth) ? cfg.depth : 'full', order = cfg.order || files.map(f => f.replace(/\.json$/, '')), trim = (s, n) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n)).replace(/[,;:]$/, '') + '…');
  let docs = 0; const sum = [];
  order.forEach((slug, ci) => {
    const c = JSON.parse(fs.readFileSync(path.join(dir, slug + '.json'), 'utf8')), key = KEYS[slug] || slug.replace(/[^a-z0-9]/g, '').slice(0, 8), cid = 'cacad' + key;
    const put = (col, id, doc) => { wr(`db/${col}/${id}.json`, doc); docs++; };
    let si = 0, nLessons = 0;
    c.sections.forEach((s, n) => {
      const uid = `uacad${key}${n + 1}`, lessons = [], segs = [];
      for (const l of s.lessons) {
        const sid = `sacad${key}${String(++si).padStart(2, '0')}`, text = `# ${l.title}\n\nFrom Claude Academy, "${c.title}" (${l.url}), as fetched on ${c.fetchedAt}.\n\n${l.text}`;
        const chunks = L.chunkText(text), nSeg = L.splitSegments(text).length;
        chunks.forEach((t, i) => put('srctext', `${sid}-${i}`, { sid, n: i, text: t }));
        put('sources', sid, { courseId: cid, title: L.str(l.title, 120), kind: 'notes', chars: text.length, chunks: chunks.length, segCount: nSeg, createdAt: NOW + si, staged: false, url: l.url, fetchedAt: c.fetchedAt, hash: l.hash });
        for (let i = 0; i < nSeg; i++) segs.push(`${sid}:${i}`);
        /* Objectives read "Understand X": the idea to teach is X. Wrap-up lessons start skipped (Continue passes over them; Unskip under Edit). */
        const asIdea = x => { const y = x.replace(/^(Understand|Recognize|Recognise|Know|Learn)\s+(how|why|what|when|where|that|the|a|an)\b/i, '$2'); return trim(y.charAt(0).toUpperCase() + y.slice(1), 220); };
        const wrap = /^(conclusion|wrap.?up|what.s next|next steps|closure|additional activities|course complete)/i.test(l.title);
        lessons.push(Object.assign({ title: L.str(l.title, 120), ideas: (l.objectives.length ? l.objectives : [l.title]).slice(0, 3).map(asIdea), segs: [], depth, sid, addedDay: T, built: false, url: l.url }, wrap ? { skip: true } : {})); nLessons++;
      }
      put('units', uid, { courseId: cid, n, title: L.str(s.title, 120), summary: '', kind: 'course', tasks: [], lessons, segs, origin: 'source', status: 'planned', createdAt: NOW + n });
    });
    put('courses', cid, { title: L.str('Claude Academy: ' + c.title, 120), goal: L.str(c.desc, 200), why: '', level: 'some', minutesPerDay: 30, deadline: '', exam: { questions: null, minutes: null, style: '', passing: '' }, mix: { outline: false, own: true, ai: true }, outline: '', status: 'active', placementDone: true, createdAt: NOW + ci, startedDay: T,
      academy: { slug, url: c.url, fetchedAt: c.fetchedAt }, log: [{ at: NOW + ci, day: T, title: `${c.title} from Claude Academy`, summary: `${nLessons} topics loaded from academy.claude.com on ${c.fetchedAt}. Tap Build on a module to study it.`, depth }] });
    put('settings', cid, { strictness: 'standard' });
    sum.push(`${cid}: ${c.sections.length} modules, ${nLessons} topics`);
  });
  console.log(sum.join('\n')); console.log(`${docs} docs written under ${path.join(W, 'db')}`);
}
};
run().catch(e => { console.error('academy: ' + e.message); process.exit(1); });
