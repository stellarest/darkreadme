import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import {
  DoxygenConfigs,
  doxygenReadsFile,
  findDoxygenConfigs,
  isDoxygenConfigName,
  readDoxygenConfig,
  splitDoxygenList,
} from '../src/discover/doxygen.js';
import { FIXTURES } from './helpers.js';

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository: `files` maps paths to fixture names (`@name`) or text. */
function makeRepo(files: Record<string, string>, git = true): string {
  const repo = mkdtempSync(join(tmpdir(), 'darkreadme-doxygen-'));
  temp.push(repo);
  if (git) mkdirSync(join(repo, '.git'));
  for (const [path, content] of Object.entries(files)) {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    if (content.startsWith('@')) copyFileSync(join(FIXTURES, content.slice(1)), target);
    else writeFileSync(target, content);
  }
  return repo;
}

/** Why the configuration at `config` reads `file` (both relative to the repository), or null. */
function reads(repo: string, config: string, file: string): string | null {
  return doxygenReadsFile(readDoxygenConfig(join(repo, config)), join(repo, file), repo);
}

const MD = '# Title\n';

describe('Doxygen configuration files', () => {
  it('recognizes Doxyfile, Doxyfile.* and *.doxyfile in any case', () => {
    for (const name of [
      'Doxyfile',
      'doxyfile',
      'DOXYFILE',
      'Doxyfile.in',
      'docs.Doxyfile',
      'x.doxyfile',
    ])
      expect(isDoxygenConfigName(name), name).toBe(true);
    for (const name of ['Doxyfile_old', 'doxyfiles', 'mydoxyfile', 'README.md', 'Doxygen'])
      expect(isDoxygenConfigName(name), name).toBe(false);
  });

  it('finds configurations below the root and skips dependency, build, hidden and nested-repository folders', () => {
    const repo = makeRepo({
      Doxyfile: '',
      'docs/Doxyfile.in': '',
      'docs/api/x.doxyfile': '',
      'node_modules/pkg/Doxyfile': '',
      'build/Doxyfile': '',
      'cmake-build-debug/Doxyfile': '',
      'third_party/lib/Doxyfile': '',
      '.hidden/Doxyfile': '',
      'sub/.git/HEAD': '',
      'sub/Doxyfile': '',
    });
    const search = findDoxygenConfigs(repo);
    expect(
      search.configs.map((c) =>
        c
          .slice(repo.length + 1)
          .split('\\')
          .join('/'),
      ),
    ).toEqual(['Doxyfile', 'docs/Doxyfile.in', 'docs/api/x.doxyfile']);
    expect(search.stopped).toBe(false);
  });

  it('reports when the search stops early, and then counts every file as a possible input', () => {
    const repo = makeRepo({ 'README.md': MD, 'a/b/c/d.txt': '' });
    const configs = new DoxygenConfigs(2);
    expect(configs.search(repo).stopped).toBe(true);
    const readers = configs.readers(join(repo, 'README.md'), repo);
    expect(readers).toHaveLength(1);
    expect(readers[0]?.config).toBeNull();
    expect(readers[0]?.reason).toMatch(/search .* stopped after 2 directories/);
  });

  it('splits list values like Doxygen: white space, commas, quotes, \\" and trailing comments', () => {
    expect(splitDoxygenList(' a.md  b.md,c.md ')).toEqual(['a.md', 'b.md', 'c.md']);
    expect(splitDoxygenList('"my docs/READ ME.md" x.md')).toEqual(['my docs/READ ME.md', 'x.md']);
    expect(splitDoxygenList('"say \\"hi\\".md"')).toEqual(['say "hi".md']);
    expect(splitDoxygenList('a.md # b.md')).toEqual(['a.md']);
    expect(splitDoxygenList('"a#b.md" c.md')).toEqual(['a#b.md', 'c.md']);
    expect(splitDoxygenList('docs\\guide.md')).toEqual(['docs\\guide.md']);
  });
});

