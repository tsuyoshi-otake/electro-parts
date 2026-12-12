import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, describe, expect, it } from 'vitest';
import { manifestPath } from '../../src/publisher/contract.ts';
import { USERSCRIPT_VERSION } from '../../userscript/version.ts';

const home = new JSDOM(readFileSync('public/index.html', 'utf8'));
const history = new JSDOM(readFileSync('public/history.html', 'utf8'));
const page = home.window.document;
const archive = history.window.document;
afterAll(() => {
  home.window.close();
  history.window.close();
});

const hrefs = (root: ParentNode) => [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('public installation page', () => {
  it('leads with the store and userscript installs and retains the manual alternative', () => {
    const intro = page.querySelector('main > section')!;
    expect(hrefs(intro).slice(0, 2)).toEqual([
      'https://chromewebstore.google.com/detail/electronics-price-history/jklcjijjlombfgmagcbmfkjglomaiipj',
      'electronics-price-history.user.js',
    ]);
    expect(hrefs(page)).toEqual(expect.arrayContaining([
      'https://www.tampermonkey.net/', 'electronics-price-history-extension.zip', 'privacy.html',
      'https://www.exchangerate-api.com', 'state/state.json', 'https://github.com/tsuyoshi-otake/electro-parts',
    ]));
    expect(page.body.textContent).toContain('chrome://extensions');
    expect(page.body.textContent).toContain('自動更新されません');
  });

  it('labels the sample and describes its price and stock without depending on remote assets', () => {
    const example = page.querySelector('main > section figure')!;
    expect(example.querySelector('figcaption')?.textContent).toContain('サンプル');
    const chart = example.querySelector('svg[role="img"]')!;
    const labels = chart.getAttribute('aria-labelledby')!.split(/\s+/).map((id) => page.getElementById(id)?.textContent).join(' ');
    expect(labels).toContain('価格');
    expect(labels).toContain('在庫');
    expect(labels).toContain('架空');
    const summary = example.querySelector('dl')!;
    expect(summary.textContent).toContain('記録価格');
    expect(summary.textContent).toContain('在庫数');
    expect(summary.compareDocumentPosition(chart) & home.window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const doc of [page, archive]) {
      expect(doc.querySelector('script, iframe, [src], link[rel="stylesheet"], svg image')).toBeNull();
      expect(doc.querySelector('style')?.textContent).not.toMatch(/@import|url\(/i);
    }
  });

  it('separates active shops from archived records while keeping all six data links', () => {
    const stores = page.querySelector('#stores')!;
    const active = [...stores.querySelectorAll('li')].map((li) => li.textContent);
    expect(active).toHaveLength(5);
    for (const name of ['秋月電子通商', 'スイッチサイエンス', 'せんごくネット通販', 'M5Stack', 'Pimoroni']) {
      expect(active.some((text) => text?.includes(name))).toBe(true);
    }
    expect(stores.querySelector('p')?.textContent).toMatch(/KSY.*履歴のみ/);
    for (const id of ['akizuki', 'switch-science', 'sengoku', 'm5stack', 'pimoroni', 'ksy']) {
      expect(hrefs(page)).toContain(manifestPath(id));
    }
  });

  it('keeps the current release on the landing page and older notes in the linked archive', () => {
    expect(hrefs(page)).toContain('history.html');
    expect(hrefs(archive)).toContain('index.html');
    const versions = (doc: Document) => [...doc.querySelectorAll('h2')].flatMap((h) => h.textContent?.match(/^\d+\.\d+\.\d+/) ?? []);
    expect(versions(page)).toEqual([USERSCRIPT_VERSION]);
    const releases = versions(archive);
    expect(releases[0]).toBe(USERSCRIPT_VERSION);
    expect(releases).toEqual(expect.arrayContaining(['0.7.15', '0.7.14', '0.6.0', '0.5.0', '0.4.5']));
    for (const doc of [page, archive]) {
      for (const href of hrefs(doc)) {
        const [file, id] = (href ?? '').split('#');
        if (id) expect((file === 'index.html' ? page : doc).getElementById(id), href ?? '').not.toBeNull();
      }
    }
  });
});
