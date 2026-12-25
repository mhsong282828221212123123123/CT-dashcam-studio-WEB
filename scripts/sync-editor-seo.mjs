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
