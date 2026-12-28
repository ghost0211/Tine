# Tine Release Guide

This guide documents how maintainers version, sign, test, and publish multi-platform releases of **Tine** using `.github/workflows/release.yml`.

## 1. Version Bump Checklist

Before tagging a release, verify that the version is synchronized across all three manifests validated by CI (`verify` job):

1. `Cargo.toml` — `[workspace.package] version` (inherited by `crates/tine-git/Cargo.toml` and `src-tauri/Cargo.toml` via `version.workspace = true`).
2. `package.json` — `"version"`.
3. `src-tauri/tauri.conf.json` — `"version"`.

Additional release prep steps:

- Refresh `Cargo.lock` after changing `Cargo.toml`:
  ```bash
  cargo check --workspace
  ```
- Update `CHANGELOG.md`:
  - Move entries from `## [Unreleased]` under `## [X.Y.Z] - YYYY-MM-DD`.
  - Update the comparison links at the bottom of `CHANGELOG.md`.
  - Keep the heading format `## [X.Y.Z]` so `.github/workflows/release.yml` automatically extracts the release notes.
- Run local verification checks before tagging:
  ```bash
  pnpm typecheck && pnpm test
  cargo fmt --all -- --check
  cargo clippy --workspace --all-targets -- -D warnings
  cargo test --workspace
  ```
- Commit the version bump on `main` (e.g. `chore(release): prepare v1.0.0`) and push to `origin/main`.

## 2. Generating Tauri Updater Signing Keys

Tine uses Tauri 2's minisign-based updater signatures to verify downloaded update bundles before installation.

> **Already configured for official releases:** `plugins.updater.pubkey` (along with `endpoints` and `windows.installMode: "passive"`) is already embedded in `src-tauri/tauri.conf.json`. You only need to generate a new key pair when setting up a fork or rotating signing keys.

To generate a key pair on a trusted maintainer machine:

```bash
mkdir -p ~/.tauri && chmod 700 ~/.tauri
pnpm tauri signer generate --ci -w ~/.tauri/tine.key >/dev/null
chmod 600 ~/.tauri/tine.key
```

This writes two files:
- `~/.tauri/tine.key` — **Private key** (sensitive; keep outside the repository with `chmod 600` and NEVER commit to Git).
- `~/.tauri/tine.key.pub` — **Public key** (safe to embed in `src-tauri/tauri.conf.json`).

Passing `--ci` generates the key non-interactively with an empty password (omit `--ci` or pass `-p <PASSWORD>` if you want password-protected key encryption). Back up the private key file (and password, if set) in a secure secrets vault—losing the private key prevents existing installations from verifying future automatic updates.

## 3. GitHub Actions Secrets Setup (1-Step Activation)

Because `plugins.updater.pubkey` is already configured in `src-tauri/tauri.conf.json`, enabling signed in-app auto-updates in GitHub Actions only requires adding the private key secret.

In the GitHub repository, navigate to **Settings → Secrets and variables → Actions → New repository secret** and configure:

| Secret Name | Required | Value |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Optional (required for signed auto-updates) | Full contents of `~/.tauri/tine.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Optional | Password set during `pnpm tauri signer generate` (leave unset/empty if generated with `--ci`) |

Notes:
- `GITHUB_TOKEN` is injected automatically by GitHub Actions; the workflow scopes `contents: write` only to the release jobs.
- If `TAURI_SIGNING_PRIVATE_KEY` is **not** configured, `.github/workflows/release.yml` still builds and uploads all configured platform installers (Linux `.deb`/`.AppImage` and Windows `.msi`/NSIS `.exe`; macOS prebuilt installers are temporarily excluded from `v1.0.0` automated releases due to GitHub Actions macOS runner congestion) while skipping `.sig` generation and `latest.json`.

## 4. Configuring `src-tauri/tauri.conf.json` for Auto-Updates

`src-tauri/tauri.conf.json` already embeds the official updater public key (`plugins.updater.pubkey`), the GitHub Releases manifest endpoint, and `"windows": { "installMode": "passive" }`. If you rotate keys or fork Tine, update `plugins.updater.pubkey` with the trimmed contents of `~/.tauri/tine.key.pub`:

```json
{
  "bundle": {
    "createUpdaterArtifacts": false
  },
  "plugins": {
    "updater": {
      "pubkey": "<paste-contents-of-tine.key.pub>",
      "endpoints": [
        "https://github.com/ghost0211/Tine/releases/latest/download/latest.json"
      ],
      "windows": {
        "installMode": "passive"
      }
    }
  }
}
```

Why keep `"createUpdaterArtifacts": false` in `src-tauri/tauri.conf.json`?
- Local contributor builds (such as `pnpm tauri build --bundles deb`) succeed without needing `TAURI_SIGNING_PRIVATE_KEY`.
- When `TAURI_SIGNING_PRIVATE_KEY` is set, the workflow requires an embedded public key and enables `bundle.createUpdaterArtifacts`. Each build uploads its installers and signatures. The publish job creates one `latest.json` after verifying all matrix builds.

## 5. Dry-Run & Tagged Releases

### Dry-Run Release (Recommended Before Tagging)

Test the full verify → build matrix → checksums pipeline without publishing a live release or pushing a Git tag:

- **GitHub UI**: Open **Actions → Release → Run workflow**, explicitly check **`dry_run`** (`true` — it defaults to `false`), and choose `prerelease` as needed.
- **GitHub CLI**:
  ```bash
  gh workflow run release.yml -f dry_run=true -f prerelease=false
  ```

Dry-run behavior:
- Runs all `verify` checks and builds Linux (`ubuntu-22.04`) and Windows (`windows-latest`). (macOS `aarch64-apple-darwin` & `x86_64-apple-darwin` prebuilt installers are temporarily excluded from `v1.0.0` automated releases due to GitHub Actions macOS runner congestion; re-enable them in `.github/workflows/release.yml` and `.github/scripts/release.cjs` when ready.)
- Always creates an isolated **draft** GitHub Release (`vX.Y.Z-dry-run-<run_number>`) with installers and `SHA256SUMS.txt`, and attaches workflow artifacts for inspection.
- Keeps the GitHub Release in **draft** state (never touches or modifies a real `vX.Y.Z` draft or published release). Delete the temporary dry-run draft release after verifying.

### Production or Prerelease Tag

Create an annotated tag matching the bumped version and push it:

```bash
# Stable release
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin v1.0.0

