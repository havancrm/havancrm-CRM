// Give the HTML, service worker and entire browser module graph one release version.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
let hash = ''; try { hash = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
const v = process.env.APP_VERSION || `${pkg.version}${hash ? '+' + hash : '+local'}`;
const sub = (f, re, rep) => { const s = fs.readFileSync(f, 'utf8'); const n = s.replace(re, rep); if (n !== s) fs.writeFileSync(f, n); };
sub('public/js/version.js', /VERSION = '[^']*'/, `VERSION = '${v}'`);
sub('public/sw.js', /const VERSION = '[^']*'/, `const VERSION = '${v}'`);
sub('public/index.html', /\?v=[^"']*/g, `?v=${v}`);
const moduleQuery = '?v=' + encodeURIComponent(v);
const localImport = /(\b(?:from|import)\s*)(['"])(\.{1,2}\/[^'"?]+\.js)(?:\?v=[^'"]*)?\2/g;
for (const file of fs.readdirSync('public/js', { recursive: true })) {
  if (!file.endsWith('.js')) continue;
  sub(path.join('public/js', file), localImport, (_, keyword, quote, specifier) => {
    return keyword + quote + specifier + moduleQuery + quote;
  });
}
// server reports the same version (checked by tests)
sub('src/server/index.js', /const VERSION = '[^']*'/, `const VERSION = '${v}'`);
console.log('stamped', v);
