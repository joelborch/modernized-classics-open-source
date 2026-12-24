#!/usr/bin/env node
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const names = ['Ch`ien', 'P`ang', 'Ch`i', 'Ch`u', 'Ch`in', 'Ts`ao'];
const patterns: [RegExp, string, string][] = [
  ...names.map((name): [RegExp, string, string] => [new RegExp(name, 'g'), name.replace('`', "'"), name]),
  [/`([a-z]{1,2})\s+State/g, '$1 State', 'state patterns'],
  [/`([a-z]{1,3})\s+(?=[A-Z])/g, '$1 ', 'short words before caps'],
  [/(?<=\s)`([a-z]{1,3})(?=\s)/g, '$1', 'isolated short words'],
];
const code = /\b(function|var|const|let|return|if|else|class|import|export)\b/;

export class MarkdownFixer {
  private booksDir = join(process.cwd(), 'src/content/books');
  private fixCount = 0;
  private filesFixed = 0;

  private fixContent(content: string, filename: string): string {
    const count = content.match(/`/g)?.length;
    if (!count) return content;
    console.log(`  ${filename}: Found ${count} total backticks`);
    for (const [regex, replacement, desc] of patterns) {
      const matches = content.match(regex);
      if (!matches) continue;
      const sample = matches.slice(0, 3).join(', ') + (matches.length > 3 ? '...' : '');
      console.log(`  Found ${matches.length} ${desc} patterns: ${sample}`);
      content = content.replace(regex, replacement);
      this.fixCount += matches.length;
    }

    // Only the last backtick can be unpaired. Leave likely code lines alone.
    return content.split('\n').map(line => {
      if ((line.match(/`/g)?.length ?? 0) % 2 === 0 || code.test(line)) return line;
      this.fixCount++;
      const last = line.lastIndexOf('`');
      return line.slice(0, last) + line.slice(last + 1);
    }).join('\n');
  }

  fix() {
    console.log('🔧 Fixing markdown formatting issues...\n');
    const dirs = readdirSync(this.booksDir);
    console.log(`Found ${dirs.length} book directories: ${dirs.join(', ')}`);
    for (const slug of dirs) {
      const file = join(this.booksDir, slug, 'index.md');
      console.log(`Processing ${slug}...`);
      try {
        const original = readFileSync(file, 'utf8');
        console.log(`  Read ${original.length} characters from ${slug}`);
        const fixed = this.fixContent(original, slug);
        if (original === fixed) {
          console.log(`  No changes needed for ${slug}`);
          continue;
        }
        writeFileSync(file, fixed);
        this.filesFixed++;
        console.log(`✅ Fixed ${slug}/index.md`);
      } catch (error) {
        console.warn(`⚠️  Could not process ${file}: ${error}`);
      }
    }

    const rule = '='.repeat(50);
    console.log(`\n${rule}\n📊 MARKDOWN FIXING SUMMARY\n${rule}`);
    console.log(`Files processed: ${dirs.length}\nFiles modified: ${this.filesFixed}\nTotal fixes applied: ${this.fixCount}`);
    if (!this.fixCount) console.log('✨ No formatting issues found - all files are clean!');
    else {
      console.log(`🎉 Successfully fixed ${this.fixCount} formatting issues!`);
      console.log('\n💡 Your markdown is now consistent for both web and EPUB output.');
    }
    console.log(rule + '\n');
  }
}

new MarkdownFixer().fix();
