import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cwd = process.cwd();
const prd = readFileSync(join(cwd, 'PRD.md'), 'utf8');
const lines = prd.split(/\r?\n/);

// Find §8 Architecture section
let inSection8 = false;
const checklist = [];
for (const line of lines) {
  if (line.startsWith('## 8. Architecture')) {
    inSection8 = true;
    continue;
  }
  if (inSection8 && line.startsWith('## ')) {
    break;
  }
  if (inSection8 && line.trim().startsWith('- ')) {
    checklist.push(line.trim().replace(/^-\s*/, ''));
  }
}

process.stdout.write('# Rewind v2.0.0-slice Acceptance Checklist (§8)\n\n');
if (checklist.length === 0) {
  process.stdout.write('(No checklist items found in PRD §8)\n');
  process.exit(1);
}
checklist.forEach((item, i) => {
  process.stdout.write(`[ ] ${i + 1}. ${item}\n`);
});
process.stdout.write('\n');
process.stdout.write('All items must be checked before tagging v2.0.0-slice.\n');