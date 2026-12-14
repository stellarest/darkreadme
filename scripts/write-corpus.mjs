// Runs `darkreadme --write` on a copy of every corpus repository and records
// the evidence under notes/review/<round>/ (git-ignored):
//
//   diffs/<repository>.diff   the README before and after the first run
//   results.json              everything measured, per repository
//   summary.md                per-repository table, automatic checks, and the
//                             hand-written observations.md of the same folder
//
// Usage: npm run write-corpus [-- <round>]   (default: round-2b)
//        node scripts/write-corpus.mjs <round> --summary-only
//          rebuilds summary.md from results.json (after editing observations.md)
//
// The corpus itself is never written to: each repository is copied to
// .tmp/<round>/ first, and the corpus is hashed before and after to prove it.
//
// Checks made for every repository:
//   - the second `--write` changes no byte (every file of the copy is hashed),
//   - `--check` afterwards exits 0,
//   - rendering: the README before and after is rendered with micromark
//     (CommonMark + GFM). Once darkreadme's <picture>/<source> wrappers are
//     removed from the "after" HTML, it must equal the "before" HTML up to
//     the spelling of the <img> tag. Anything else means the rewrite changed
//     how the rest of the document renders.
// Nothing here is curated: every repository is run and every result kept.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { main } from '../dist/cli.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROUND = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'round-2b';
const SUMMARY_ONLY = process.argv.includes('--summary-only');
const CORPUS = join(ROOT, 'corpus');
const WORK = join(ROOT, '.tmp', ROUND);
const OUT = join(ROOT, 'notes', 'review', ROUND);

function hashTree(dir, out = new Map(), prefix = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) hashTree(join(dir, entry.name), out, `${rel}/`);
    else if (entry.isFile())
      out.set(
        rel,
        createHash('sha256')
          .update(readFileSync(join(dir, entry.name)))
          .digest('hex'),
      );
  }
  return out;
}

const sameTree = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

