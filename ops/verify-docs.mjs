// Offline check. Exercise the actual navigation functions before comparing the human guide.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { integratedTabs } from '../web/desk-core.js';
import { nativeTabs } from '../desktop/src/desk-navigation.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8').replaceAll('\r\n', '\n');
const menu = read('docs/ui/README.md');
const catalog = new Map();
for (const line of menu.split('\n').filter(s => s.startsWith('| `'))) {
  const [key, group, title, scope, action] = line.split('|').slice(1).map(s => s.trim());
  const id = key.slice(1, -1);
  assert.ok(!catalog.has(id) && action && ['공통', '오너', '연구', '모의'].includes(scope), line);
  catalog.set(id, {group, title, scope});
}
const web = read('web/app.js').match(/const titles = \{([\s\S]*?)\n\};/)[1];
const labels = new Map(Array.from(web.matchAll(/^\s*(\w+): "([^"]+)"/gm), m => [m[1],m[2]]));
// Unlike the global heading, the chat page uses its own internal tabs.
const room = read('web/chat.js');
for (const [key, button] of Object.entries({ax:'axChatTab',reports:'axReportsTab',evidence:'ax-graph',preview:'ax-preview'})) {
  labels.set(key, room.match(new RegExp('id="'+button+'">([^<]+)<'))?.[1]);
}
for (const owner of [true, false]) for (const mode of ['paper','fixture','live']) {
  const rows = [...catalog].filter(([, {scope}]) => scope === '공통' || (owner &&
    (scope === '오너' || (scope === '연구' && mode !== 'live') || (scope === '모의' && mode === 'paper'))));
  const guide = rows.map(([key,{group,title}]) => [group,key,title]);
  assert.deepEqual(integratedTabs(owner,mode).flatMap(([group,keys]) =>
    keys.map(key => [group,key,labels.get(key)])), guide, 'web menu mismatch '+mode+' owner='+owner);
  assert.deepEqual(nativeTabs(owner,mode).flatMap(({group,tabs}) =>
    tabs.map(({id,title}) => [group,id,title])), guide, 'Windows menu mismatch '+mode+' owner='+owner);
  console.log(mode, owner ? 'owner' : 'viewer', guide.length);
}

// Follow relative Markdown paths from the entry points. Do not fetch external
// URLs or scan unrelated local drafts. Verify case even on Windows.
const visited = new Set();
const broken = [];
const entries = new Map();
let links = 0;
function walk(file) {
  if (visited.has(file)) return;
  visited.add(file);
  const markdown = read(file).replace(/^[ \t]*```[\s\S]*?^[ \t]*```[ \t]*$/gm, '');
  for (const [,link] of markdown.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    const path = link.split(/[?#]/)[0].trim();
    if (!path || /^(?:[a-z]+:|\/\/)/i.test(path)) continue;
    links++;
    const target = relative(root, resolve(root,dirname(file),decodeURIComponent(path)));
    let directory = root;
    try {
      for (const component of target.split(sep)) {
        if (!entries.has(directory)) entries.set(directory, new Set(readdirSync(directory)));
        if (!entries.get(directory).has(component)) throw Error('outside root, missing path or wrong case');
        directory = resolve(directory,component);
      }
      if (statSync(directory).isFile() && target.endsWith('.md')) walk(target);
    } catch (e) { broken.push(file+' -> '+link+' ('+e.message+')'); }
  }
}
walk('README.md');
for (const topic of ['architecture','data','data/kis','data/sec','data/dart','data/news','trading','performance','ax','ui','operations','review']) {
  const entry = resolve(root,'docs',topic,'README.md');
  assert.ok(visited.has(relative(root,entry)), 'unreachable guide '+topic);
}
console.log(visited.size+' Markdown files, '+links+' local links');
assert.equal(broken.length,0,broken.join('\n'));
