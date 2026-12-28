const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

function assertTag(tag, sha, remote) {
  const ref = 'refs/tags/' + tag;
  const refs = new Map(remote.trim().split('\n').filter(Boolean).map(line => {
    const [oid, name] = line.trim().split(/\s+/);
    return [name, oid];
  }));
  const commit = refs.get(ref + '^{}') ?? refs.get(ref);
  if (commit && commit !== sha) throw new Error(`Tag ${tag} points to ${commit}, build uses ${sha}`);
}

function checkTag(tag) {
  const remote = execFileSync('git', ['ls-remote', '--tags', 'origin',
    'refs/tags/' + tag, 'refs/tags/' + tag + '^{}'], { encoding: 'utf8' });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assertTag(tag, head, remote);
}

// Match by bytes because tauri-action can rename uploaded assets. Architecture
// is derived from the matrix job. macOS targets are temporarily disabled while
// GitHub Actions macOS runners are congested.
const targets = {
  'linux-x86_64': [['.AppImage', 'appimage'], ['.deb', 'deb']],
  'windows-x86_64': [['.exe', 'nsis'], ['.msi', 'msi']],
  // 'macos-aarch64': [['.dmg', null], ['.app.tar.gz', 'app']],
  // 'macos-x86_64': [['.dmg', null], ['.app.tar.gz', 'app']],
};

function digest(file) {
  if (!fs.statSync(file).size) throw new Error('Empty release asset ' + file);
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assetSnapshot(assets) {
  return JSON.stringify(assets
    .filter(a => !['latest.json', 'SHA256SUMS.txt'].includes(a.name))
    .map(a => [a.id, a.name, a.size, a.updated_at])
    .sort((a, b) => a[0] - b[0]));
}

function verifyAssets({ root = '.', assets, signed, version, repo, tag }) {
  const released = path.join(root, 'release-assets');
  const usable = assets.filter(a => !['latest.json', 'SHA256SUMS.txt'].includes(a.name));
  const hashes = new Map(usable.map(a => [a.name, digest(path.join(released, a.name))]));
  const platforms = {};
  const used = new Set();
  for (const [target, bundles] of Object.entries(targets)) {
    const dir = path.join(root, 'workflow-artifacts', 'release-artifacts-' + target);
    for (const [ext, installer] of bundles) {
      if (!signed && ext === '.app.tar.gz') continue;
      const files = fs.readdirSync(dir).filter(name => name.endsWith(ext));
      if (files.length !== 1) throw new Error(`Expected one ${target} ${ext} installer`);
      const source = path.join(dir, files[0]);
      const hash = digest(source);
      const asset = usable.find(a => a.name.endsWith(ext) && hashes.get(a.name) === hash && !used.has(a.name));
      if (!asset) throw new Error(`Missing or mismatched release asset for ${target} ${ext}`);
      used.add(asset.name);
      if (!signed || !installer) continue;
      const sig = source + '.sig';
      if (hashes.get(asset.name + '.sig') !== digest(sig)) {
        throw new Error('Missing or mismatched signature for ' + asset.name);
      }
      const signature = fs.readFileSync(sig, 'utf8').trim();
      if (!signature) throw new Error('Empty signature for ' + asset.name);
      const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset.name)}`;
      const platform = target.replace(/^macos-/, 'darwin-');
      platforms[platform + '-' + installer] = { signature, url };
      platforms[platform] ??= { signature, url };
    }
  }
  return signed ? { version, pub_date: new Date().toISOString(), platforms } : null;
}

module.exports = { assertTag, checkTag, verifyAssets, assetSnapshot, targets };
