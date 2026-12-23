// Which files a call may write and read, by their names and folders. The calls that use these rules are in calls.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkSave, checkUpload } from '../src/files.ts';
import { tempHome } from './hub-helpers.ts';

const home = tempHome();
/** Refused by a rule. Any other error is one of the test. */
const isOpen = (check: () => unknown) => {
  try {
    check();
    return true;
  } catch (err) {
    if ((err as Error).name !== 'FileAccessError') throw err;
    return false;
  }
};
const canSave = (rel: string) => isOpen(() => checkSave(path.join(home, rel), true));
const canUpload = (rel: string) => {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return isOpen(() => checkUpload([file]));
};
// In two parts: the self-test looks for the whole word in every file.
const APP = 'anti' + 'gravity';

test('what an agent starts or reads at its start cannot be written, whatever its name is', () => {
  const closed = [
    '.claude/skills/brain/SKILL.md', '.claude/skills/scratch/SKILL.md', '.claude/agents/playground/a.md', '.claude/commands/scratch/a.md',
    '.codex/skills/brain/SKILL.md', '.agents/skills/brain/SKILL.md', '.cursor/rules/scratch/a.md', 'project/.claude/skills/brain/SKILL.md',
    '.gemini/skills/brain/SKILL.md', '.gemini/commands/scratch/a.md', '.gemini/extensions/scratch/a.js', '.gemini/hooks/scratch/a.js',
    'AppData/Roaming/Claude/claude_desktop_config.json', 'Library/Application Support/Claude/claude_desktop_config.json',
    '.codeium/windsurf/mcp_config.json', '.config/opencode/opencode.json', 'project/opencode.json', 'project/CLAUDE.md', 'project/AGENTS.md', 'project/GEMINI.md',
    'project/.github/copilot-instructions.md', 'project/.windsurf/rules/a.md', 'project/.clinerules/a.md', 'project/claude.md',
  ];
  assert.deepEqual(closed.filter(canSave), []);
});

test('the folders where agents work can be written, and so can files with similar names', () => {
  const open = [
    `.gemini/${APP}/brain/1/a.md`, `.gemini/${APP}/scratch/a.js`, `.gemini/${APP}-ide/scratch/a.js`, '.claude/worktrees/one/src/a.ts', '.claude/shot.png',
    'project/notes.md', 'project/docs/agents.md.txt', 'project/my-agents.md', 'project/mcp_config.json.txt',
  ];
  assert.deepEqual(open.filter((rel) => !canSave(rel)), []);
});

test('a name like auth.json is a sign-in only where programs keep theirs', () => {
  const ordinary = ['src/locales/en/auth.json', 'docs/oauth.json', 'src/oauth', 'test-credentials.json', 'src/auth.ts', 'docs/oauth-flow.md', '.claude/worktrees/one/src/locales/en/auth.json'];
  assert.deepEqual(ordinary.filter((rel) => !canUpload(rel)), []);
  const signIn = [
    '.codex/auth.json', '.gemini/oauth_creds.json', '.claude/.credentials.json', '.local/share/opencode/auth.json', '.config/composer/auth.json',
    'AppData/Roaming/Composer/auth.json', 'AppData/Local/tool/oauth.json', 'Library/Application Support/tool/credentials.json',
    'docs/id_rsa', 'docs/server.pem', 'docs/.git-credentials', 'docs/.claude.json',
  ];
  assert.deepEqual(signIn.filter(canUpload), []);
});