# Prerelease (automatically marked as prerelease because the tag contains "-")
git tag -a v1.1.0-rc.1 -m "Release v1.1.0-rc.1"
git push origin v1.1.0-rc.1
```

For manual production runs and tag pushes, an existing tag must resolve to the build commit. The workflow checks this before cleaning a draft and again before publishing. When a manual run creates a tag, the release targets the build SHA.

Pipeline stages on tag push:
1. **`verify`**: Validates tag matches `Cargo.toml` (including workspace member crates), `package.json`, and `src-tauri/tauri.conf.json`, runs `pnpm typecheck`, `pnpm test`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo test --workspace` (with `TINE_REQUIRE_GIT_LFS=1`), then creates a draft GitHub Release (or reuses an existing draft for that tag after clearing stale assets).
2. **`build`**: Parallel matrix builds (`ubuntu-22.04` `.deb`/`.AppImage` and `windows-latest` `.msi`/NSIS `.exe`; macOS prebuilt installers are temporarily excluded for `v1.0.0` due to runner congestion) upload assets to that draft release via `tauri-apps/tauri-action@v1`.
3. **`publish`**: Compares draft assets against each matrix build by SHA-256, generates `SHA256SUMS.txt`, and extracts release notes from `CHANGELOG.md`. Signed builds also require matching signature files for each update package. The workflow rechecks the asset list before publishing. Run `node --test .github/scripts/check-release.cjs` locally to exercise the checks.

If a release build fails partway through, fix the issue and re-run the workflow — the existing draft release for that tag is cleaned of stale assets and reused safely.

## 6. Verifying `SHA256SUMS.txt`

Every release attaches a `SHA256SUMS.txt` file containing SHA-256 digests for all downloadable installers and updater archives.

Download the desired installer alongside `SHA256SUMS.txt` into the same folder, then verify:

- **Linux**:
  ```bash
  sha256sum -c --ignore-missing SHA256SUMS.txt
  ```
- **macOS**:
  ```bash
  shasum -a 256 -c --ignore-missing SHA256SUMS.txt
  ```
- **Windows (PowerShell)**:
  ```powershell
  $file = "Tine_1.0.0_x64-setup.exe"
  $actual = (Get-FileHash ".\$file" -Algorithm SHA256).Hash.ToLower()
  $expected = (Select-String -Path ".\SHA256SUMS.txt" -Pattern "  $([regex]::Escape($file))$").Line.Split(" ")[0]
  if ($actual -eq $expected) { "OK: $file" } else { throw "MISMATCH: expected $expected, got $actual" }
  ```

Note: `SHA256SUMS.txt` verifies manual download integrity; in-app automatic updates are independently verified using the minisign `.sig` files and the embedded `pubkey`.

## 7. Windows & macOS Code-Signing and Notarization Notes

Unsigned installers work for open-source distribution and testing, but OS security gates will warn users until code signing is configured.

### macOS (Developer ID Signing & Apple Notarization)

To eliminate Gatekeeper quarantine prompts on macOS:

1. Enroll in the Apple Developer Program and export a **Developer ID Application** certificate as a `.p12` file, then base64-encode it:
   ```bash
   base64 -i certificate.p12 | pbcopy
   ```
2. Add the following GitHub Actions secrets and wire them into the `build` job `env` on macOS:
   - `APPLE_CERTIFICATE` — base64-encoded `.p12` certificate
   - `APPLE_CERTIFICATE_PASSWORD` — `.p12` export password
   - `APPLE_SIGNING_IDENTITY` — e.g. `Developer ID Application: Your Name (TEAMID)`
   - Notarization via App Store Connect API key (recommended): `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH` (or `APPLE_ID`, `APPLE_PASSWORD` app-specific password, and `APPLE_TEAM_ID`).
3. Ensure `bundle.macOS.hardenedRuntime` remains `true` (Tauri 2 default) and `src-tauri/icons/icon.icns` is included for crisp macOS app/DMG icons.
4. For testing unsigned macOS builds locally, users can clear the quarantine attribute via `xattr -cr /Applications/Tine.app`.

### Windows (Authenticode Signing)

To eliminate Windows SmartScreen warnings on `.msi` and NSIS `.exe` installers:

1. Obtain a code-signing service compatible with CI (such as **Azure Trusted Signing**, **DigiCert KeyLocker**, or **SSL.com eSigner** — standard EV certificates require cloud/HSM signing in GitHub Actions).
2. Configure `bundle.windows.signCommand` (for CLI tools such as `trusted-signing-cli` or `signtool.exe` wrapper) or `bundle.windows.certificateThumbprint` with `digestAlgorithm: "sha256"`, `timestampUrl: "http://timestamp.digicert.com"`, and `tsp: true`.
3. Tauri automatically signs the application binary, NSIS installer, and MSI installer when signing is configured.

### Linux

`.deb` and `.AppImage` packages do not require OS-level code signing. Users can validate integrity via `SHA256SUMS.txt`, and AppImage in-app updates verify cryptographic `.sig` signatures via Tauri Updater.
