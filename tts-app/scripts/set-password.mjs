// Asks for a password (typing hidden) and prints its hash for AUTH_PASSWORD_HASH.
// Usage: npm run set-password
// Uses the same settings lib/session.ts checks against.
import { randomBytes, scrypt } from 'node:crypto';
import readline from 'node:readline';

const N = 2 ** 15;
const r = 8;
const p = 1;
const KEYLEN = 32;

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => {
      if (!muted) rl.output.write(s);
    };
    rl.question(question, (answer) => {
      rl.output.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

const password = await askHidden('New password: ');
if (password.length < 12) {
  console.error('Please use at least 12 characters.');
  process.exit(1);
}
if ((await askHidden('Type it again: ')) !== password) {
  console.error('The two passwords did not match.');
  process.exit(1);
}

const salt = randomBytes(16);
const hash = await new Promise((resolve, reject) =>
  scrypt(password, salt, KEYLEN, { N, r, p, maxmem: 256 * N * r }, (e, key) => (e ? reject(e) : resolve(key))),
);
const value = ['scrypt', N, r, p, salt.toString('base64'), hash.toString('base64')].join(':');
console.log('\nAUTH_PASSWORD_HASH=' + value);
