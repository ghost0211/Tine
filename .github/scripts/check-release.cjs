const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertTag, verifyAssets, assetSnapshot, targets } = require('./release.cjs');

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
