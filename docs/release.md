# Releasing the companion

Releases are built by GitHub Actions ([.github/workflows/release.yml](../.github/workflows/release.yml))
when you push a tag. The build makes a **draft** release; nothing reaches pilots until you
publish it.

## Before the first release

### 1. Updater signing key (you generate and keep it)

Installed copies only accept updates signed with this key. Claude never creates, prints or
commits it.

1. On your own PC, in PowerShell:
   ```powershell
   cd "$HOME\Desktop\TD Warfare Companion\apps\companion"
   npx tauri signer generate -w "$HOME\.tauri\td-warfare-companion.key"
   ```
   Choose a password when asked. This writes the private key (`td-warfare-companion.key`)
   and the public key (`td-warfare-companion.key.pub`).
2. Back up the private key and its password somewhere offline (a password manager).
   **If you lose it, installed copies can never update again**; pilots would have to
   reinstall by hand.
3. In the GitHub repository → Settings → Secrets and variables → Actions:
   - Secret `TAURI_SIGNING_PRIVATE_KEY`: the **contents** of the `.key` file.
   - Secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password.
   - Variable `TDW_UPDATER_PUBKEY`: the contents of the `.key.pub` file. A public key is not secret.
   - Variable `TDW_SERVER_URL`: the TD Warfare server, e.g. `https://warfare.example.org`.
     It must be `https://`; the build refuses anything else.
4. Never put the private key in the repository. `.gitignore` ignores `*.key` as a safety net.

The workflow writes `tauri.release.conf.json` at build time with the public key and the
update feed `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`.
`requireSignedVersion` is on, so an old signed build can't be served as a "new" version.

### 2. Review CCP's third-party policy

Reviewed on 2026-12-29 against CCP's
[Third Party Policies](https://support.eveonline.com/hc/en-us/articles/8564030965660-Third-Party-Policies)
(updated 2023-04-25), the [EULA](https://support.eveonline.com/hc/en-us/articles/8413329735580-EVE-Online-End-User-License-Agreement)
(updated 2026-11-26), the [Developer License Agreement](https://developers.eveonline.com/license-agreement)
and the [Content Creation Terms](https://support.eveonline.com/hc/en-us/articles/8563917741084-EVE-Online-Content-Creation-Terms-of-Use)
(updated 2026-06-10). Findings:

- CCP sanctions no third-party software; it *may tolerate* tools that "simply enhance player
  enjoyment in a way that maintains fair gameplay", at the user's own risk. Client modification,
  cache scraping, packet sniffing and botting are forbidden. Log files aren't mentioned. The
  companion reads only Gamelogs text files and never touches the client, cache or network
  traffic, so it sits on the tolerated side. Keep it that way: no overlays, no input, no reading
  the cache or client memory, and don't market the live view as a tactical edge.
- The app must stay free and non-commercial (DLA 1.13, 4.1). Voluntary donations are allowed if
  nothing is held back for non-donors.
- Required texts, word for word, live in `apps/companion/src/strings.ts` (`legal`) and show in
  Settings → About: the DLA 7.1 proprietary notice and the Content Creation Terms disclaimer.
  The setup tells pilots it's at their own risk and who sees what they share (DLA 2.3(c)).
- The EVE application must be registered under your EVE account on developers.eveonline.com
  (which accepts the DLA). Keep that account's e-mail working: three unanswered CCP e-mails can
  suspend access (DLA 6.3).

Re-check these pages before each major release: CCP (now operating as Fenris Creations) updates
them without notice. Never describe the app as approved or endorsed by CCP.

### 3. App icon

Done: the pilot mascot (`apps/companion/src-tauri/icon-source.png`). To change it, run
`npx tauri icon path\to\icon.png` from `apps/companion`, then delete the generated `android/`
and `ios/` folders.

## Each release

1. Set the version in `apps/companion/src-tauri/tauri.conf.json` (and, to keep them in step,
   `apps/companion/package.json` and `src-tauri/Cargo.toml`).
2. Commit, then tag and push:
   ```powershell
   git tag v0.2.0
   git push origin v0.2.0
   ```
   The workflow fails if the tag and the version differ.
3. The workflow runs the type check, all tests (TypeScript, engine, end-to-end against the
   mock), builds the NSIS installer, signs the update bundle and creates a **draft** release
   with the installer, `.sig` files and `latest.json`.
4. Check the draft, edit the notes, and **publish** it. Installed copies check for updates
   at start and every six hours; they show "Version x is available" in the footer and install
   only when the pilot clicks it.

## Windows code signing (optional, not set up)

Without a code-signing certificate the installer works, but Windows SmartScreen shows
"Windows protected your PC" until pilots click **More info → Run anyway**. The updater's
own signature (above) is separate and always required.

To add one later, in `apps/companion/src-tauri/tauri.conf.json` under `bundle.windows`:

- **Certificate file / store** (OV or EV certificate): set `certificateThumbprint` and
  `timestampUrl` (for example your CA's RFC 3161 URL), and add a workflow step before
  "Build and draft the release" that imports the `.pfx` from a secret into the
  `Cert:\CurrentUser\My` store.
- **Cloud signing** (for example Azure Artifact Signing): set `signCommand` to the signing
  tool's command line, with `%1` for the file, and give the workflow the credentials it needs
  as secrets.

The workflow has a comment at the place where those secrets go.

## Building locally

```powershell
cd apps\companion
$env:TDW_SERVER_URL = "https://warfare.example.org"
npx tauri build            # installer in src-tauri\target\release\bundle\nsis\
```

A local build without `--config src-tauri/tauri.release.conf.json` has no update bundle and
never checks for updates.
