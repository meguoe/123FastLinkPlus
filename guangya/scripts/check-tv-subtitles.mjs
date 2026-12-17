// Run scan → plan → execution against an in-memory directory tree only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const window = {};
vm.runInNewContext(readFileSync(new URL('../guangya-tv.js', import.meta.url), 'utf8'), { window, console });
const file = (fileId, fileName, parentId = 'src') => ({ fileId, fileName, parentId, resType: 1, fileSize: fileName.endsWith('.mkv') ? 20 * 1024 ** 2 : 123 });
const folder = (fileId, fileName) => ({ fileId, fileName, resType: 2 });
const tmdb = async () => ({ results: [], total_pages: 1 });
for (const api of [window.__guangyaMovie, window.__guangyaTv]) {
  const movie = api === window.__guangyaMovie;
  const src = folder('src', '原目录');
  const stem = movie ? '电影' : '剧集.S01E01';
  const video = file('video', stem + '.mkv');
  const files = [video, file('sub', stem + '.srt'), file('lang', stem + '.zh-Hans.forced.ASS'),
    file('idx', stem + '_en.idx'), file('vob', stem + '_en.sub'), file('space', stem + ' zh-Hans.srt')];
  const tree = { root: [src], src: files };
  const moves = [], deletes = [], renames = [];
  let mode;
  const request = async (path, { body }) => {
    if (path.endsWith('/get_file_list')) {
      const list = tree[body.parentId];
      return { code: 0, data: { list: structuredClone(list), total: list.length } };
    }
    if (path.endsWith('/move_file')) {
      moves.push([...body.fileIds]);
      for (const id of body.fileIds) {
        const index = tree.src.findIndex(f => f.fileId === id);
        assert.notEqual(index, -1);
        tree[body.parentId].push({ ...tree.src.splice(index, 1)[0], parentId: body.parentId });
      }
      if (mode === 'unknown') throw Error('unknown');
    } else if (path.endsWith('/rename')) {
      renames.push(body.fileId);
      if (mode === 'rename-unknown' && body.fileId === 'sub') throw Error('unknown');
      if (mode !== 'stale' || body.fileId !== 'sub') tree.target.find(f => f.fileId === body.fileId).fileName = body.newName;
    } else {
      assert.ok(path.endsWith('/delete_file'));
      deletes.push(...body.fileIds);
      tree.root = tree.root.filter(f => !body.fileIds.includes(f.fileId));
    }
    return { code: 0, data: {} };
  };
  const groups = await api.scan([src], { request, tmdb });
  groups[0].match = { id: 123, title: '目标', year: '2026' };
  const plan = api.makePlan(groups);
  const [item] = plan.items;
  assert.equal(plan.changed, 1);
  const base = item.newName.slice(0, -4);
  assert.deepEqual(Array.from(item.sidecars, side => side.newName), ['.srt', '.zh-Hans.forced.ASS', '_en.idx', '_en.sub', ' zh-Hans.srt'].map(s => base + s));
  for (mode of ['success', 'conflict', 'unknown', 'rename-unknown', 'stale', 'late', 'same-video']) {
    moves.length = deletes.length = renames.length = 0;
    tree.root = [src, folder(movie ? 'target' : 'show', item.folderName)];
    tree.show = [folder('target', item.seasonName)];
    tree.src = structuredClone(files);
    tree.target = [];
    if (mode === 'late') tree.src.push(file('late', '新字幕.idx'));
    if (mode === 'conflict') tree.target.push(file('other', base + '.srt', 'target'));
    if (mode === 'same-video') {
      tree.src.shift();
      item.file = file('video', item.newName, 'target');
      tree.target.push(structuredClone(item.file));
    }
    const result = await api.execute(plan, { request, parentId: 'root' });
    assert.equal(moves.length, mode === 'conflict' ? 0 : 1);
    assert.deepEqual(deletes, ['success', 'same-video'].includes(mode) ? ['src'] : []);
    if (['conflict', 'unknown', 'rename-unknown', 'stale'].includes(mode)) {
      assert.equal(result.failed, 1);
      if (mode === 'rename-unknown') assert.deepEqual(renames, ['video', 'sub']);
      else if (mode !== 'stale') assert.equal(renames.length, 0);
    } else {
      assert.equal(result.success, 1);
      assert.deepEqual(tree.target.map(f => f.fileName), [item.newName, ...item.sidecars.map(s => s.newName)]);
    }
  }
  tree.src = [video, file('long', stem + '.cut.mkv'), file('owned', stem + '.cut.ssa'),
    file('unrelated', stem + '0.srt'), file('orphan', stem + '.sub'), file('bad', stem + '.12345678901234567.ass'),
    file('dup', stem + '.dup.mkv'), file('dup2', stem + '.dup.mp4'), file('ambiguous', stem + '.dup.vtt'),
    folder('nested', 'Subs'), file('case', stem.toLowerCase() + '-EN.SUP')];
  tree.nested = [file('nested-sub', stem + '.ass', 'nested')];
  const entries = (await api.scan([src], { request, tmdb })).flatMap(g => g.entries);
  assert.deepEqual(Array.from(entries, e => [e.file.fileId, ...e.sidecars.map(s => s.file.fileId)]),
    [['video', 'case'], ['long', 'owned'], ['dup']]);
  const duplicate = structuredClone(groups);
  duplicate[0].entries[0].sidecars.push({ file: file('dup-sub', stem + '.SRT'), suffix: '.SRT' });
  assert.ok(api.makePlan(duplicate).error);
  if (movie) {
    tree.src.push(file('nfc', 'Café.mkv'), file('nfd', 'Cafe\u0301.pgs'));
    const [normalized] = await api.scan([tree.src.at(-2)], { request, tmdb });
    assert.equal(normalized.entries[0].sidecars[0].file.fileId, 'nfd');
    const direct = await api.scan([video], { request, tmdb });
    assert.deepEqual(Array.from(direct[0].entries[0].sidecars, s => s.file.fileId), ['case']);
  }
}
console.log('ok TV/movie subtitle association, preview, moves, conflict, unknown results and cleanup');
