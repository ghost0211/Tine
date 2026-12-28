const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertTag,
  verifyAssets,
  assetSnapshot,
  targets,
  findReusableDraft,
  buildReleasePayload,
  assertDraftRelease,
  assertFinalizedRelease,
} = require('./release.cjs');

test('detects replacements after verification independent of listing order', () => {
  const a = { id: 1, name: 'Tine.deb', size: 123 };
  const b = { id: 2, name: 'Tine.exe', size: 456 };
  const checked = assetSnapshot([a, b]);
  assert.equal(assetSnapshot([b, a, {name: 'latest.json'}, {name: 'SHA256SUMS.txt'}]), checked);
  assert.notEqual(assetSnapshot([a, {...b, id: 3}]), checked);
  assert.notEqual(assetSnapshot([b]), checked);
});

test('checks lightweight and peeled tags against the build commit', () => {
  const ref = 'refs/tags/v1.0.0';
  const check = output => assertTag('v1.0.0', 'head', output);
  check('');
  check('head\t' + ref);
  check('tag\t' + ref + '\nhead\t' + ref + '^{}');
  assert.throws(() => check('old\t' + ref), /points to/);
  assert.throws(() => check('tag\t' + ref + '\nold\t' + ref + '^{}'), /points to/);
});

for (const signed of [true, false]) {
  test('requires each matrix build and matching release bytes, signed=' + signed, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tine-release-'));
    t.after(() => fs.rmSync(root, {recursive:true,force:true}));
    const released = path.join(root, 'release-assets');
    fs.mkdirSync(released);
    const assets = [];
    for (const [target, bundles] of Object.entries(targets)) {
      const dir = path.join(root, 'workflow-artifacts', 'release-artifacts-' + target);
      fs.mkdirSync(dir, { recursive:true });
      for (const [ext, installer] of bundles) {
        if (!signed && ext === '.app.tar.gz') continue;
        for (const suffix of signed && installer ? ['', '.sig'] : ['']) {
          const name = target + ext + suffix;
          fs.writeFileSync(path.join(dir, 'Tine' + ext + suffix), name);
          fs.writeFileSync(path.join(released, name), name);
          assets.push({name});
        }
      }
    }
    const verify = () => verifyAssets({root, assets, signed, version:'1.0.0', repo:'example/Tine', tag:'v1.0.0'});
    const result = verify();
    if (signed) {
      if (targets['macos-aarch64']) {
        assert.ok(result.platforms['darwin-aarch64'].url.endsWith('aarch64.app.tar.gz'));
      }
      assert.ok(result.platforms['windows-x86_64'].url.endsWith('.exe'));
      assert.ok(result.platforms['windows-x86_64-msi'].url.endsWith('.msi'));
      assert.ok(result.platforms['linux-x86_64'].url.endsWith('.AppImage'));
      assert.ok(result.platforms['linux-x86_64-deb'].url.endsWith('.deb'));
      const signature = assets.pop();
      assert.throws(verify, /signature/);
      assets.push(signature);
    } else assert.equal(result,null);
    fs.writeFileSync(path.join(released, 'windows-x86_64.msi'), 'wrong build');
    assert.throws(verify, /mismatched/);
    fs.rmSync(path.join(root,'workflow-artifacts','release-artifacts-linux-x86_64','Tine.deb'));
    assert.throws(verify, /Expected one/);
  });
}

test('buildReleasePayload always includes a non-empty tag_name', () => {
  const payload = buildReleasePayload({
    tagName: 'v1.0.0',
    targetCommitish: 'abc1234',
    name: 'Tine v1.0.0',
    body: 'Notes',
    prerelease: false,
    draft: true,
  });
  assert.deepEqual(payload, {
    tag_name: 'v1.0.0',
    target_commitish: 'abc1234',
    name: 'Tine v1.0.0',
    body: 'Notes',
    prerelease: false,
    draft: true,
  });
  for (const badTag of [undefined, null, '', '   ']) {
    assert.throws(
      () => buildReleasePayload({ tagName: badTag, targetCommitish: 'abc', name: 'Tine', body: '', prerelease: false, draft: true }),
      /non-empty tag_name/
    );
  }
});

