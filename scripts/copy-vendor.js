// Build step for Vercel: copy pdf.js (used to preview uploaded PDFs in the browser) into public/.
import fs from "node:fs";

const src = "node_modules/pdfjs-dist/build";
const dest = "public/vendor/pdfjs";
fs.mkdirSync(dest, { recursive: true });
for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"]) fs.copyFileSync(`${src}/${f}`, `${dest}/${f}`);
console.log(`copied pdf.js to ${dest}`);
