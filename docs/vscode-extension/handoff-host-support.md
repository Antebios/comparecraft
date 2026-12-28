# VS Code host support handoff

## Status

**Implemented on `feature/vscode-workspaces` and verified on Linux and in CI on
Linux, Windows and macOS (2026-11-28); Copy to Right/Left in folder panels added
2026-11-29; desktop parity in every environment (folder operations, Folder Sync
and Merge, reports, snapshots, external tools, folders and reports without the
helper, sessions per machine, Open VSX publishing) added 2026-11-29 and verified
on Linux; in CI, run 46333342153 (`712d2c0`) passed every job on Linux, Windows
and macOS after the Windows test fix (H035). The two runs after it failed the
macOS and Windows packaged host tests on a race that left a closed panel's
folder copies behind (H038); with that fix, run 46346109134 (`ae2d467`) passed
every job but Test (darwin-arm64), which hit VS Code's global state race
(H039, fixed; awaiting the next CI run). Not merged or released.**
The branch was rebased onto `main` at `7ee0131` and is open as pull request #22.
Its commits:

| Commit | Content |
|---|---|
| `f00d52a`, `538b72e` | Manual page draft, this plan and handoff (2026-10-28) |
| `56b1c8b` | Cargo features: desktop app, Tauri-free `native` helper, WebAssembly engine; shared `protocol.rs` |
| `ffa1642` | Extension: shared activation, browser entry, policy, engine router, URI-aware resources, virtual folder copies, manifest |
| `bb1a9be` | Webview follows host capabilities (desktop app, OS reveal, Restricted Mode note) |
| `f15700d` | Tests for virtual workspaces, Restricted Mode and VS Code for the Web; read-only provider and partial copy fixes |
| `1524d58` | Platform VSIX packages with the bundled helper; CI |
| `67d399d` | Remote smoke tests over Remote-SSH and Dev Containers |
| `9fc51b5` | Removed the view-method table the engine router replaced |
| `bddc16c` | CI attaches the VSIX packages and Linux helpers to releases |
| `3442b6c`, `ead3947` | Documentation and this handoff |
| `e9e76cb` | `test:remote` removes its profile only after VS Code has exited |
| `b5b66ed` | Shorter Restricted Mode test profile path, for macOS's socket path limit (CI evidence in the next commit) |
| `04a66f1` | `scripts/create-test-folders.sh`: sample folders for manual testing in any environment |
| `84eb982` | Copy to Right/Left in folder panels, locally and in remote windows (H022) |
| `e5c10df` | Remote smoke test terminates a remote extension host VS Code left running, then checks the helper ended (H023) |
| `43a04a9` | This handoff: Copy to Right/Left and CI results |
| `6f161db`, `6c047c7` | Folder file operations in every environment, with trash per host; review fixes (H024) |
| `2ef99e2` | Folder Sync (H025) |
| `6ea2cb5` | Folder Merge (H026) |
| `31bfcda` | Reports (H027) |
| `ea59d9e` | Folder snapshots (H028) |
| `4211b42` | Folders without the helper: WebAssembly tree methods, VS Code for the Web (H029) |
| `8d49e63` | External tools and Open with Default Application (H030) |
| `bfa5321` | Reports without the helper (H027) |
| `1b73849` | Saved sessions remember their machine (H031) |
| `392e91c` | Open VSX publishing job (H032) |
| `2f856c1` | Remote smoke test of the new features; sessions identified by host (H033) |
| `abd0d18` | Documentation of the parity work |
| `1745aea` | Windows CI: platform-safe folder tree fixture and Folder Merge path assertion (H035) |

