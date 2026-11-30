# ARIAN TERMINAL build and signing

This repository is an ARIAN-branded fork of Termux. It preserves the upstream GPL-3.0 license and source notices.

## Build (Automatic GitHub Actions APK)

Extract the downloaded source `.zip` directly into your GitHub repository root (so `.github/workflows/apk.yml` is at the top level) and push to GitHub, or push this entire project directly (root `.github/workflows/apk.yml` is already included), or click **Actions → Build ARIAN TERMINAL APK → Run workflow**.

- **Zero-config auto build**: Even without configuring any GitHub secrets, the workflow automatically compiles a clean, installable universal APK (`ARIAN-TERMINAL-v1.0.0-universal.apk`) using the included fallback key and uploads it under **Artifacts → ARIAN-TERMINAL-APK**.
- **Permanent release signing (optional, recommended for app updates)**: Add the 4 secrets below under **Settings → Secrets and variables → Actions → Repository secrets** so every build is signed with your persistent key. Push a `v*` tag to publish a GitHub Release as well.

## GitHub Actions secrets (optional for permanent updates)

Add these under **Settings → Secrets and variables → Actions → Repository secrets**:

- `KEYSTORE_BASE64`: Base64 of your private `.jks` file (single line)
- `KEYSTORE_PASSWORD`: keystore password
- `KEY_ALIAS`: key alias
- `KEY_PASSWORD`: key password

Generate a signing key locally (or export the pre-generated key from the ARIAN Android tab):

```sh
keytool -genkeypair -v -keystore arian-release.jks -alias arian -keyalg RSA -keysize 2048 -validity 10000
base64 -w 0 arian-release.jks > keystore-base64.txt
```

Copy the contents of `keystore-base64.txt` into `KEYSTORE_BASE64`. Never commit the `.jks` file, its Base64, or passwords. Keep at least two offline backups of the JKS and passwords; in-place updates must use the same signing key.

## Important bootstrap/package identity note

The Android app display name is `ARIAN TERMINAL`, but the application package identity remains `com.termux` in this first fork. Termux bootstrap binaries and paths in the upstream source are built around `/data/data/com.termux`; changing only the Android application ID would break bootstrap/runtime paths. A truly independent package ID needs a coordinated bootstrap rebuild and updates to all package/path constants, not a simple Gradle rename.

The app build downloads the matching prebuilt bootstrap ZIPs from the official Termux Packages releases; the separate 14 MB `termux-packages` source repository is not required just to compile this Android APK. Use that repository only when you intend to build/maintain your own package repository or bootstrap.

The first-run shell profile is installed only when the user's `~/.bashrc` or `~/.bash_profile` does not already exist. It provides a green ARIAN banner, green prompt, `c`/`cls`/`arian-clear` clear shortcuts, `arian-help`, `arian-info`, `arian-version`, `arian-banner`, and a red command-not-found message. Existing dotfiles are never overwritten. The terminal's default foreground and cursor are green; programs that emit ANSI red continue to appear red. Not every program's stderr is automatically red because Unix does not assign a universal color to stderr.

## Scope of this build

This fork includes ARIAN branding, green terminal defaults, first-run shell banner and smart helpers (`c`, `cls`, `arian-clear`, `arian-help`, `arian-info`, `arian-version`, `arian-banner`), launcher icon, and a signed GitHub Actions release workflow with `apksigner` signature verification. Full interactive workspace UI, AI coding agent, file manager, package console, and system monitor are also provided in the companion ARIAN TERMINAL Web Workstation.