describe('which Markdown files a configuration reads', () => {
  it('USE_MDFILE_AS_MAINPAGE names the file', () => {
    const repo = makeRepo({
      'README.md': MD,
      Doxyfile: 'PROJECT_NAME = x\nINPUT = include\nUSE_MDFILE_AS_MAINPAGE = README.md\n',
      'include/x.h': '',
    });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBe('USE_MDFILE_AS_MAINPAGE names it');
  });

  it('INPUT names the file directly; files it does not name are not read', () => {
    const repo = makeRepo({
      'README.md': MD,
      'CHANGES.md': MD,
      Doxyfile: 'INPUT = README.md src\n',
      'src/a.c': '',
    });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBe('INPUT names it');
    expect(reads(repo, 'Doxyfile', 'CHANGES.md')).toBeNull();
  });

  it('INPUT names a directory: default FILE_PATTERNS, RECURSIVE NO and YES', () => {
    const files = {
      'README.md': MD,
      'docs/guide.md': MD,
      'docs/deep/more.md': MD,
    };
    const flat = makeRepo({ ...files, Doxyfile: 'INPUT = docs\n' });
    expect(reads(flat, 'Doxyfile', 'docs/guide.md')).toBe('INPUT names docs');
    expect(reads(flat, 'Doxyfile', 'docs/deep/more.md')).toBeNull();
    expect(reads(flat, 'Doxyfile', 'README.md')).toBeNull();

    const deep = makeRepo({ ...files, Doxyfile: 'INPUT = docs\nRECURSIVE = YES\n' });
    expect(reads(deep, 'Doxyfile', 'docs/deep/more.md')).toBe('INPUT names docs (RECURSIVE = YES)');
    const alsoTrue = makeRepo({ ...files, Doxyfile: 'INPUT = docs\nRECURSIVE = true\n' });
    expect(reads(alsoTrue, 'Doxyfile', 'docs/deep/more.md')).not.toBeNull();
  });

  it('a directory whose FILE_PATTERNS has no Markdown pattern does not make its Markdown an input', () => {
    const repo = makeRepo({
      'docs/guide.md': MD,
      'docs/a.h': '',
      Doxyfile: 'INPUT = docs\nFILE_PATTERNS = *.h *.hpp \\\n   *.cpp\n',
    });
    expect(reads(repo, 'Doxyfile', 'docs/guide.md')).toBeNull();
    const md = makeRepo({
      'docs/guide.md': MD,
      Doxyfile: 'INPUT = docs\nFILE_PATTERNS = *.h *.MD\n',
    });
    expect(reads(md, 'Doxyfile', 'docs/guide.md')).toBe('INPUT names docs');
  });

  it('a file named in INPUT is read whatever FILE_PATTERNS says', () => {
    const repo = makeRepo({
      'README.md': MD,
      Doxyfile: 'INPUT = README.md\nFILE_PATTERNS = *.h\n',
    });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBe('INPUT names it');
  });

  it('an empty INPUT means the directory of the configuration', () => {
    const files = { 'README.md': MD, 'docs/guide.md': MD };
    const root = makeRepo({ ...files, Doxyfile: 'PROJECT_NAME = x\nINPUT =\n' });
    expect(reads(root, 'Doxyfile', 'README.md')).toBe(
      'INPUT is empty, so Doxygen reads the repository root',
    );
    expect(reads(root, 'Doxyfile', 'docs/guide.md')).toBeNull();
    const absent = makeRepo({ ...files, Doxyfile: 'PROJECT_NAME = x\nRECURSIVE = YES\n' });
    expect(reads(absent, 'Doxyfile', 'docs/guide.md')).toMatch(/INPUT is empty.* and below/);
    const inDocs = makeRepo({ ...files, 'docs/Doxyfile': 'INPUT =\n' });
    expect(reads(inDocs, 'docs/Doxyfile', 'docs/guide.md')).toMatch(
      /INPUT is empty, so Doxygen reads docs/,
    );
    expect(reads(inDocs, 'docs/Doxyfile', 'README.md')).toBeNull();
  });

  it('understands continuations, +=, quoted paths with spaces, # comments and tag case', () => {
    const repo = makeRepo({
      'README.md': MD,
      'my docs/User Guide.md': MD,
      'notes.md': MD,
      'other.md': MD,
      Doxyfile: [
        '# INPUT = other.md',
        'INPUT = include \\',
        '        src',
        'INPUT += "my docs/User Guide.md" # other.md',
        'input += notes.md',
        '',
      ].join('\n'),
      'include/a.h': '',
      'src/a.c': '',
    });
    expect(reads(repo, 'Doxyfile', 'my docs/User Guide.md')).toBe('INPUT names it');
    expect(reads(repo, 'Doxyfile', 'notes.md')).toBe('INPUT names it');
    expect(reads(repo, 'Doxyfile', 'other.md')).toBeNull();
    expect(reads(repo, 'Doxyfile', 'README.md')).toBeNull();
  });

  it('= replaces what was there and += appends; CRLF line ends are fine', () => {
    const repo = makeRepo({
      'README.md': MD,
      'a.md': MD,
      Doxyfile: 'INPUT = README.md\r\nINPUT = a.md\r\n',
    });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBeNull();
    expect(reads(repo, 'Doxyfile', 'a.md')).toBe('INPUT names it');
  });

  it('compares file names without regard to case', () => {
    const repo = makeRepo({ 'README.md': MD, Doxyfile: 'USE_MDFILE_AS_MAINPAGE = readme.md\n' });
    expect(reads(repo, 'Doxyfile', 'README.md')).not.toBeNull();
  });

  it('reads paths against the directory of the configuration: docs/Doxyfile and ../README.md', () => {
    const repo = makeRepo({
      'README.md': MD,
      'docs/Doxyfile': 'INPUT = ../README.md ../include\n',
      'include/a.h': '',
    });
    expect(reads(repo, 'docs/Doxyfile', 'README.md')).toBe('INPUT names it');
  });

  it('reads Doxyfile.in and *.doxyfile the same way', () => {
    const repo = makeRepo({
      'README.md': MD,
      'guide.md': MD,
      'Doxyfile.in': 'INPUT = README.md\n',
      'api.doxyfile': 'INPUT = guide.md\nUSE_MDFILE_AS_MAINPAGE = guide.md\n',
    });
    const configs = new DoxygenConfigs();
    expect(configs.readers(join(repo, 'README.md'), repo).map((r) => r.reason)).toEqual([
      'INPUT names it',
    ]);
    expect(configs.readers(join(repo, 'guide.md'), repo).map((r) => r.reason)).toEqual([
      'USE_MDFILE_AS_MAINPAGE names it',
    ]);
  });

  it('takes Windows path separators', () => {
    const repo = makeRepo({
      'docs/guide.md': MD,
      'docs/sub/more.md': MD,
      Doxyfile: 'INPUT = docs\\guide.md docs\\sub\\\n',
    });
    expect(reads(repo, 'Doxyfile', 'docs/guide.md')).not.toBeNull();
  });

  it('commas separate list values', () => {
    const repo = makeRepo({ 'README.md': MD, 'a.md': MD, Doxyfile: 'INPUT = a.md,README.md\n' });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBe('INPUT names it');
  });

  it('counts a file as an input when a value cannot be resolved', () => {
    const files = { 'README.md': MD, 'docs/guide.md': MD };
    const env = makeRepo({ ...files, Doxyfile: 'INPUT = $(SRC_DIR)/README.md\n' });
    expect(reads(env, 'Doxyfile', 'README.md')).toBe(
      'INPUT: $(SRC_DIR)/README.md depends on a variable',
    );
    expect(reads(env, 'Doxyfile', 'docs/guide.md')).toBeNull();
    const cmake = makeRepo({
      ...files,
      'Doxyfile.in': 'USE_MDFILE_AS_MAINPAGE = @PROJECT_SOURCE_DIR@/README.md\nINPUT = ${SRC}\n',
    });
    expect(reads(cmake, 'Doxyfile.in', 'README.md')).toMatch(/USE_MDFILE_AS_MAINPAGE: .*variable/);
    // ${SRC} could be any directory: everything counts.
    expect(reads(cmake, 'Doxyfile.in', 'docs/guide.md')).toMatch(/INPUT: \$\{SRC\} depends/);
    const dirVar = makeRepo({ ...files, Doxyfile: 'INPUT = $(SRC)/docs\n' });
    expect(reads(dirVar, 'Doxyfile', 'docs/guide.md')).not.toBeNull();
    expect(reads(dirVar, 'Doxyfile', 'README.md')).toBeNull();
    const recursiveVar = makeRepo({ ...files, Doxyfile: 'INPUT = $(SRC)\nRECURSIVE = $(R)\n' });
    expect(reads(recursiveVar, 'Doxyfile', 'docs/guide.md')).not.toBeNull();
  });

  it('a path that does not exist here may be meant from another directory: counts when its end matches', () => {
    const repo = makeRepo({
      'README.md': MD,
      // Run from the repository root, not from docs/.
      'docs/Doxyfile': 'INPUT = README.md include\n',
    });
    expect(reads(repo, 'docs/Doxyfile', 'README.md')).toBe('INPUT: README.md does not exist here');
    const elsewhere = makeRepo({
      'README.md': MD,
      Doxyfile: 'INPUT = /home/someone/project/README.md\n',
    });
    expect(reads(elsewhere, 'Doxyfile', 'README.md')).not.toBeNull();
  });

  it('follows @INCLUDE when it can, and counts everything when it cannot', () => {
    const files = { 'README.md': MD, 'docs/guide.md': MD };
    const found = makeRepo({
      ...files,
      'common.cfg': 'USE_MDFILE_AS_MAINPAGE = README.md\n',
      Doxyfile: '# cfg\n@INCLUDE = common.cfg\nINPUT = README.md\n',
    });
    expect(reads(found, 'Doxyfile', 'README.md')).toBe('USE_MDFILE_AS_MAINPAGE names it');
    expect(reads(found, 'Doxyfile', 'docs/guide.md')).toBeNull();
    const viaPath = makeRepo({
      ...files,
      'cfg/common.cfg': 'INPUT = docs\n',
      Doxyfile: '# cfg\n@INCLUDE_PATH = cfg\n@INCLUDE = common.cfg\n',
    });
    expect(reads(viaPath, 'Doxyfile', 'docs/guide.md')).toBe('INPUT names docs');
    const missing = makeRepo({ ...files, Doxyfile: '# cfg\n@INCLUDE = gone.cfg\n' });
    expect(reads(missing, 'Doxyfile', 'docs/guide.md')).toMatch(
      /@INCLUDE gone\.cfg cannot be found/,
    );
    const loop = makeRepo({ ...files, Doxyfile: '# cfg\n@INCLUDE = Doxyfile\n' });
    expect(reads(loop, 'Doxyfile', 'README.md')).toMatch(/loop/);
    // A later assignment replaces what the include might have set.
    const overridden = makeRepo({
      ...files,
      Doxyfile:
        '# cfg\n@INCLUDE = gone.cfg\nINPUT = src\nUSE_MDFILE_AS_MAINPAGE =\nFILE_PATTERNS = *.h\n',
      'src/a.h': '',
    });
    expect(reads(overridden, 'Doxyfile', 'docs/guide.md')).toBeNull();
  });

  it('simdutf: INPUT names a generated copy, not README.md', () => {
    const repo = makeRepo({
      'README.md': MD,
      Doxyfile:
        'INPUT                  = README.generated.md include\nRECURSIVE = YES\nUSE_MDFILE_AS_MAINPAGE = README.generated.md\n',
      'include/simdutf.h': '',
    });
    expect(reads(repo, 'Doxyfile', 'README.md')).toBeNull();
  });
});

