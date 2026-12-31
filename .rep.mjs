import fs from 'fs';
export function rep(file, a, b) { let s = fs.readFileSync(file, 'utf8'); const n = s.split(a).length - 1; if (n !== 1) throw new Error(file + ': ' + n + ' matches for ' + a.slice(0, 60)); fs.writeFileSync(file, s.replace(a, () => b)); }
