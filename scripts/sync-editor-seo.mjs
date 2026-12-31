// The published editor comes from a pinned revision. Keep its metadata in
// sync with main without replacing its scripts, styles or installation links.
import { readFileSync, writeFileSync } from 'node:fs';

const editorPath = process.argv[2];
const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const editor = readFileSync(editorPath, 'utf8');
const block = /<title>[^<]*<\/title>[\s\S]*?(?=<link rel="manifest")/;
const metadata = source.match(block)?.[0];
const current = editor.match(block)?.[0];
if (!metadata || !current || /<script\b(?! type="application\/ld\+json")|<style|<link(?! rel="canonical")/i.test(current + metadata)) {
  throw new Error('Unexpected editor head layout. Review metadata boundaries.');
}
writeFileSync(editorPath, editor.replace(block, () => metadata));

// The production editor is pinned. Apply the same PWA assets as classic at the site root.
import { copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
for (const file of ['ct-icon-v3-32.png','ct-icon-v3-180.png','ct-icon-v3-192.png','ct-icon-v3-512.png','ct-icon-v3-maskable-512.png','ct-favicon-v3.ico','favicon.ico','apple-touch-icon.png','icon-192.png','icon-512.png']) {
  copyFileSync(new URL('../public/' + file, import.meta.url), join(dirname(editorPath),file));
}
const manifestPath = join(dirname(editorPath),'manifest.webmanifest');
const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
manifest.icons = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url),'utf8')).icons;
writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
const updateLinks = s=>s.replace('href="./ct-icon-v3-180.png"','sizes="180x180" href="./apple-touch-icon.png?v=82"').replace(/href="\.\/(manifest.webmanifest|ct-icon-v3-32.png|ct-favicon-v3.ico)"/g,'href="./$1?v=82"');
writeFileSync(editorPath,updateLinks(readFileSync(editorPath,'utf8')));
