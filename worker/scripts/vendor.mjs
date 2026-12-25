// Kopierer skriftene fra node_modules til public/vendor/, så siden laster alt fra egen opprinnelse. Samme skrifter som
// wx og flights. public/vendor/ ligger ikke i git og lages før publisering (worker.yml) og før «npm run dev».
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p) => join(root, 'node_modules', p);
const out = join(root, 'public', 'vendor');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });

// Bare latin (dekker æ, ø og å) og vektene siden bruker. ?v= er en sum av innholdet, så en ny versjon får ny adresse.
const fonts = [
  ['Inter', '@fontsource/inter', 'inter', [400, 500, 600, 700]],
  ['Inter Tight', '@fontsource/inter-tight', 'inter-tight', [600, 700, 800]],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono', 'ibm-plex-mono', [500, 600]],
];
let css = '/* Laget av scripts/vendor.mjs fra @fontsource. Ikke rediger. */\n';
for (const [family, pkg, prefix, weights] of fonts) {
  for (const w of weights) {
    const file = `${prefix}-latin-${w}-normal.woff2`;
    cpSync(nm(`${pkg}/files/${file}`), join(out, 'fonts', file));
    const sum = createHash('sha256').update(readFileSync(join(out, 'fonts', file))).digest('hex').slice(0, 10);
    css += `@font-face{font-family:'${family}';font-style:normal;font-display:swap;font-weight:${w};src:url(./${file}?v=${sum}) format('woff2');}\n`;
  }
}
writeFileSync(join(out, 'fonts', 'fonts.css'), css);
console.log('vendor: kopierte skriftene til public/vendor/');
