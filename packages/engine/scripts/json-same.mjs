// Exits 0 when two JSON-lines files hold the same records in the same order, ignoring key order,
// whitespace and number spelling. Prints the first differing line number otherwise.
import fs from "node:fs";
import readline from "node:readline";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

const [leftPath, rightPath] = process.argv.slice(2);
const left = readline.createInterface({ input: fs.createReadStream(leftPath) })[Symbol.asyncIterator]();
const right = readline.createInterface({ input: fs.createReadStream(rightPath) })[Symbol.asyncIterator]();
let lineNumber = 0;
for (;;) {
  const [a, b] = await Promise.all([left.next(), right.next()]);
  lineNumber += 1;
  if (a.done && b.done) break;
  if (a.done || b.done || JSON.stringify(canonical(JSON.parse(a.value))) !== JSON.stringify(canonical(JSON.parse(b.value)))) {
    console.log(`differs at line ${lineNumber}`);
    process.exit(1);
  }
}
console.log(`same ${lineNumber - 1} records`);