async function cli(cwd, args) {
  let out = '';
  let err = '';
  const started = performance.now();
  const code = await main(args, {
    cwd,
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  return { code, out, err, seconds: (performance.now() - started) / 1000 };
}

const render = (markdown) =>
  micromark(markdown, {
    allowDangerousHtml: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });

const PICTURE_OPEN = /<picture>\s*<source media="\(prefers-color-scheme: dark\)" srcset="[^"]*">/g;

/** Normalize the spelling differences between a rendered Markdown image and our <img>. */
const normalizeImg = (html) =>
  html
    .replace(/<img ([^>]*?)\s*\/>/g, '<img $1>')
    .replace(/&#124;/g, '|')
    .replace(/&#x27;/g, "'");

function renderCheck(before, after) {
  const pictures =
    (after.match(PICTURE_OPEN) ?? []).length - (before.match(PICTURE_OPEN) ?? []).length;
  // Remove every darkreadme-shaped <picture><source> opener and every
  // </picture> on both sides; what remains must be the same document.
  const strip = (markdown) =>
    normalizeImg(
      render(markdown)
        .replace(PICTURE_OPEN, '')
        .replace(/<\/picture>/g, ''),
    );
  const a = strip(before);
  const b = strip(after);
  if (a === b) return { ok: true, pictures };
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return {
    ok: false,
    pictures,
    at: i,
    before: a.slice(Math.max(0, i - 120), i + 200),
    after: b.slice(Math.max(0, i - 120), i + 200),
  };
}

function gitDiff(repo) {
  const result = spawnSync(
    'git',
    [
      'diff',
      '--no-index',
      '--no-color',
      '--src-prefix=before/',
      '--dst-prefix=after/',
      relative(ROOT, join(CORPUS, repo, 'README.md')),
      relative(ROOT, join(WORK, repo, 'README.md')),
    ],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr);
  return result.stdout;
}

async function runOne(repo) {
  const copy = join(WORK, repo);
  cpSync(join(CORPUS, repo), copy, { recursive: true });
  const readmePath = join(copy, 'README.md');
  const before = readFileSync(readmePath, 'utf8');

  const first = await cli(copy, ['--write', '--json']);
  const report = first.out ? JSON.parse(first.out) : null;
  const afterFirst = hashTree(copy);
  const after = readFileSync(readmePath, 'utf8');

  const second = await cli(copy, ['--write', '--json']);
  const report2 = second.out ? JSON.parse(second.out) : null;
  const afterSecond = hashTree(copy);
  const check = await cli(copy, ['--check']);

  const diff = gitDiff(repo);
  await writeFile(join(OUT, 'diffs', `${repo}.diff`), diff);

  const result = report?.changes?.result ?? {
    generated: [],
    rewritten: [],
    records: [],
    errors: [],
  };
  const variants = (report?.changes?.variants ?? []).map((v) => {
    const source = join(copy, v.source);
    const variant = join(copy, v.variant);
    return {
      ...v,
      sourceBytes: existsSync(source) ? statSync(source).size : null,
      variantBytes: existsSync(variant) ? statSync(variant).size : null,
    };
  });
  const edits = (report?.changes?.markdown ?? []).flatMap((m) =>
    m.edits.map((e) => ({ file: m.file, ...e })),
  );
  const skipped = {};
  for (const image of report?.images ?? [])
    if (image.decision === 'skip') skipped[image.reason] = (skipped[image.reason] ?? 0) + 1;
  const refKinds = {};
  for (const ref of report?.references ?? [])
    if (edits.some((e) => e.start === ref.start || e.start === ref.picture?.srcsetStart))
      refKinds[ref.kind] = (refKinds[ref.kind] ?? 0) + 1;

  return {
    repo,
    exit: first.code,
    seconds: Math.round(first.seconds * 10) / 10,
    secondSeconds: Math.round(second.seconds * 10) / 10,
    checkSeconds: Math.round(check.seconds * 10) / 10,
    stderr: first.err.trim(),
    images: report?.totals?.images ?? 0,
    references: report?.references?.length ?? 0,
    rewritten: edits.length,
    rewrittenKinds: refKinds,
    generated: result.generated.length,
    adopted: (report?.images ?? []).filter((i) => i.reason === 'adopted').length,
    skipped,
    skippedDetails: (report?.images ?? [])
      .filter((i) => i.decision === 'skip')
      .map((i) => ({ path: i.path, reason: i.reason, detail: i.detail ?? null })),
    variants,
    edits,
    problems: report?.changes?.problems ?? [],
    kept: report?.changes?.kept ?? [],
    unreferenced: report?.changes?.unreferenced ?? [],
    errors: result.errors,
    secondRunUnchanged: sameTree(afterFirst, afterSecond),
    secondRunWrote:
      (report2?.changes?.result?.generated?.length ?? 0) +
      (report2?.changes?.result?.rewritten?.length ?? 0) +
      (report2?.changes?.result?.records?.length ?? 0),
    checkExit: check.code,
    render: renderCheck(before, after),
    readmeChanged: before !== after,
  };
}

function summarize(results, corpusUntouched) {
  const lines = [];
  const md = (s) => String(s).replace(/\|/g, '\\|');
  lines.push(`# ${ROUND} 요약: corpus에 \`--write\``);
  lines.push('');
  lines.push(
    '이 파일은 `scripts/write-corpus.mjs`가 만든다(`npm run write-corpus`). "관찰" 절은 같은 폴더의 `observations.md`(사람이 쓴 것)를 그대로 옮긴 것이다.',
  );
  lines.push('');
  lines.push(
    '각 저장소를 `.tmp/` 아래로 복사해 `darkreadme --write`를 두 번, 이어서 `--check`를 한 번 돌렸다. README 전후 diff는 `diffs/<저장소>.diff`.',
  );
  lines.push('');
  const sum = (f) => results.reduce((n, r) => n + f(r), 0);
  lines.push('## 합계');
  lines.push('');
  lines.push(
    `- 저장소 ${results.length}개, 이미지 ${sum((r) => r.images)}개, 이미지 참조 ${sum((r) => r.references)}개`,
  );
  lines.push(
    `- 고쳐 쓴 참조 ${sum((r) => r.rewritten)}개(README가 바뀐 저장소 ${results.filter((r) => r.readmeChanged).length}개), 만든 변형 ${sum((r) => r.generated)}개, 채택한 작성자 다크판 ${sum((r) => r.adopted)}개`,
  );
  lines.push(
    `- 두 번째 실행 무변경: ${results.filter((r) => r.secondRunUnchanged && r.secondRunWrote === 0).length}/${results.length}`,
  );
  lines.push(
    `- 이어서 \`--check\` 종료 코드 0: ${results.filter((r) => r.checkExit === 0).length}/${results.length}`,
  );
  lines.push(`- 렌더링 점검 통과: ${results.filter((r) => r.render.ok).length}/${results.length}`);
  lines.push(
    `- 오류: ${sum((r) => r.errors.length)}건, 고쳐 쓰지 못한 참조: ${sum((r) => r.problems.length)}건`,
  );
  lines.push(`- corpus 원본: ${corpusUntouched ? '실행 전후 모든 파일 해시 같음' : '**바뀜**'}`);
  lines.push(
    `- 첫 실행 시간(분류 + 변환 + 쓰기): 중앙값 ${median(results.map((r) => r.seconds))}초, 최대 ${Math.max(...results.map((r) => r.seconds))}초 (${results.reduce((a, r) => (r.seconds > a.seconds ? r : a)).repo})`,
  );
  if (results.every((r) => r.secondSeconds !== undefined)) {
    const slowest = results.reduce((a, r) => (r.seconds > a.seconds ? r : a));
    lines.push(
      `- 두 번째 \`--write\` 시간: 중앙값 ${median(results.map((r) => r.secondSeconds))}초, ${slowest.repo} ${slowest.secondSeconds}초. \`--check\` 시간: 중앙값 ${median(results.map((r) => r.checkSeconds))}초, ${slowest.repo} ${slowest.checkSeconds}초`,
    );
  }
  lines.push('');
  lines.push('## 저장소별');
  lines.push('');
  lines.push(
    '| 저장소 | 참조 | 고쳐 씀 | 변형 생성 | 채택 | 건너뜀(이유별) | 2회차 무변경 | check | 렌더링 | 시간(초) | 2회차(초) | check(초) |',
  );
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of results) {
    const skips = Object.entries(r.skipped)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    lines.push(
      `| ${md(r.repo)} | ${r.references} | ${r.rewritten} | ${r.generated} | ${r.adopted} | ${md(skips || '-')} | ${r.secondRunUnchanged && r.secondRunWrote === 0 ? '예' : '**아니오**'} | ${r.checkExit} | ${r.render.ok ? '통과' : '**실패**'} | ${r.seconds} | ${r.secondSeconds ?? '-'} | ${r.checkSeconds ?? '-'} |`,
    );
  }
  lines.push('');
  lines.push('## 자동 점검에 걸린 것');
  lines.push('');
  const flagged = [];
  for (const r of results) {
    const notes = [];
    if (r.exit !== 0) notes.push(`첫 실행 종료 코드 ${r.exit}`);
    for (const e of r.errors) notes.push(`오류: ${e}`);
    for (const p of r.problems) notes.push(`고쳐 쓰지 않음: ${p}`);
    if (!r.secondRunUnchanged || r.secondRunWrote > 0) notes.push('두 번째 실행이 파일을 바꿈');
    if (r.checkExit !== 0) notes.push(`\`--check\` 종료 코드 ${r.checkExit}`);
    if (!r.render.ok)
      notes.push(
        `렌더링이 \`<picture>\` 말고도 달라짐 (HTML ${r.render.at}번째 문자)\n\n  전: \`${md(r.render.before.replace(/\n/g, '⏎'))}\`\n\n  후: \`${md(r.render.after.replace(/\n/g, '⏎'))}\``,
      );
    for (const k of r.kept)
      notes.push(`darkreadme \`<picture>\` 유지(이미지가 skip): ${k.file}:${k.line}`);
    for (const u of r.unreferenced) notes.push(`참조되지 않는 기록: ${u}`);
    for (const v of r.variants)
      if (v.sourceBytes && v.variantBytes && v.variantBytes > 2 * v.sourceBytes)
        notes.push(
          `변형이 원본의 ${(v.variantBytes / v.sourceBytes).toFixed(1)}배: ${v.variant} (${v.sourceBytes} → ${v.variantBytes} 바이트)`,
        );
    if (r.stderr) notes.push(`stderr: ${r.stderr.split('\n')[0]}`);
    if (notes.length > 0)
      flagged.push(`- **${r.repo}**\n${notes.map((n) => `  - ${n}`).join('\n')}`);
  }
  lines.push(flagged.length > 0 ? flagged.join('\n') : '없음.');
  lines.push('');
  lines.push('## 건너뛴 이미지 (이유와 상세)');
  lines.push('');
  for (const r of results) {
    if (r.skippedDetails.length === 0) continue;
    lines.push(`- ${r.repo}`);
    for (const s of r.skippedDetails)
      lines.push(
        `  - \`${md(s.path.length > 90 ? `${s.path.slice(0, 87)}...` : s.path)}\`: ${s.reason}${s.detail ? ` (${md(s.detail)})` : ''}`,
      );
  }
  lines.push('');
  lines.push('## 관찰');
  lines.push('');
  const observationsFile = join(OUT, 'observations.md');
  lines.push(
    existsSync(observationsFile)
      ? readFileSync(observationsFile, 'utf8').trim()
      : '_아직 작성되지 않음 (observations.md)._',
  );
  return lines.join('\n') + '\n';
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const m = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(m * 10) / 10;
}

async function mainScript() {
  if (SUMMARY_ONLY) {
    const saved = JSON.parse(readFileSync(join(OUT, 'results.json'), 'utf8'));
    await writeFile(join(OUT, 'summary.md'), summarize(saved.results, saved.corpusUntouched));
    process.stderr.write(`Rewrote ${relative(ROOT, OUT)}/summary.md\n`);
    return;
  }
  if (!existsSync(CORPUS)) throw new Error('corpus/ is missing: run `npm run corpus` first');
  const repos = readdirSync(CORPUS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(CORPUS, e.name, 'README.md')))
    .map((e) => e.name)
    .sort();
  const corpusBefore = hashTree(CORPUS);
  await rm(WORK, { recursive: true, force: true });
  await mkdir(WORK, { recursive: true });
  // Diffs and results are regenerated; hand-written observations.md is kept.
  await rm(join(OUT, 'diffs'), { recursive: true, force: true });
  await mkdir(join(OUT, 'diffs'), { recursive: true });

  const results = [];
  for (const repo of repos) {
    process.stderr.write(`${repo} ... `);
    const result = await runOne(repo);
    process.stderr.write(
      `${result.rewritten} rewritten, ${result.generated} generated, ${result.seconds}s${result.secondRunUnchanged ? '' : ' NOT IDEMPOTENT'}${result.render.ok ? '' : ' RENDER DIFF'}\n`,
    );
    results.push(result);
  }
  const corpusUntouched = sameTree(corpusBefore, hashTree(CORPUS));
  await writeFile(
    join(OUT, 'results.json'),
    JSON.stringify({ round: ROUND, corpusUntouched, results }, null, 2) + '\n',
  );
  await writeFile(join(OUT, 'summary.md'), summarize(results, corpusUntouched));
  process.stderr.write(`\nWrote ${relative(ROOT, OUT)}/summary.md\n`);
  if (!corpusUntouched) process.exitCode = 1;
}

await mainScript();
