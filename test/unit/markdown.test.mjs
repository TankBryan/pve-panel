import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown as md } from '../../web/shared/markdown.js';

test('headings, one to three levels', () => {
  assert.equal(md('# A\n## B\n### C'),
    '<h3 class="md-h1">A</h3><h4 class="md-h2">B</h4><h5 class="md-h3">C</h5>');
  assert.equal(md('#hashtag'), '<p>#hashtag</p>');
});

test('bold, italic, underline', () => {
  assert.equal(md('**b** *i* _j_ __u__ ***bi***'),
    '<p><strong>b</strong> <em>i</em> <em>j</em> <u>u</u> <strong><em>bi</em></strong></p>');
});

test('markers inside words, lone and escaped markers stay as written', () => {
  assert.equal(md('a_b_c 2*3*4 5 * 6 \\*x\\*'), '<p>a_b_c 2*3*4 5 * 6 *x*</p>');
});

test('lists, nested and numbered', () => {
  assert.equal(md('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  assert.equal(md('3. a\n4. b'), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(md('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
  assert.equal(md('- a\n  suite\n\ntexte'), '<ul><li>a<br>suite</li></ul><p>texte</p>');
});

test('HTML is never interpreted', () => {
  assert.equal(md('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(md('# <script>"\'&'), '<h3 class="md-h1">&lt;script&gt;&quot;&#39;&amp;</h3>');
  assert.equal(md('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
  assert.equal(md('\u00000\u0000'), '<p>0</p>');
});
