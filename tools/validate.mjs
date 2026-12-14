// CLI bridge for build.py. Use exactly the browser/server validator on stdin.
import {readFileSync} from 'node:fs';
import validation from '../js/validation.js';
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  validation.publishable(input);
  validation.offering(input.course);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
