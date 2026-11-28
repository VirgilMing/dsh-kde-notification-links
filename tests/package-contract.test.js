import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
const root=new URL('../',import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('package.json',root),'utf8'));
test('public identity is a calendar-versioned MIT DSH bundle with published resource exports',()=>{
 assert.equal(manifest.name,'dsh-kde-notification-links');assert.equal(manifest.license,'MIT');assert.notEqual(manifest.private,true);assert.match(manifest.version,/^[0-9]{4}[.][0-9]{1,2}[.][0-9]{1,2}$/);
 assert.equal(manifest.dsh.manifestVersion,1);assert.equal(manifest.dsh.client.immediately,true);assert.equal(manifest.dsh.client.platform,'web');assert.equal(manifest.repository.url,'git+https://github.com/VirgilMing/dsh-kde-notification-links.git');
 for(const key of ['.','./client','./package.json','./icon']){const resource=new URL(manifest.exports[key],root);assert.ok(resource.href.startsWith(root.href));assert.ok(existsSync(resource),key+' must exist');}
 assert.ok(manifest.files.includes('LICENSE'));assert.ok(manifest.files.includes('README.zh.md'));assert.ok(manifest.files.includes('docs'));
});
test('the lazy Client module identity matches the installable public package',()=>{
 let definition;vm.runInNewContext(readFileSync(new URL('client.js',root),'utf8'),{window:{__ModuleLoader__:{load:value=>{definition=value;}}}});assert.equal(definition.id,manifest.name);assert.equal(typeof definition.factory,'function');
});
test('the public bundle inserts only itself and never replaces upstream configuration',()=>{
 const patch=readFileSync(new URL(manifest.dsh.bundle.patch,root),'utf8');assert.match(patch,/^- insert:/m);assert.match(patch,/name: dsh-kde-notification-links/);assert.doesNotMatch(patch,/^- id: notify/m);assert.doesNotMatch(patch,/name: dsh-notify-plugin/);
 for(const line of patch.split('\n')){if(/profileName:|defaultBrowserDesktop:|browserExecutable:/.test(line))assert.match(line,/:[ ]*''[ ]*$/);}
});
test('packaged locale and icon resources are valid and contain no host-specific defaults',()=>{
 for(const lang of ['en','zh']){const locale=JSON.parse(readFileSync(new URL('locale/'+lang+'.json',root),'utf8'));assert.equal(typeof locale.meta.title,'string');assert.ok(locale.meta.description.length>20);}
 const svg=readFileSync(new URL('icon.svg',root),'utf8');assert.match(svg,/<svg/);assert.doesNotMatch(svg,/<script|foreignObject|<image|onload=/i);
 for(const file of ['index.js','cordis.patch.yml','package.json','locale/en.json','locale/zh.json']){const text=readFileSync(new URL(file,root),'utf8');assert.doesNotMatch(text,/[/]home[/]|userapp-Firefox-|default-release/);}
});
test('the MIT license and development lock are present without install/build scripts',()=>{
 const license=readFileSync(new URL('LICENSE',root),'utf8');assert.match(license,/MIT License/);assert.match(license,/Permission is hereby granted/);assert.ok(existsSync(new URL('pnpm-lock.yaml',root)));
 for(const name of ['preinstall','install','postinstall','prepare','prepack'])assert.equal(manifest.scripts?.[name],undefined);
});
