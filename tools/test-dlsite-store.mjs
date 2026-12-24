import assert from 'node:assert/strict';
import { testBuild } from './test-support.mjs';
const build=testBuild();
try {
  const { parseDlsiteWorkPage: parse }=build.load('src/main/sites/dlsite/storeParse.ts');
  const row=(label,value)=>`<tr><th>${label}</th><td>${value}</td></tr>`;
  const meta=parse('<div itemprop="description">本文<br>続き &amp; 説明</div></div></div><table id="work_outline">'+row('販売日','2026年09月17日')+row('声優','<a>テスト声優</a>')+row('ジャンル','<a>音声</a><a>音声</a>')+row('ファイル容量','合計 1.5GB')+'</table>');
  assert.equal(meta.description,'本文\n続き & 説明'); assert.equal(meta.releasedAt,'2026-09-17'); assert.equal(meta.fileSizeText,'1.5GB');
  assert.ok(meta.creators.some(c=>c.role==='声優'&&c.name==='テスト声優')); assert.deepEqual(meta.tags,['音声']);
  const book=parse('<meta name="description" content="書籍の説明"><table id="work_outline">'+row('発売日','2026年1月2日')+'</table>');
  assert.equal(book.description,'書籍の説明'); assert.equal(book.releasedAt,'2026-01-02'); assert.deepEqual(book.creators,[]);
  const empty=parse(''); assert.equal(empty.description,null); assert.equal(empty.releasedAt,null); assert.deepEqual(empty.tags,[]);

  // 2026年11月ごろからの作り（Vue の空コメントと data-v- 属性が挟まる）
  const item=(label,value)=>`<div class="c-productInfo__item" data-v-1 data-v-2><dt class="c-productInfo__key" data-v-2>${label}</dt><dd class="c-productInfo__value" data-v-2><!--[-->${value}<!--]--></dd></div><!---->`;
  const link=(href,name)=>`<a href="${href}"><!--[-->${name}<!--]--></a>`;
  const section=(title,text)=>`<section class="c-productContent"><!--[-->${title?`<div class="headline"><h3 class="headline__title"><span>${title}</span></h3></div>`:''}<div class="c-productContent__text">${text}</div><!----></section>`;
  const now=parse('<meta name="description" content="短い説明"><style>.c-productInfoPc__list--outline .c-productSystemRequirements{}</style>'
    +'<dl class="c-productInfo__gridContext c-productInfoPc__list c-productInfoPc__list--maker" data-v-1>'+item('サークル名',link('/c','テストサークル'))+'</dl>'
    +'<dl class="c-productInfo__gridContext c-productInfoPc__list c-productInfoPc__list--outline" data-v-1>'
    +item('販売日',link('/d','2026年4月13日'))+item('シリーズ名',link('/s','シリーズA'))+item('シナリオ',link('/a','脚本A'))
    +item('声優',`<span>${link('/v1','声優A')}</span><span>${link('/v2','声優B')}</span>`)
    +item('ジャンル',link('/maniax/fsr/=/genre/497/','ASMR')+link('https://www.dlsite.com/home/genres/works?genrekey=2023award','特集です！'))
    +item('ファイル容量','<span><!---->4.08GB</span>')+'</dl>'
    +section('あらすじ','一行目<br />\n二行目 &amp; 続き')+section('','')+section('','クレジット')
    +'<div class="c-productInfo c-productSystemRequirements" data-v-1>'+item('ファイル容量','<span>9GB</span>')+item('CPU','<span>3GHz以上</span>')+'</div>'
    +'<div id="version_up"></div><div id="work_review">'+item('評価','5')+'</div>');
  assert.equal(now.releasedAt,'2026-04-13'); assert.equal(now.seriesName,'シリーズA'); assert.equal(now.fileSizeText,'4.08GB');
  assert.deepEqual(now.creators.map(c=>`${c.role}:${c.name}`),['シナリオ:脚本A','声優:声優A','声優:声優B']);
  assert.deepEqual(now.tags,['ASMR']); assert.deepEqual(now.spec,[{label:'CPU',value:'3GHz以上'}]);
  assert.ok(now.description.startsWith('あらすじ')); assert.match(now.description,/一行目\n二行目 & 続き/); assert.ok(now.description.endsWith('クレジット'));
  console.log('OK: DLsite description, metadata, deduplication, book, empty page');
} finally { build.close(); }
