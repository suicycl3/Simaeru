/**
 * 画面の CSS の書き損じ（括弧の閉じ忘れ）。
 *   node tools/test-css.mjs
 *
 * 閉じ忘れがあると、そこから後ろの規則がまとめて効かなくなる（以前、統計の CSS の閉じ忘れで、
 * あとに足したレビュー欄などの見た目が丸ごと効いていなかった）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'src');
const files = fs.readdirSync(dir).filter((n) => n.endsWith('.css'));
assert.ok(files.length > 0);
for (const name of files) {
  // コメントと文字列の中の括弧は数えない
  const text = fs
    .readFileSync(path.join(dir, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  let depth = 0;
  let line = 1;
  const open = [];
  for (const ch of text) {
    if (ch === '\n') line++;
    else if (ch === '{') {
      depth++;
      open.push(line);
    } else if (ch === '}') {
      depth--;
      open.pop();
      assert.ok(depth >= 0, `${name}: ${line} 行目の } に対応する { がありません`);
    }
  }
  assert.equal(depth, 0, `${name}: { が閉じていません（コメントを除いて ${open.at(-1)} 行目あたり）`);
  console.log(`PASS ${name}`);
}
console.log('OK');