async function cli(repo: string, ...args: string[]) {
  let out = '';
  let err = '';
  const code = await main(args, {
    cwd: repo,
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  return { code, out, err };
}

/** Every file below `dir` (except .git) with the SHA-256 of its bytes. */
function snapshot(dir: string, out = new Map<string, string>(), prefix = ''): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const rel = prefix + entry.name;
    if (entry.isDirectory()) snapshot(join(dir, entry.name), out, `${rel}/`);
    else
      out.set(
        rel,
        createHash('sha256')
          .update(readFileSync(join(dir, entry.name)))
          .digest('hex'),
      );
  }
  return out;
}

const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');

const README = '# Lib\n\n![Flow](docs/flow.png)\n\nText.\n';
const GUIDE = '# Guide\n\n![Lines](lines.png)\n';

/** README.md is the Doxygen main page; docs/guide.md is not read by Doxygen. */
function doxygenRepo(doxyfile = 'INPUT = include README.md\nUSE_MDFILE_AS_MAINPAGE = README.md\n') {
  return makeRepo({
    'README.md': README,
    'docs/flow.png': '@flowchart-white.png',
    'docs/guide.md': GUIDE,
    'docs/lines.png': '@lines-blue.png',
    'include/lib.h': '',
    Doxyfile: doxyfile,
  });
}