test('findReusableDraft prefers exact tag match and recovers untagged drafts by exact release name', () => {
  const published = { id: 1, draft: false, tag_name: 'v1.0.0', name: 'Tine v1.0.0' };
  const otherDraft = { id: 2, draft: true, tag_name: 'v0.9.0', name: 'Tine v1.0.0' };
  const dryRunDraft = { id: 3, draft: true, tag_name: '', name: 'Tine v1.0.0 (Dry Run #1)' };
  const emptyTagDraft = { id: 4, draft: true, tag_name: '', name: 'Tine v1.0.0' };
  const untaggedSlugDraft = { id: 5, draft: true, tag_name: 'untagged-a1b2c3d4', name: 'Tine v1.0.0' };
  const exactDraft = { id: 6, draft: true, tag_name: 'v1.0.0', name: 'Tine v1.0.0' };

  assert.equal(findReusableDraft([published, otherDraft, dryRunDraft], 'v1.0.0', 'Tine v1.0.0'), null);
  assert.equal(findReusableDraft([published, otherDraft, emptyTagDraft], 'v1.0.0', 'Tine v1.0.0'), emptyTagDraft);
  assert.equal(findReusableDraft([published, untaggedSlugDraft], 'v1.0.0', 'Tine v1.0.0'), untaggedSlugDraft);
  assert.equal(findReusableDraft([emptyTagDraft, untaggedSlugDraft, exactDraft], 'v1.0.0', 'Tine v1.0.0'), exactDraft);
});

test('assertDraftRelease and assertFinalizedRelease emit full diagnostics on mismatch', () => {
  assertDraftRelease({ id: 42, draft: true, tag_name: 'v1.0.0' }, 'v1.0.0', { releaseId: '42', stage: 'build' });

  assert.throws(
    () => assertDraftRelease({ id: 42, draft: true, tag_name: '' }, 'v1.0.0', { releaseId: '42', stage: 'build' }),
    /Draft changed during build \(draft=true, tag_name="", expected="v1\.0\.0", release_id=42\)/
  );
  assert.throws(
    () => assertDraftRelease({ id: 42, draft: true, tag_name: 'untagged-deadbeef' }, 'v1.0.0', { releaseId: '42', stage: 'verify' }),
    /Draft changed during verify \(draft=true, tag_name="untagged-deadbeef", expected="v1\.0\.0", release_id=42\)/
  );
  assert.throws(
    () => assertDraftRelease({ id: 42, draft: false, tag_name: 'v1.0.0' }, 'v1.0.0', { releaseId: '42', stage: 'build' }),
    /Draft changed during build \(draft=false, tag_name="v1\.0\.0", expected="v1\.0\.0", release_id=42\)/
  );

  assertFinalizedRelease(
    { id: 42, draft: false, tag_name: 'v1.0.0' },
    { expectedTag: 'v1.0.0', expectedDraft: false, releaseId: '42' }
  );
  assertFinalizedRelease(
    { id: 42, draft: true, tag_name: 'v1.0.0-dry-run-3' },
    { expectedTag: 'v1.0.0-dry-run-3', expectedDraft: true, releaseId: '42' }
  );
  assert.throws(
    () => assertFinalizedRelease({ id: 42, draft: true, tag_name: 'v1.0.0' }, { expectedTag: 'v1.0.0', expectedDraft: false, releaseId: '42' }),
    /Finalized release mismatch \(draft=true, expected_draft=false, tag_name="v1\.0\.0", expected="v1\.0\.0", release_id=42\)/
  );
});

test('release workflow passes tag_name via buildReleasePayload on every release mutation and locks tauri-action to draft uploads', () => {
  const workflowPath = path.join(__dirname, '..', 'workflows', 'release.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const mutationCalls =
    workflow.match(/ghApi\(\s*`repos\/\$\{repo\}\/releases[^`]*`,\s*'(?:POST|PATCH)'\s*,\s*[^\n]+/g) || [];
  assert.equal(mutationCalls.length, 4, 'expected 4 release POST/PATCH calls (dry-run, reuse, create, finalize)');
  for (const call of mutationCalls) {
    assert.match(call, /buildReleasePayload\(/, 'every release POST/PATCH must use buildReleasePayload so tag_name is never omitted');
  }
  assert.match(workflow, /uses:\s*tauri-apps\/tauri-action@v1[\s\S]*?releaseId:[\s\S]*?releaseDraft:\s*true[\s\S]*?uploadUpdaterJson:\s*false/);
});