The plan is [host-support-plan.md](host-support-plan.md); owner decisions are in
[decisions.md](decisions.md#host-support). The local extension's own history and
evidence remain in [handoff.md](handoff.md). This file is repository-tracked so
work can resume from a clean checkout on another computer; keep it current with
code changes.

What remains (see [Next actions](#next-actions)): a CI run with the global
state fix (H039) that also runs the folder copy check (H038) on macOS; the
[manual checklists](#manual-checklists) for
WSL, Remote-SSH to Windows hosts and openvscode-server; host tests of the Arm64 Linux/Windows,
Intel macOS and Alpine packages; and a manual try in the Remote-SSH window that
showed no copy commands.

## Task ledger

Statuses: `pending`, `in_progress`, `blocked`, `done`. A task is `done` only
when its evidence is recorded. Planning is not implementation evidence.

| Task | Phase | Status | Evidence (see the log below) |
|---|---|---|---|
| H001 | H0 | done | Source inventory in the plan (2026-10-28) |
| H002 | H0 | done | WebAssembly engine from the real modules; parity with the helper on all engine fixtures; runs in VS Code for the Web |
| H003 | H0 | done | Remote-SSH and Dev Containers windows activate the extension remotely with the bundled helper |
| H004 | H1 | done | `activate.ts` with Node and browser platforms; browser bundle contains only `require("vscode")` (enforced by `build-web.cjs`) |
| H005 | H1 | done | URI-aware paths, `FileAccess`, provider reads and document writes with stale guards, bounded virtual folder copies with cleanup |
| H006 | H1 | done | `policy.ts` with unit tests; enforced in commands, controller, panel requests and webview capabilities |
| H007 | H2 | done (SSH, Dev Containers) | Remote extension placement, activation, webview, storage and helper lifecycle in both remote smoke tests; WSL is H019 |
| H008 | H2 | done (SSH, Dev Containers) | Platform packages bundle the helper; `checkBackend` reports it; helper-only Linux archives in CI; WSL is H019 |
| H009 | H2 | done (SSH, Dev Containers) | Remote text, folder and Git comparisons; desktop app and OS reveal refused; drops mapped; helper ends with the extension host |
| H010 | H3 | done | Limited untrusted support; Restricted Mode run compares read-only |
| H011 | H3 | done | Saving, Git and desktop refused even when requested directly; trust grant updates panels |
| H012 | H4 | done | In-memory providers: compare, save through the provider, read-only refusal, missing file |
| H013 | H4 | done | Folder copies with file/size limits, cancellation, invalid and case-colliding names, sweep; integration compare of provider folders |
| H014 | H5 | done | Browser entry and WebAssembly engine; text compare, merge and save in VS Code for the Web |
| H015 | H5 | done | Hex/Table/Picture in the browser; folder, Git and desktop refused with explanations (no browser Git reads, by decision) |
| H016 | H6 | done | Unit, parity, Electron, Restricted Mode, browser, VSIX and remote suites; CI workflow (first run: H020) |
| H017 | H6 | done | README, manual page (screenshots refreshed), DEVELOPMENT, CHANGELOG, decisions, backend protocol, plan, folder roadmap. No new screenshots: environments differ only in available actions and messages |
| H018 | H6 | done | This handoff |
| H019 | H2 | pending | WSL on Windows: the [WSL checklist](#wsl-h019) (`test/remote.ts` expects `remoteName` `wsl` if run there) |
| H020 | H6 | done | First run on PR #22 (run 46169716620): every job passed except Test (darwin-arm64), whose Restricted Mode launch hit macOS's socket path limit; the run on `5887af0` with the fix (run 46178272998) passed every job |
| H021 | H6 | pending | Host tests of `linux-arm64`, `win32-arm64`, `darwin-x64` and Alpine packages on matching hardware (CI only builds them and checks the helpers) |
| H022 | Folder B/E | done (automated); manual pending | Copy to Right/Left in folder panels ([folder roadmap](folder-comparison-roadmap.md#copy-to-rightleft-delivered)): requested after a Remote-SSH window offered no way to copy an item to the other side. Unit, integration (actual webview row menu), Restricted Mode, virtual workspace, browser, packaged, Remote-SSH and Dev Containers evidence below |
| H023 | H6 | done | Remote smoke (ssh) failed on `04a66f1` (run 46237159968) after every remote check passed: the helper still ran 60 seconds later because VS Code left the remote extension host running. Fixed in `e5c10df`; Remote smoke (ssh) and (container) passed in CI runs 46242154328 (`43a04a9`) and 46299910041 (`abd0d18`, both attempts) |
| H024 | Parity A/B | done (automated) | Folder file operations (copy, move, delete, rename, new folder, touch, attributes, backups) with trash per host, in every environment; review fixes for trash success, WSL links and link moves |
| H025 | Parity C | done (automated) | Folder Sync: helper `folder.planSync`, sync panels, **Synchronize Folders...** |
| H026 | Parity D | done (automated) | Folder Merge: helper `folder.merge`, merge panels, **Merge Folders...**, Merge Files |
| H027 | Parity E | done (automated) | Reports: helper `report.make`; WebAssembly `report.makeData` with host time imports; report tabs; save targets |
| H028 | Parity F | done (automated) | Snapshots: helper `folder.snapshot`, `.ccsnap` sides, **Save Folder Snapshot...** |
| H029 | Parity G | done (automated) | Folders without the helper: WebAssembly tree methods on folders listed through VS Code; VS Code for the Web and the universal package |
| H030 | Parity H | done (automated) | External tools (`comparecraft.externalTools`) and Open with Default Application |
| H031 | Parity I | done (automated) | Saved sessions record their machine; lists label other machines; names unique per machine |
| H032 | Parity I | pending (owner) | Open VSX job: create the namespace and the `OVSX_PAT` secret in the `open-vsx` environment (DEVELOPMENT.md), then a release run publishes |
| H033 | Parity I | done (SSH, Dev Containers) | `test:remote` covers the new folder features, locally and in CI run 46299910041; WSL, Windows SSH hosts and openvscode-server are [manual checklists](#manual-checklists) |
| H034 | Parity A | done | Windows Recycle Bin (PowerShell and `IFileOperation`): the unit test recycled items into the real Recycle Bin on the `Test (win32-x64)` runner (Windows Server 2025) in run 46299910041; checked statically in Docker before (below) |
| H035 | Parity | done | Windows CI: `folderTrees.test.ts` used `m:/` roots, a drive letter on Windows, so 2 of 106 unit tests failed there (run 46299910041); fixture now `mem:` URIs. The Folder Merge host test compared paths from Explorer URIs, which have a lower-case drive letter on Windows, by string; it now uses `pathKey`. Run 46333342153 on `712d2c0` passed every job, including the Windows host tests of the new features |
| H036 | Parity | done | User documentation of both products after the parity work: manual page [Desktop App and VS Code](../manual/desktop-and-vscode.md) (which to use, feature comparison, using them together, the helper search order, what they share and keep separately, behavior differences, installing and removing); extension data in [Settings and Data Locations](../manual/settings-and-data.md#vs-code-extension); VS Code notes in Options, Command Line, Folder Compare and Troubleshooting; both READMEs ("Using it with the desktop app", downloads, versions, project layout); superseded notes in older design records; screenshot 10 (the folder row menu with Copy to Right and the other file operations) in both READMEs and the manual, with `test:vsix` passing on the linux-x64 package |
| H037 | Parity I | pending (owner, before the next release) | Marketplace publishing after Azure DevOps retires global Personal Access Tokens on 2026-12-01: `VSCE_PAT` (created for **All accessible organizations**) stops working. Create a Trusted Publishing policy for `Antebios/comparecraft`, workflow `vscode-extension.yml`, environment `vscode-marketplace`; give the publish job `id-token: write` and run `vsce publish --oidc` with vsce 4. The Marketplace currently lists 0.1.0, 0.5.0 and 0.6.0, all universal; the next release adds the platform packages, which VS Code picks per platform (universal for `linux-armhf` and the web) |
| H038 | Parity | done (Windows, Linux); macOS pending | CI runs 46336319501 (`75ac287`) and 46338590187 (`33a1ce1`), docs-only commits, failed Test (darwin-arm64) and Test (win32-x64) in the virtual workspace host test: "Timed out waiting for folder copies to be released". A closing panel removed its copies of virtual folders at once, while a comparison it had already received (its webview's own, for example) was still on its way to them; that comparison then copied the folders again, and nothing removed them until VS Code restarted. Fixed: `CopyLease` (embeddedCore.ts) runs the jobs that make or read a panel's copies (comparisons, sync plans, merges, item refreshes, helper reports) one at a time; closing the panel stops the running copy, cancels waiting and later jobs, and removes the copies after the running job ends. Removal retries (Windows locks new files briefly). A unit test and an integration test that reproduced the CI timeout on Linux without the fix. Run 46346109134 on `ae2d467` passed it on Windows and Linux; Test (darwin-arm64) failed before reaching it (H039) |
| H039 | Parity | in_progress | Run 46346109134 (`ae2d467`): Test (darwin-arm64) failed in the host tests: a text session saved through a panel wasn't found right after (`find_session` returned null). VS Code (1.148) shows an older copy of an extension's global state for a moment after two updates 100-200 ms apart: its main process echoes each write to every window about 200 ms later, and the window takes the echo over a newer value it hasn't stored yet (`Storage.acceptExternal`); an update made in that moment stores the older copy for good. Here a text tab's recent-session write preceded the test's save. Fixed: every read and write of the extension's global state (sessions, view settings and presets, Git tool records) goes through one `ExtensionState` (extensionState.ts), which reads back this host's writes while VS Code's copy shows a value they replaced and writes them again with the next update; another window's value is taken as it is. Unit tests and an integration check that triggers the race in VS Code. Confirm on the next CI run |

## Evidence log

Earlier feasibility evidence (2026-10-28, before implementation):

| Date | Task | Host / versions | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-10-28 | H001 | Omarchy Linux; Node v24.11.0, npm 11.6.1, Rust 1.99.1 | `npm --prefix extensions/vscode test` | Pass: TS build and 54 extension tests |
| 2026-10-28 | H001 | Omarchy Linux; Rust 1.99.1 | `npm test` at repository root | Pass on rerun: typecheck and 88 Rust tests; one settings round-trip failure on the first run (see Known issues) |
| 2026-10-28 | H002 | Omarchy Linux; Rust 1.99.1 | `cargo check --lib --target wasm32-unknown-unknown` | Whole Tauri crate fails at `mio`/`getrandom`: led to Cargo features |
| 2026-10-28 | H002 | Omarchy Linux; VS Code Web via `@vscode/test-web` 0.0.81 | Temporary fixture | Pass: a browser extension fixture activated |
| 2026-10-28 | H003 | Omarchy Linux; Docker 29.9.2; Ubuntu 24.04 container | `BackendClient` over `docker exec -i` | Pass: protocol 1 handshake, `text.diff`, clean shutdown (no VS Code remote host) |

Implementation evidence. All runs on Omarchy Linux x64 (Hyprland/Wayland desktop;
Electron tests under Xvfb on X11), Node v26.13.1, npm 11.20.0, Rust 1.99.1,
VS Code 1.148.0 (`@vscode/test-electron` download), Docker 29.9.2:

| Date | Task | Kind | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-11-28 | baseline | unit/UI | Root `npm test`; extension `npm test` before changes | Pass: typecheck, 101 Playwright UI tests, 149 Rust tests; 64 extension tests |
| 2026-11-28 | H002 | build | `cargo test` (default features); `npx tauri build --no-bundle --debug` | Pass: desktop app and tests build with the feature-gated manifest |
| 2026-11-28 | H002/H008 | build | `cargo build --release --no-default-features --features native --bin comparecraft-backend --target x86_64-unknown-linux-musl` | Pass: 4.7 MB static-pie helper without Tauri; `--version` works |
| 2026-11-28 | H002 | build | `npm run build:engine` + Node smoke test | Pass: 2.68 MB module, no imports; exports `memory`, `cc_alloc`, `cc_call`, `cc_free` |
| 2026-11-28 | H002 | unit | `node --test out/test/parity.test.js` with the debug helper | Pass: 1,936 `text.diff` comparisons (121 fixtures × 16 rule sets) identical; `text.decode`/`kind.detect`, `text.merge`, `hex.alignData` (3 alignments), `pix.compareData`/`pix.imageData` (4 option sets), `table.compareData`, `quick.compareData` identical. All `text.diff` cases: helper 1,824 ms including IPC, WebAssembly 383 ms |
| 2026-11-28 | H004-H006, H013 | unit | `npm test` (extensions/vscode) | Pass: 84 tests (policy, URI paths, engine routing, folder copies incl. removal of partial copies) |
| 2026-11-28 | H004 | build | `node scripts/build-web.cjs` | Pass: 106 KB browser bundle; only `require("vscode")` |
| 2026-11-28 | H005, H010-H013 | integration | `COMPARECRAFT_BACKEND=<debug helper> node scripts/test-integration.cjs` | Pass: 15 checks, including in-memory providers (save through the provider, "r.txt is read-only", missing file "not found", Hex/Table/Picture via WebAssembly, folder copies), the WebAssembly fallback without a helper, and the Restricted Mode launch (read-only compare, folders shown, save/Git/desktop refused) |
| 2026-11-28 | H014/H015 | browser | `node scripts/build-web.cjs --tests && node scripts/test-web.cjs` (VS Code for the Web stable `661626d0`, headless Chromium, `@vscode/test-web` 0.0.81) | Pass: activation, `checkBackend` engine `wasm`, text load/diff/merge/save through the provider, Hex/Table/Picture views, desktop/Git/folder/reveal refused with explanations |
| 2026-11-28 | H011 | UI | Root `npm run typecheck && npx playwright test` | Pass 101/102 including the new Restricted Mode UI test; the one failure is the pre-existing minimap flake (see Known issues) |
| 2026-11-28 | H008 | build | `npm run stage:helper -- --target linux-x64 --also alpine-x64`; `--target linux-arm64 --also alpine-arm64` | Pass: x64 static-pie 4.5 MB; Arm64 statically linked 3.7 MB, cross-compiled with `rust-lld` |
| 2026-11-28 | H008 | manual | `docker run --rm --network none -v <helpers/alpine-x64>:/h:ro alpine:3 /h/comparecraft-backend --version` | Pass on Alpine 3.24.4: `comparecraft-backend 0.1.0-dev (protocol 1)` |
| 2026-11-28 | H008 | package | `COMPARECRAFT_PREBUILT=1 node scripts/package-targets.cjs --helpers helpers --targets linux-x64,alpine-x64` | Pass: 4.4 MB platform packages (`TargetPlatform` set, `extension/bin/comparecraft-backend` mode 0755); 2.2 MB universal package without `bin/` |
| 2026-11-28 | H008/H016 | packaged | `node scripts/test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix` | Pass: older install, upgrade, 53-file content check including the helper, host checks with the bundled helper, Restricted Mode, uninstall |
| 2026-11-28 | H016 | packaged | `env -u COMPARECRAFT_BACKEND node scripts/test-vsix.cjs comparecraft-0.1.0.vsix` | Pass: 52 files, no helper; WebAssembly fallback; Restricted Mode with the WebAssembly engine explains that folders need the helper |
| 2026-11-28 | H016 | lint | `actionlint .github/workflows/vscode-extension.yml` (1.7.12) | Pass; the workflow hasn't run on GitHub yet (H020) |
| 2026-11-28 | H003, H007-H009 | remote | `node scripts/test-remote.cjs --via ssh --vsix comparecraft-0.1.0-linux-x64.vsix`: Remote-SSH (Marketplace latest) from an isolated profile to Debian bookworm sshd in a container on 127.0.0.1, throwaway ed25519 key | Pass: activated in the `ssh-remote` extension host (workspace kind, Linux); bundled helper ran remotely; environment "a window connected to an SSH host"; remote text load/diff/save; `vscode-remote` drops became remote paths; desktop app and OS reveal refused; folder scan via the helper; Git compare with HEAD ran Git remotely; helper exited with the remote extension host |
| 2026-11-28 | H003, H007-H009 | remote | `node scripts/test-remote.cjs --via container ...`: Dev Containers 0.481.0, folder opened in a dev container (remote user `tester`, local Git config and credential helpers not copied) | Pass: the same checks in the `dev-container` extension host ("a window connected to a dev container"); containers and derived images removed afterwards |
| — | H019 | remote | WSL | Pending: needs Windows |

First CI run: GitHub Actions run 46169716620 of `vscode-extension.yml` for PR #22
at `ead3947`, 2026-11-28 (job results from the run page; the macOS log was
downloaded):

| Job | Runner | Result and evidence |
|---|---|---|
| Helper (all six jobs, eight targets) | ubuntu-22.04, windows-latest, macos-latest | Pass: static Linux helpers (Alpine x64 smoke in Docker, Arm64 under QEMU); Windows x64 and macOS Arm64 `--version`; Windows Arm64 and Intel macOS cross-compiled |
| Package | ubuntu-22.04 | Pass: eight platform packages and the universal package; Linux helper archives |
| Test (linux-x64) | ubuntu-22.04 | Pass: unit and parity tests with the Linux helper; platform package host tests and Restricted Mode; universal package without a helper; VS Code for the Web |
| Test (win32-x64) | windows-latest | Pass: unit and parity tests with the Windows helper; platform package install, upgrade, host tests with the bundled helper, Restricted Mode, uninstall |
| Test (darwin-arm64) | macos-26 Arm64 (image 20261123.0526) | Fail: 84/84 unit tests and every platform package host check with the bundled helper passed; the Restricted Mode launch failed with `listen EINVAL` on `<tmp>/comparecraft-vscode-restricted-XXXXXX/profile/1.14-main.sock`, 109 characters where macOS allows 103 |
| Remote smoke (ssh), (container) | ubuntu-22.04 | Pass |

The macOS fix (Restricted Mode runs keep their profile under `cc-restricted-XXXXXX`,
92 characters on macOS) was checked on Linux, which allows 107 characters, with
`XDG_RUNTIME_DIR` unset (VS Code then puts its socket in the profile, as on
macOS) and `TMPDIR` set 4 characters longer than macOS's:

| Date | Task | Kind | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-11-28 | H020 | packaged | Restricted Mode launch alone, before the fix | Fail as on macOS: `listen EINVAL` on a 113-character socket path |
| 2026-11-28 | H020 | packaged | Restricted Mode launch alone, after the fix | Pass |
| 2026-11-28 | H020 | packaged | `node scripts/test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix` under the same conditions | Pass: content check with the helper, every host check with the bundled helper, Restricted Mode, uninstall |

Copy to Right/Left (H022), on the Linux laptop with VS Code 1.148.0 under Xvfb, at `84eb982`:

| Date | Task | Kind | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-11-29 | H022 | unit | `npm test` (extensions/vscode, Node 26) | Pass, 86/86: `copy` policy, request validation, the copier on disk (folder merge, missing parents, file/folder replacement refused, symbolic links, cancellation, times) |
| 2026-11-29 | H022 | unit | The copier test under Node 20.18.0 (`npx node@20.18.0 --test`), then with plain `Date` times | Pass; with plain times it fails (`...001` stored as `...000`), as 496 of 1,000 milliseconds do on Node 20 |
| 2026-11-29 | H022 | integration | `COMPARECRAFT_BACKEND=<debug helper> node scripts/test-integration.cjs` | Pass, 18 PASS lines: host copies the helper then compares as the same with zero time tolerance; other operations, other folders, backups and unsaved files refused; the actual webview's row menu shows Copy to Right (no move, delete or rename), confirms, copies and shows `=`; virtual workspace and Restricted Mode refuse copying |
| 2026-11-29 | H022 | browser | `npm run test:web` | Pass, copying refused with an explanation |
| 2026-11-29 | H022 | packaged | `node scripts/test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix` | Pass with the bundled static helper, including both copy checks |
| 2026-11-29 | H022 | remote | `node scripts/test-remote.cjs --vsix comparecraft-0.1.0-linux-x64.vsix --via ssh`, then `--via container` | Pass in both: the folder panel copies a file on the remote host and the rescan has no left-only items |
| 2026-11-29 | H022 | unit | `npx playwright test` (shared UI) | Pass, 103/103: copy commands only where the host allows them, desktop dialogs and replace confirmation, request shape, Ctrl+R |

CI on GitHub-hosted runners (pull request #22), and the remote smoke test fix (H023):

| Date | Task | Kind | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-11-28 | H020 | CI | vscode-extension workflow on `5887af0` (run 46178272998) | Pass, every job, including Test (darwin-arm64) with the shorter profile path |
| 2026-11-29 | H023 | CI | vscode-extension workflow on `04a66f1` (run 46237159968) | Fail, Remote smoke (ssh) only: every remote check passed, then `comparecraft-backend is still running on the remote host` after 60 seconds; every other job passed |
| 2026-11-29 | H023 | remote | Process table during `test-remote.cjs --via ssh` | The remote helper (`comparecraft-backend --stdio`) is a child of the VS Code server's `bootstrap-fork --type=extensionHost` process, which the runner now terminates when VS Code leaves it running |
| 2026-11-29 | H023 | unit | The static helper started by a Node parent through a stdin pipe; the parent gets SIGTERM | Pass: the helper exits once its parent ends |
| 2026-11-29 | H023 | remote | `test-remote.cjs --via ssh` with `COMPARECRAFT_REMOTE_HOST_EXIT_MS=0`, then `--via container` | Pass in both (VS Code ended the host itself in these runs; the hang wasn't reproduced locally) |
| 2026-11-29 | H023 | CI | vscode-extension workflow on `43a04a9` (run 46242154328) | Pass, every job, including Remote smoke (ssh) |
| 2026-11-29 | H024-H035 | CI | vscode-extension workflow on `abd0d18` (run 46299910041, attempts 1 and 2) | Every job passed except Test (win32-x64), whose unit step failed 2 of 106 tests, both in `folderTrees.test.ts` (H035); its packaged host tests didn't run. On that runner the Recycle Bin test passed against the real Windows Recycle Bin (4.4 s, including compiling the helper type; H034), and so did the `report.makeData` parity test. Test (linux-x64) (platform and universal packages, VS Code for the Web), Test (darwin-arm64) (packaged host tests with the new features) and Remote smoke (ssh, container) passed |
| 2026-11-29 | H035 | unit | `folderTrees.test.ts` with `process.platform` reported as `win32` (`node --require` preload; `paths.ts` reads it at load) | Before the fix: the same 2 failures as on Windows. After: pass, and pass on Linux |
| 2026-11-30 | H035 | CI | vscode-extension workflow on `712d2c0` (run 46333342153) | Pass, every job, including Test (win32-x64) with its packaged host tests and Test (darwin-arm64) |
| 2026-11-30 | H038 | CI | vscode-extension workflow on `75ac287` (run 46336319501) and `33a1ce1` (run 46338590187), VS Code 1.148.0 as in the passing run | Test (darwin-arm64) and Test (win32-x64) failed in `test:vsix`: the virtual workspace host test timed out waiting for folder copies to be released. Linux passed. Run 46336319501's Remote smoke (ssh) failed downloading VS Code (`ECONNRESET`) |
| 2026-11-30 | H038 | integration | `test-integration.cjs` with the new close-while-comparing check, without the fix | Fail: both comparisons completed after the panel closed; with that assertion skipped, "Timed out waiting for a closed panel's folder copies to be released", one copy folder left |
| 2026-11-30 | H038 | unit, integration, browser, packaged | `npm test`; `test-integration.cjs`; `build-web.cjs --tests` and `test-web.cjs`; `test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix`, with the fix | Pass: 106 of 107 unit tests (the Windows Recycle Bin test skipped), 23 integration PASS lines, the browser suite, and the packaged host tests |
| 2026-11-30 | H038, H039 | CI | vscode-extension workflow on `ae2d467` (run 46346109134) | Every job passed except Test (darwin-arm64): "Expected values to be strictly deep-equal" at `find_session` right after `save_session` (H039). Test (win32-x64) passed the virtual workspace test with the H038 check |
| 2026-11-30 | H039 | experiment | VS Code 1.148.0 under Xvfb (throwaway test): `globalState.update` of one key, a pause, an update of another key, then `get` of the second key for 600 ms, 8 rounds per pause | Older value read back in 8 of 8 rounds with pauses of 110-190 ms, never with 0-90 or 220-260 ms. Updating a third key while the older copy showed lost the second write for good in 7 of 7 rounds |
| 2026-11-30 | H039 | unit, integration, browser, packaged | `npm test`; `test-integration.cjs`; `build-web.cjs --tests` and `test-web.cjs`; `test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix` | Pass: 108 of 109 unit tests (one skipped off Windows), 24 integration PASS lines (VS Code's copy went back in 3 of 3 rounds of the new check), the browser suite and the packaged host tests. With `ExtensionState` reduced to a pass-through, both unit tests and the integration check fail ("a value just written is read back") |

Desktop parity (H024-H034), on the Linux laptop with VS Code 1.148.0 under Xvfb,
at `2f856c1` unless noted:

| Date | Task | Kind | Command or journey | Result and evidence |
|---|---|---|---|---|
| 2026-11-29 | H024 | spike | Throwaway probes of VS Code's trash and file APIs, locally and in Remote-SSH and Dev Containers windows | `workspace.fs.delete(useTrash)` refuses `/tmp` on tmpfs, providers and remote windows (never silently); home files trash; `workspace.fs.copy` over a folder deletes the target first, so folder copies merge item by item; the SSH workspace shares the home's device, the dev container's bind mount doesn't |
| 2026-11-29 | H034 | static | PowerShell 7 in Docker (`mcr.microsoft.com/powershell`) | Pass: the Recycle Bin script parses; its C# compiles with `-langversion:5` (C# 6 constructs rejected, as Windows PowerShell 5.1 would); the line protocol works through a pwsh wrapper. The real Recycle Bin needs Windows (CI) |
| 2026-11-29 | H024 | review | Code review of `6f161db` | Three defects fixed in `6c047c7` with failing-first tests: a successful trash was followed by a removal; WSL `wslpath -w` resolved links, so a link's target could be recycled; a move replaced a folder with a link to one |
| 2026-11-29 | H024-H031 | unit | `npm test` (extensions/vscode) | Pass, 105 of 106 (the Windows Recycle Bin test is skipped off Windows) |
| 2026-11-29 | H027, H029 | unit | Parity tests with the debug helper: `report.makeData` against `report.make`, also with `TZ` Australia/Lord_Howe, America/New_York and Asia/Kathmandu | Pass: identical reports apart from the time they were made, patch header times included |
| 2026-11-29 | H024-H031 | integration | `COMPARECRAFT_BACKEND=<debug helper> node scripts/test-integration.cjs` (at `1b73849`) | Pass, 23 PASS lines: file operations with trash, backups and outside-target agreement; sync; merge; reports; snapshots; an external tool (a Node script recording its arguments) started without a shell; per-machine sessions; virtual workspaces; the WebAssembly fallback (folders and reports); Restricted Mode refusing changes and tools |
| 2026-11-29 | H024-H031 | packaged | `node scripts/test-vsix.cjs comparecraft-0.1.0-linux-x64.vsix`; `env -u COMPARECRAFT_BACKEND node scripts/test-vsix.cjs comparecraft-0.1.0.vsix` | Pass: 61 files with the bundled helper and every host check; 60 without a helper, where folders and reports use the WebAssembly engine; Restricted Mode in both |
| 2026-11-29 | H027-H030 | browser | `npm run test:web` | Pass: folders compared, copied, synced, merged, snapshotted and deleted (asking first) with the WebAssembly engine; text, picture, hex and folder reports; no external tools or default applications |
| 2026-11-29 | H033 | remote | `node scripts/test-remote.cjs --vsix comparecraft-0.1.0-linux-x64.vsix --via ssh`, then `--via container` | Pass in both: move, rename, new folder, touch, chmod and delete on the remote host (into the home's XDG trash over SSH; asked, then deleted permanently in the dev container's bind-mounted workspace), Folder Sync, Folder Merge, snapshot, folder report and a report tab, an external tool from the remote's settings, sessions recording the remote (`ssh-remote` with the host name; `dev-container` with its workspace folder) |
| 2026-11-29 | H024-H031 | UI | Root `npm test` | Typecheck pass; Playwright 111 of 112: `folder-status.spec.ts:102`, a known flake, failed under load and passed 5 of 5 alone |
| 2026-11-29 | H024-H029 | Rust | `cargo test --no-default-features --features native`; `cargo test` (desktop features); `cargo check --all-targets` | Pass: 110 and 112 library tests plus integration tests, including trees listed like their folders, reports of supplied contents equal to reports of the files, and report times equal to chrono's in five time zones |
| 2026-11-29 | H027, H029 | build | `npm run build:engine` | Pass: 3.46 MB module; imports only `comparecraft.cc_now` and `comparecraft.cc_local_offset`; chrono without its clock or wasm-bindgen |
| 2026-11-29 | H032 | lint | actionlint 1.7.12 (Docker `rhysd/actionlint`) on the workflow | Pass for the Open VSX job; the existing packaging step keeps its two shellcheck notes |
| 2026-11-29 | H017 | docs | `npm run docs:build` (strict) | Pass |

Record further evidence the same way: date, task, host and versions, exact
command, and whether it is unit, integration, browser, packaged, remote or
manual evidence. Redact hostnames and private paths.

## Known issues and notes

- **Rust test flake (pre-existing):** `settings::tests::settings_round_trip_and_export`
  races a `cli` test over `COMPARECRAFT_CONFIG_DIR` and failed about one run in
  three, on `main` as well. Not changed here.
- **Playwright flake (pre-existing):** `tests/ui/comparison-lifecycle.spec.ts:35`
  (minimap viewport) failed 1 of 15 repeats on the code before these changes.
- **VS Code 1.148 hangs on exit after tests:** the runners stop it once the
  tests have recorded their result (`scripts/run-host-tests.cjs`). In remote
  windows it can also leave the remote extension host running;
  `scripts/test-remote.cjs` terminates that host after 30 seconds and still
  requires the helper to end with it (H023).
- **Socket path limit for test profiles:** VS Code listens on
  `<profile>/<version>-main.sock` on macOS (and on Linux without
  `XDG_RUNTIME_DIR`); socket paths are limited to 103 characters on macOS, and
  its temporary directory takes about 50. Keep test profile paths short. The
  integration runner's main profile (`comparecraft-vscode-host-XXXXXX/profile`)
  reaches exactly 103 there, the length at which VS Code starts warning; shorten
  it if `npm run test:integration` fails on a Mac (CI doesn't run it there).
- **Wayland desktops:** Electron tests under Xvfb need `WAYLAND_DISPLAY` (and
  `OZONE_PLATFORM`/`GDK_BACKEND` overrides) cleared; see DEVELOPMENT.md.
- **Attaching to running containers** asks a modal trust question that test
  windows refuse, so `test:remote --via container` opens a folder in a dev
  container instead. Attach flows use the same extension host and code paths.
- **Sessions are identified by host name, not remote authority:** remote
  extension hosts see their workspace as `file:` URIs and can't read the window's
  remote authority (only a proposed API has it). Two SSH aliases of one host share
  its sessions, which is right for paths; WSL distributions and dev containers
  add a name (distribution, workspace folder) because host names don't tell them
  apart. Sessions saved before this belong to every machine.
- **VS Code's global state can go back for a moment (H039):** after two updates of
  an extension's global state 100-200 ms apart, `globalState.get` returns the state
  from before the second update until its echo arrives, and an update made then
  stores that older state for good. Use the extension's `ExtensionState`
  (`panels.globalState` in tests), not `context.globalState`.
- **VS Code download failures in CI:** `@vscode/test-electron` can end the job
  with an uncaught `Error: aborted` (`ECONNRESET`) while downloading VS Code,
  even though it says it is retrying (Remote smoke (ssh) in run 46336319501).
  Re-run the job.
- **Windows paths in tests:** a one-letter URI scheme (`m:/x`) is a drive letter
  on Windows, so in-memory fixtures need schemes of two or more letters. Paths
  from Explorer URIs (`Uri.fsPath`) have a lower-case drive letter while
  `fs.realpath` gives an upper-case one: compare paths with `pathKey`, as the
  extension does, not as strings.
- **Deleting asks instead of trashing** where no recycle bin is reachable: Linux
  items on another file system than the home folder (bind mounts, `/tmp` on
  tmpfs, other disks), macOS SSH hosts, virtual providers without trash, VS Code
  for the Web, and Windows hosts where PowerShell is blocked. This is deliberate;
  the desktop app deletes those silently.
- **WebAssembly calls are synchronous** in the extension host: a 64 MiB input
  blocks it while comparing. The helper is used whenever it is installed and the
  files are on disk.
- **Release workflow trigger (pre-existing):** `release: created` doesn't fire for
  releases created with `GITHUB_TOKEN` (for example by the desktop build's
  `tauri-action` draft); create the release directly as DEVELOPMENT.md says.

## Manual checklists

The remote smoke test covers Remote-SSH and Dev Containers on Linux hosts. These
environments need hardware or accounts CI doesn't have; record results in the
evidence log. `extensions/vscode/scripts/create-test-folders.sh` creates sample
folders in any of them.

### WSL (H019)

On Windows with a WSL distribution, install the `linux-x64` VSIX in a WSL window
(**Extensions: Install from VSIX...** while connected), then:

1. **CompareCraft: Check Embedded Backend** reports the bundled helper and "a
   window connected to WSL".
2. Compare folders under `~` and under `/mnt/c/...`; Copy to Right, Move,
   Rename, New Folder and Touch work in both.
3. Delete an item under `/mnt/c/...`: it is in the Windows Recycle Bin, with its
   `C:\...` original location. Delete an item under `~`: it is in
   `~/.local/share/Trash/files` with a `.trashinfo` record. Neither asks.
4. Delete a symbolic link under `/mnt/c/...`: the link (not its target) goes to
   the distribution's trash, or CompareCraft asks before deleting it permanently.
5. With interop off (`[interop] enabled=false` in `/etc/wsl.conf`, then
   `wsl --shutdown`), deleting an item under `/mnt/c/...` asks, then deletes it
   permanently.
6. Attributes on `/mnt/c/...`: changing the mode succeeds where the drive is
   mounted with `metadata`, and otherwise reports the error per item.
7. An external tool set in the WSL window's remote settings
   (`comparecraft.externalTools`) runs inside the distribution.
8. A session saved in the WSL window is listed as "WSL: <distribution>" in a
   local window, and the local window's sessions as "Local: <computer>" in WSL.

### Remote-SSH to a Windows host

Install the `win32-x64` VSIX on the remote (VS Code installs a workspace
extension on the SSH host), then: comparisons use the bundled helper; deleting
puts items in the host's Recycle Bin without asking (PowerShell and
`IFileOperation`; the first delete compiles a helper type, about a second);
Attributes offers only read-only. Where PowerShell is in Constrained Language
Mode or blocked (AppLocker), deleting asks, then deletes permanently.

### openvscode-server or code-server

Run a server (for example `docker run -p 127.0.0.1:3000:3000
gitpod/openvscode-server`), open it in a browser, install the `linux-x64` VSIX
and open a folder:

1. The extension runs in the server's extension host (`vscode.env.remoteName`
   is the server's `host:port`): **Check Embedded Backend** reports the bundled
   helper and a remote window.
2. Folder comparisons copy, move and delete on the server (its user's XDG trash),
   Folder Sync and Merge, snapshots and reports work; View in Browser opens a
   report tab; Reveal shows the Explorer view.
3. External tools from the server's settings run on the server.
4. Browser-only VS Code without a server (vscode.dev, github.dev) is covered by
   `npm run test:web`.

## Environment on the Linux laptop

Installed user-locally, not committed and not needed on other computers: Rustup
targets `wasm32-unknown-unknown`, `x86_64-unknown-linux-musl` and
`aarch64-unknown-linux-musl`; npm dev dependencies `esbuild` and
`@vscode/test-web`; VS Code 1.148.0 and VS Code for the Web downloads in the
ignored `.vscode-test/` and `.vscode-test-web/`. Docker images pulled for tests:
`alpine:3`, `debian:bookworm-slim` (base of `comparecraft-remote-test`, which
`test:remote` builds and keeps for reruns). The host's own SSH daemon was not
used or changed; remote tests used disposable containers bound to 127.0.0.1.

## Next actions

1. Push the branch and confirm the vscode-extension workflow passes, in
   particular Test (darwin-arm64): its packaged host tests check the global state
   fix (H039) and, for the first time on macOS, the folder copy fix (H038).
2. Install the rebuilt `linux-x64` VSIX in the Remote-SSH window that showed no
   copy commands: copy, move and delete a file (deleted items should be in
   `~/.local/share/Trash` on the host), synchronize the folders and make a report
   (H022 manual); the sample folders' README describes the expected results.
3. Work through the [manual checklists](#manual-checklists): WSL (H019),
   Remote-SSH to a Windows host and openvscode-server.
4. To publish to Open VSX, do the one-time setup in DEVELOPMENT.md (H032).
5. Where hardware exists, host-test the Arm64 and Intel macOS packages (H021).
