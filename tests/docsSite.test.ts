import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BANNED_TERM_RE = /\bWave\s+\d+[A-Za-z]?\b|Variant A1|Option A trunk|Pillar 1|Send to Mobile/i;
const DELETED_DOC_RE = /\b(?:SPECIFICATIONS|USER_GUIDE|USE_CASES)\.md\b/;
const CANONICAL_PREFIX = 'https://projects.oaworkbench.org/too-many-tabs-open/';

const DELETED_DOCS = [
  'docs/SPECIFICATIONS.md',
  'docs/USER_GUIDE.md',
  'docs/USE_CASES.md',
] as const;

const LEAN_REPO_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'AGENTS.md',
  'CHANGELOG.md',
  'docs/ARCHITECTURE.md',
  'docs/WORKFLOWS.md',
] as const;

const REQUIRED_SITE_FILES = [
  'index.html',
  'docs/index.html',
  '404.html',
  'search-index.json',
  'llms.txt',
  '.nojekyll',
] as const;

interface SearchIndexEntry {
  id: string;
  title: string;
  summary: string;
  section: string;
  scope: string;
  pillar: string;
  project: string;
  path: string;
  url: string;
  keywords: string[];
}

interface SearchIndexManifest {
  version: string;
  project: string;
  projectTitle: string;
  release: string;
  items: SearchIndexEntry[];
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function extractArrayLiteral(source: string, key: string): string[] {
  const match = new RegExp(`\\b${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(source);
  if (!match || match[1] === undefined) return [];
  return Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g), (m) => m[1] ?? '');
}

describe('docs, OAW site, staging script, and Pages workflow', () => {
  it('removes legacy monolith docs and keeps the 6 lean docs free of banned terms', () => {
    for (const rel of DELETED_DOCS) {
      expect(existsSync(resolve(ROOT_DIR, rel)), `${rel} should not exist`).toBe(false);
    }
    for (const rel of LEAN_REPO_DOCS) {
      const full = resolve(ROOT_DIR, rel);
      expect(existsSync(full), `${rel} should exist`).toBe(true);
      const text = readFileSync(full, 'utf8');
      expect(text, `${rel} contains banned label`).not.toMatch(BANNED_TERM_RE);
      expect(text, `${rel} references deleted doc`).not.toMatch(DELETED_DOC_RE);
    }
  });

  it('provides required site/ files and a valid OAW federated search-index.json', () => {
    for (const rel of REQUIRED_SITE_FILES) {
      expect(existsSync(resolve(ROOT_DIR, 'site', rel)), `site/${rel} missing`).toBe(true);
    }
    const raw = readFileSync(resolve(ROOT_DIR, 'site/search-index.json'), 'utf8');
    const manifest = JSON.parse(raw) as SearchIndexManifest;
    expect(manifest.version).toBe('1');
    expect(manifest.project).toBe('too-many-tabs-open');
    expect(manifest.projectTitle).toBe('Too Many Tabs Open');
    expect(manifest.release).toBe('0.8.0');
    expect(Array.isArray(manifest.items)).toBe(true);
    expect(manifest.items.length).toBeGreaterThanOrEqual(20);
    expect(manifest.items.length).toBeLessThanOrEqual(30);

    const ids = new Set<string>();
    for (const item of manifest.items) {
      expect(item.id.trim().length).toBeGreaterThan(0);
      expect(ids.has(item.id), `duplicate search id ${item.id}`).toBe(false);
      ids.add(item.id);
      expect(item.title.trim().length).toBeGreaterThan(0);
      expect(item.summary.trim().length).toBeGreaterThan(0);
      expect(item.section.trim().length).toBeGreaterThan(0);
      expect(item.scope).toBe('projects');
      expect(item.pillar).toBe('Projects');
      expect(item.project.trim().length).toBeGreaterThan(0);
      expect(item.path.trim().length).toBeGreaterThan(0);
      expect(item.url.startsWith(CANONICAL_PREFIX)).toBe(true);
      expect(Array.isArray(item.keywords) && item.keywords.length > 0).toBe(true);
    }
  });

  it('triggers GitHub Pages workflow only on main branch push and workflow_dispatch', () => {
    const workflow = readFileSync(resolve(ROOT_DIR, '.github/workflows/pages.yml'), 'utf8');
    expect(workflow).toMatch(/branches:\s*\[\s*["']?main["']?\s*\]/);
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).not.toMatch(/\btags\s*:/);
    expect(workflow).not.toMatch(/["']v\*/);
    expect(workflow).toContain('python3 scripts/stage_pages.py --out _site --check');
  });

  it('keeps exact MV3 permissions and passes stage_pages.py --check into a temp directory', () => {
    const wxtConfig = readFileSync(resolve(ROOT_DIR, 'wxt.config.ts'), 'utf8');
    const permissions = extractArrayLiteral(wxtConfig, 'permissions');
    const hostPermissions = extractArrayLiteral(wxtConfig, 'host_permissions');
    expect(permissions).toEqual([
      'tabs',
      'tabGroups',
      'storage',
      'sidePanel',
      'bookmarks',
      'alarms',
      'favicon',
    ]);
    expect(permissions).not.toContain('aiLanguageModelOriginTrial');
    expect(hostPermissions).toEqual(['https://generativelanguage.googleapis.com/*']);

    const tmpOut = mkdtempSync(join(tmpdir(), 'tmto-stage-'));
    try {
      const output = execFileSync(
        'python3',
        ['scripts/stage_pages.py', '--out', tmpOut, '--check'],
        { cwd: ROOT_DIR, encoding: 'utf8' },
      );
      expect(output).toContain('check passed');
      expect(existsSync(join(tmpOut, '.nojekyll'))).toBe(true);
      expect(existsSync(join(tmpOut, 'images', 'live-tabs-dark.png'))).toBe(true);
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('keeps built extension output free of site/ HTML and documentation assets', () => {
    const buildDir = resolve(ROOT_DIR, '.output/chrome-mv3');
    if (!existsSync(buildDir)) return;
    const forbiddenNames = new Set([
      'oaw_tokens.css',
      'oaw_search.js',
      'search-index.json',
      'llms.txt',
      '404.html',
    ]);
    const files = listFilesRecursive(buildDir);
    for (const file of files) {
      const name = file.split('/').pop() ?? '';
      expect(forbiddenNames.has(name), `unexpected site file in bundle: ${file}`).toBe(false);
    }
  });
});
