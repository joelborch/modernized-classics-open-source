import { access } from 'node:fs/promises';
import { bookFiles } from './generate-epubs.js';

for await (const { slug, epubPath, txtPath } of bookFiles()) {
  try {
    await access(epubPath);
    await access(txtPath);
  } catch (err) {
    throw new Error(`Missing outputs for ${slug}: ${err}`);
  }
}
