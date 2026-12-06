import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const JS_FILES = [
  'background.js',
  'lib/bilibili.js',
  'lib/dash.js',
  'lib/hls.js',
  'lib/md5.js',
  'lib/shared.js',
  'lib/wbi.js',
  'lib/util.js',
  'lib/youtube.js',
  'offscreen/offscreen.js',
  'popup/popup.js',
  'options/options.js',
];

test('manifest is MV3 with the expected minimal permissions', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.ok(Number(manifest.minimum_chrome_version) >= 116);

  assert.deepEqual(
    [...manifest.permissions].sort(),
    ['declarativeNetRequest', 'downloads', 'offscreen', 'scripting', 'storage', 'webRequest'],
  );
  assert.deepEqual(
    [...manifest.host_permissions].sort(),
    ['http://*/*', 'https://*/*'],
  );

  for (const forbidden of [
    'tabs',
    'activeTab',
    'cookies',
    'history',
    'webRequestBlocking',
    'clipboardRead',
  ]) {
    assert.ok(!manifest.permissions.includes(forbidden), `unexpected permission: ${forbidden}`);
  }
});

test('manifest does not inject content scripts or expose web-accessible resources', () => {
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(manifest.externally_connectable, undefined);
});

test('background, popup and options entry points exist', () => {
  assert.equal(manifest.background.type, 'module');
  assert.ok(existsSync(join(ROOT, manifest.background.service_worker)));
  assert.ok(existsSync(join(ROOT, manifest.action.default_popup)));
  assert.ok(existsSync(join(ROOT, manifest.options_ui.page)));

  for (const [size, relativePath] of Object.entries(manifest.icons)) {
    const file = join(ROOT, relativePath);
    assert.ok(existsSync(file), `missing icon: ${relativePath}`);
    const png = readFileSync(file);
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(png.readUInt32BE(16), Number(size), `width mismatch: ${relativePath}`);
    assert.equal(png.readUInt32BE(20), Number(size), `height mismatch: ${relativePath}`);
  }

  for (const relativePath of Object.values(manifest.action.default_icon)) {
    assert.ok(existsSync(join(ROOT, relativePath)));
  }
});

test('CSP allows only local scripts', () => {
  const csp = manifest.content_security_policy.extension_pages;
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|\*/);
});

test('HTML pages use only local external scripts and no inline handlers', () => {
  const pages = ['popup/popup.html', 'options/options.html', 'offscreen/offscreen.html'];
  for (const page of pages) {
    const html = readFileSync(join(ROOT, page), 'utf8');
    const pageDir = dirname(join(ROOT, page));

    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = match[1];
      const body = match[2].trim();
      assert.equal(body, '', `inline script in ${page}`);

      const src = /src="([^"]+)"/i.exec(attrs)?.[1];
      assert.ok(src, `script without src in ${page}`);
      assert.doesNotMatch(src, /^(?:https?:)?\/\//i, `remote script in ${page}`);
      assert.ok(existsSync(resolve(pageDir, src)), `missing script ${src} in ${page}`);
    }

    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `inline event handler in ${page}`);
    assert.doesNotMatch(html, /<(?:iframe|object|embed)\b/i, `embedded content in ${page}`);
  }
});

test('extension scripts contain no remote code or sync storage', () => {
  for (const file of JS_FILES) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    assert.doesNotMatch(source, /\beval\s*\(/, `eval in ${file}`);
    assert.doesNotMatch(source, /new\s+Function\s*\(/, `new Function in ${file}`);
    assert.doesNotMatch(source, /from\s+['"]https?:/i, `remote import in ${file}`);
    assert.doesNotMatch(
      source,
      /(?:fetch|import|Worker|EventSource|WebSocket)\s*\(\s*['"`]https?:/i,
      `remote request in ${file}`,
    );
    assert.doesNotMatch(source, /chrome\.storage\.sync/, `sync storage in ${file}`);
    assert.doesNotMatch(source, /document\.cookie/, `cookie access in ${file}`);

    // Allowed URL literals: webRequest filters and the Bilibili Referer set by
    // the temporary declarativeNetRequest rule.
    const allowedUrls = new Set([
      'http://*/*',
      'https://*/*',
      'https://www.bilibili.com/',
    ]);
    for (const match of source.matchAll(/['"`](https?:\/\/[^'"`]+)['"`]/g)) {
      assert.ok(
        allowedUrls.has(match[1]),
        `unexpected URL literal in ${file}: ${match[1]}`,
      );
    }
  }
});

test('every relative import points at an existing file', () => {
  for (const file of JS_FILES) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    const fileDir = dirname(join(ROOT, file));
    for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      assert.ok(existsSync(resolve(fileDir, match[1])), `missing import ${match[1]} in ${file}`);
    }
  }
});

test('vendored mediabunny is local, pinned and licensed', () => {
  const bundle = readFileSync(join(ROOT, 'vendor/mediabunny.min.mjs'), 'utf8');
  assert.ok(bundle.length > 500_000, 'mediabunny bundle looks truncated');
  assert.match(bundle, /Copyright \(c\) 2026-present, Vanilagy/);
  assert.doesNotMatch(bundle, /\beval\s*\(/);
  assert.doesNotMatch(bundle, /new\s+Function\s*\(/);
  assert.doesNotMatch(bundle, /from\s+['"]https?:/i);
  assert.doesNotMatch(bundle, /import\s*\(\s*['"]https?:/i);

  const license = readFileSync(join(ROOT, 'vendor/mediabunny.LICENSE'), 'utf8');
  assert.match(license, /Mozilla Public License Version 2\.0/);
  const notice = readFileSync(join(ROOT, 'NOTICE.md'), 'utf8');
  assert.match(notice, /mediabunny/i);
});

test('documented limitations stay in the source of truth', () => {
  const offscreen = readFileSync(join(ROOT, 'offscreen/offscreen.js'), 'utf8');
  assert.match(offscreen, /does not bypass DRM/);
  assert.match(offscreen, /AES-128/);
  assert.match(offscreen, /SAMPLE-AES/);
  assert.match(offscreen, /muxDashTracks/);
});
