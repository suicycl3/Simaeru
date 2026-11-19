/**
 * 詳細の「インストール・起動」（src/renderer/src/components/InstallSection.tsx）のボタン。
 *   node tools/test-install-section.mjs
 * 描くだけ（ボタンは押さない。アンインストーラも起動しない）。
 */
import assert from 'node:assert/strict';
import { testBuild } from './test-support.mjs';

const build = testBuild();
try {
  // 部品と同じ React で描く（別々の React だとフックが使えない）
  const { InstallSection, createElement, renderToStaticMarkup } = build.loadSource(
    "export { default as InstallSection } from './src/renderer/src/components/InstallSection'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';"
  );
  const installation = (extra) => ({
    id: 1, productRef: 96, kind: 'linked_existing', installPath: 'D:\\Game\\lilim\\鳳凰戦姫 舞夢\\', executablePath: 'D:\\Game\\lilim\\鳳凰戦姫 舞夢\\sfa8.exe',
    uninstallKey: 'HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\鳳凰戦姫 舞夢 ソフト電池版_is1',
    displayName: '鳳凰戦姫 舞夢', version: '1.0', state: 'installed', linkedAt: 0, lastLaunchedAt: null, notes: null, ...extra
  });
  const render = (inst) =>
    renderToStaticMarkup(createElement(InstallSection, {
      product: { id: 96, title: '鳳凰戦姫 舞夢', category: 'game', workType: 'game', tags: [], linkCandidate: null, installation: inst },
      onChanged() {}
    }));
  const buttons = (html) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

  // 導入済みプログラムと紐付けたものだけ、アンインストールを出す
  const linked = render(installation({}));
  assert.ok(buttons(linked).includes('アンインストール'), buttons(linked).join(' / '));
  assert.ok(buttons(linked).includes('紐付けを外す'));
  assert.match(linked, /title="このソフトのアンインストーラを起動します（確かめてから）"/);
  // アンインストールの登録が分からない紐付け・「そのまま使う」などには出さない
  assert.ok(!buttons(render(installation({ uninstallKey: null }))).includes('アンインストール'));
  assert.ok(!buttons(render(installation({ kind: 'managed', uninstallKey: null, notes: 'そのまま使う（インストール不要）' }))).includes('アンインストール'));
  // DMM GAMES PLAYER のゲームは、DMM GAMES PLAYER から消してもらう
  const dgp = render(installation({ kind: 'dmm_game_player', executablePath: null, uninstallKey: 'dgp:AMAIN:sai_0008' }));
  assert.ok(!buttons(dgp).includes('アンインストール'));
  assert.ok(buttons(dgp).includes('DMM GAMES PLAYER を開く'));
  assert.match(dgp, /title="アンインストールは DMM GAMES PLAYER から行います"/);
  console.log('OK: the uninstall button is shown only for works linked to a registered Windows program; DGP works point to DMM GAMES PLAYER');
} finally {
  build.close();
}