describe('--write, --check and the report with a Doxygen input', () => {
  it('generates the variants but leaves a Doxygen input unrewritten; other files are rewritten', async () => {
    const repo = doxygenRepo();
    const dry = await cli(repo, 'README.md', 'docs/guide.md');
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('Doxygen input, not rewritten (Doxygen prints <picture> as text):');
    expect(dry.out).toContain('  README.md (line 3): Doxyfile: USE_MDFILE_AS_MAINPAGE names it');
    expect(dry.out).toContain('--allow-doxygen');
    expect(dry.out).toContain('<!-- darkreadme-ignore -->');
    expect(dry.out).toContain('  docs/guide.md: 1 reference to <picture> (line 3)');
    expect(dry.out).toContain(
      '--write would generate 2 dark variants and rewrite 1 Markdown file. 1 Doxygen input left as it is.',
    );
    // Doxyfile does not read docs/guide.md, which is being rewritten: one note.
    expect(dry.out.match(/^Note: Doxyfile does not read docs\/guide\.md\./gm)).toHaveLength(1);

    const write = await cli(repo, '--write', 'README.md', 'docs/guide.md');
    expect(write.code).toBe(0);
    expect(read(repo, 'README.md')).toBe(README);
    expect(existsSync(join(repo, 'docs/flow.dark.png'))).toBe(true);
    expect(read(repo, 'docs/guide.md')).toContain('<picture>');
    expect(write.out).toMatch(
      /Wrote 2 dark variants, rewrote 1 Markdown file, .*\. 1 Doxygen input left as it is\./,
    );

    // --check: the held reference does not fail it.
    const check = await cli(repo, '--check', 'README.md', 'docs/guide.md');
    expect(check.code).toBe(0);
    expect(check.out).toContain('Up to date. 1 Doxygen input left as it is.');

    // Idempotent: a second --write changes nothing.
    const before = snapshot(repo);
    const again = await cli(repo, '--write', 'README.md', 'docs/guide.md');
    expect(again.code).toBe(0);
    expect(snapshot(repo)).toEqual(before);
    expect(again.out).toContain(
      'Nothing to write: everything is up to date. 1 Doxygen input left as it is.',
    );
  });

  it('--check still fails when a variant of a Doxygen input is missing', async () => {
    const repo = doxygenRepo();
    const check = await cli(repo, '--check');
    expect(check.code).toBe(1);
    expect(check.out).toContain('docs/flow.dark.png: no dark variant yet');
    expect(check.out).not.toContain('README.md:3: reference to');
  });

  it('--allow-doxygen rewrites a Doxygen input like any other file', async () => {
    const repo = doxygenRepo();
    const write = await cli(repo, '--write', '--allow-doxygen');
    expect(write.code).toBe(0);
    expect(read(repo, 'README.md')).toContain('<picture>');
    expect(write.out).toContain(
      'Note: README.md is a Doxygen input (Doxyfile: USE_MDFILE_AS_MAINPAGE names it);',
    );
    expect(write.out).not.toContain('left as it is');
    expect((await cli(repo, '--check', '--allow-doxygen')).code).toBe(0);
  });

  it('warns about a darkreadme <picture> already in a Doxygen input and does not undo it', async () => {
    const repo = doxygenRepo();
    expect((await cli(repo, '--write', '--allow-doxygen')).code).toBe(0);
    const rewritten = read(repo, 'README.md');
    const write = await cli(repo, '--write');
    expect(write.code).toBe(0);
    expect(read(repo, 'README.md')).toBe(rewritten);
    expect(write.out).toContain('Warning: Doxygen prints these darkreadme <picture>s as text:');
    expect(write.out).toContain(
      '  README.md:3: docs/flow.png (Doxyfile: USE_MDFILE_AS_MAINPAGE names it)',
    );
    const check = await cli(repo, '--check');
    expect(check.code).toBe(0);
    expect(check.out).toContain('Warning: Doxygen prints these darkreadme <picture>s as text:');
    // With --allow-doxygen the warning goes.
    expect((await cli(repo, '--check', '--allow-doxygen')).out).not.toContain('Warning');
  });

  it('--no-rewrite: variants only, nothing held, nothing to note', async () => {
    const repo = doxygenRepo();
    const write = await cli(repo, '--write', '--no-rewrite', 'README.md', 'docs/guide.md');
    expect(write.code).toBe(0);
    expect(existsSync(join(repo, 'docs/flow.dark.png'))).toBe(true);
    expect(read(repo, 'README.md')).toBe(README);
    expect(write.out).not.toContain('Doxygen');
    expect((await cli(repo, '--check', '--no-rewrite', 'README.md', 'docs/guide.md')).code).toBe(0);
  });

  it('a configuration that does not name the file: one note per configuration, the rewrite goes ahead', async () => {
    const repo = makeRepo({
      'README.md': README,
      'docs/flow.png': '@flowchart-white.png',
      'include/lib.h': '',
      Doxyfile:
        'INPUT = README.generated.md include\nUSE_MDFILE_AS_MAINPAGE = README.generated.md\n',
      'docs/api.doxyfile': 'INPUT = ../include\n',
    });
    const write = await cli(repo, '--write');
    expect(write.code).toBe(0);
    expect(read(repo, 'README.md')).toContain('<picture>');
    expect(write.out.match(/^Note: /gm)).toHaveLength(2);
    expect(write.out).toContain(
      'Note: Doxyfile does not read README.md. If a docs build still hands',
    );
    expect(write.out).toContain('Note: docs/api.doxyfile does not read README.md.');
    // Up to date afterwards: no rewrite, no note.
    const check = await cli(repo, '--check');
    expect(check.code).toBe(0);
    expect(check.out).not.toContain('Note:');
  });

  it('--json: the existing fields stay, held references and the Doxygen findings are added', async () => {
    const repo = doxygenRepo();
    const { code, out } = await cli(repo, '--json', 'README.md', 'docs/guide.md');
    expect(code).toBe(0);
    const json = JSON.parse(out);
    for (const field of [
      'version',
      'mode',
      'settings',
      'files',
      'totals',
      'images',
      'references',
      'changes',
    ])
      expect(json).toHaveProperty(field);
    for (const field of [
      'variants',
      'markdown',
      'unreferenced',
      'pruned',
      'kept',
      'problems',
      'pending',
    ])
      expect(json.changes).toHaveProperty(field);
    expect(json.changes.markdown.map((m: { file: string }) => m.file)).toEqual(['docs/guide.md']);
    expect(json.changes.held).toEqual([
      { file: 'README.md', line: 3, image: 'docs/flow.png', kind: 'wrap', reason: 'doxygen-input' },
    ]);
    expect(json.changes.doxygen.configs).toEqual(['Doxyfile']);
    expect(json.changes.doxygen.inputs).toEqual([
      {
        file: 'README.md',
        readers: [{ config: 'Doxyfile', reason: 'USE_MDFILE_AS_MAINPAGE names it' }],
        rewrite: false,
      },
    ]);
    expect(json.changes.doxygen.pictures).toEqual([]);
    expect(json.changes.doxygen.notes).toEqual([{ config: 'Doxyfile', files: ['docs/guide.md'] }]);
    const refs = json.references as { file: string; held?: string }[];
    expect(refs.find((r) => r.file === 'README.md')?.held).toBe('doxygen-input');
    expect(refs.find((r) => r.file === 'docs/guide.md')).not.toHaveProperty('held');
  });

  it('the report says nothing about Doxygen when there is no configuration', async () => {
    const repo = makeRepo({ 'README.md': README, 'docs/flow.png': '@flowchart-white.png' });
    const dry = await cli(repo);
    expect(dry.out).not.toMatch(/Doxygen|Note:/);
    const json = JSON.parse((await cli(repo, '--json')).out);
    expect(json.changes.held).toEqual([]);
    expect(json.changes.doxygen).toEqual({ configs: [], inputs: [], pictures: [], notes: [] });
  });

  it('--help lists --allow-doxygen', async () => {
    const repo = makeRepo({});
    expect((await cli(repo, '--help')).out).toContain('--allow-doxygen');
  });
});
