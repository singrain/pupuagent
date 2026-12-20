import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const destination = process.argv[2];
const files = execFileSync('git', ['ls-files', '-z', '--', 'harness'], {encoding:'utf8'}).split('\0');
for (const file of files) {
  if (!file || file.startsWith('harness/test/') || file === 'harness/Dockerfile' || file === 'harness/.dockerignore') continue;
  const target = join(destination, file.slice('harness/'.length));
  mkdirSync(dirname(target), { recursive:true });
  copyFileSync(file, target);
}
