// Legger Content-Security-Policy inn i HTML-filene til statussiden før de publiseres (.github/workflows/site.yml).
// GitHub Pages kan ikke sette hoder, så regelen ligger i en <meta> først i <head>. De innebygde skriptene som er med i
// bygget, tillates med hash. Alt annet innebygd stoppes, også det som kommer fra GitHub mens siden vises.
//
// 'unsafe-eval' trengs fordi Sapper bruker eval for å finne ut om nettleseren er ny nok.
//
// Bruk: node scripts/add-csp.mjs <mappe>
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MARK = '<meta http-equiv="Content-Security-Policy"';

export function addCsp(html) {
  if (html.includes(MARK))
    throw new Error("Filen har allerede en Content-Security-Policy");
  const hashes = new Set();
  for (const [, attrs, code] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
  )) {
    if (/\bsrc\s*=/i.test(attrs)) continue;
    hashes.add(
      `'sha256-${createHash("sha256").update(code.replace(/\r\n?/g, "\n")).digest("base64")}'`,
    );
  }
  const policy = [
    "default-src 'none'",
    `script-src 'self' 'unsafe-eval' ${[...hashes].join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https://hofstad.net https://raw.githubusercontent.com https://icons.duckduckgo.com data:",
    "font-src 'self'",
    "connect-src 'self' https://api.github.com https://raw.githubusercontent.com",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
  let done = false;
  const out = html.replace(/<head\b[^>]*>/i, (head) => {
    done = true;
    return `${head}${MARK} content="${policy}">`;
  });
  if (!done) throw new Error("Fant ikke <head>");
  return out;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = process.argv[2];
  const files = dir
    ? readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".html"))
    : [];
  if (!files.length) {
    console.error(
      "Fant ingen HTML-filer. Bruk: node scripts/add-csp.mjs <mappe>",
    );
    process.exit(1);
  }
  for (const f of files)
    writeFileSync(join(dir, f), addCsp(readFileSync(join(dir, f), "utf8")));
  console.log(`La inn Content-Security-Policy i ${files.length} filer`);
}
