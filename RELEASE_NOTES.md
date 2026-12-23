# VideoLingo 0.2.8 for Nimi

- Upgrade to `@nimiplatform/app-shell` 0.28.0, `@nimiplatform/sdk` 0.27.1, `@nimiplatform/app-tools` 0.18.1, and `@nimiplatform/kit` 0.27.0 with strict session snapshot (`revoked` / stable `viewKey`) lifecycle handling.
- Harden mobile manual-disconnect / unavailable lifecycle handling, revoked sign-out latching, and zero-`.pyc` packaged backend verification.

# VideoLingo 0.2.7 for Nimi

- Check that the bundled media probe can run before processing recordings.

- Accept valid voice references and media files when the temporary folder uses a filesystem alias.

- Create bilingual subtitles from a recording using word timestamps, sentence analysis, translation and video rendering.
- Keep the source language for translation even when the recognizer cannot accept a language hint.
- Translate timed SRT cues alongside a recording without repeating speech recognition.

# VideoLingo 0.2.0 — Upstream v3.2.0 subtitle typesetting, PC workspace integration, and hosted Web candidate

Syncs upstream `Huanshere/VideoLingo` `main` (`d2d5a046d97526ae4950294cc5663ad520b22f52`, v3.2.0 series) while preserving Nimi-mediated AI routing, Host-owned project/batch persistence, subtitle proofreading, stage recovery and bounded media processing:

- Adopts upstream v3.2.0 rendered-width bilingual subtitle splitting and HarfBuzz/BudouX/fontTools ASS typesetting (`core/utils/typeset.py`, `subtitle_width.py`, `subtitle_style.py`, `subtitle_fonts.py`) with bundled SIL OFL subtitle fonts (`fonts/` and `fonts/licenses/`), including cross-drive Windows `fontsdir` staging and user-local font cache seeding for packaged `.nimiapp` runs.
- Upgrades Nimi dependencies to published npm `pre` packages (`@nimiplatform/app-tools` `0.16.0-rc.15`, `@nimiplatform/sdk` `0.24.0-rc.11`, `@nimiplatform/kit` and native bindings `0.24.0-rc.18`, `@nimiplatform/nimi-coding` `0.7.0`, Electron `45.4.1`) with frozen public registry lockfiles, bundles the Electron main process as a pure single-file module without redundant root `node_modules` staging, enables deterministic bounded Deflate `.nimiapp` packaging, and adds bilingual (`zh` / `en`) storefront metadata, localized introductions (`NIMI_APP.md`, `NIMI_APP.en.md`), and static WebP screenshots for `video-media` catalog presentation.
- Exposes `videolingo.workspace.v1` (`integration.provide` / `integration.consume`) on the PC App so authorized Web (`public_slug: videolingo`, `build:web:release`) and local Android companions can inspect, edit, export and run workflows against the original PC projects without moving AI credentials or media storage into the browser. Bounded subtitle/text/workbook exports use standard browser downloads while large media exports retain streaming Save File handles. Ordinary Web users require this 0.2.0+ PC version (the previously admitted Catalog 0.1.9 package only declared `runtime.consume`).

# VideoLingo 0.1.9 — Resume expired media jobs

Recognizes Runtime's explicit `AI_MEDIA_JOB_NOT_FOUND` response when resuming a retained Job. An explicit continuation clears only that missing reference and submits the unfinished work; completed blocks remain intact. Session, authorization and model-not-found failures still preserve the reference and do not trigger a replacement request.

Type checking and all 57 App tests pass. The locally installed Windows x86_64 package, launched through Nimi Home 0.2.5-rc.6, completed real Whisper transcription, language analysis, Deepseek V4 Flash translation/alignment, subtitle burning, HTDemucs separation and 12 Qwen3 Flash / Cherry speech segments. Its 50.641995-second video played to the end, exported through the native save dialog, decoded completely, and remained available after normal exit and relaunch. The earlier development acceptance remains separately documented.

This release uses the published SDK/Kit 0.21.0 and App Tools 0.13.1. The Windows service fixes used for acceptance are in the local Nimi 0.2.5-rc.6 candidate and are not yet a public Nimi release; this result does not establish full dubbing on older public Runtime builds. Retired Qwen3 VC/VD voices are not automatically reassigned, reference-voice synthesis is outside this release's new acceptance, and generated subtitles/audio require human review. The source video's existing subtitles may remain under newly burned subtitles. Catalog installation, a later Catalog update and macOS are not yet verified. The previous 0.1.5 test installation was retired separately with its data retained; this was a fresh local import, not an upgrade or automatic data migration.

# VideoLingo 0.1.8 — Windows CI path normalization

Normalizes direct Python test workspaces exactly as the product worker already does, so Windows runner short-path aliases do not cause false containment failures. The v0.1.7 tag fixed media tool setup but stopped at these two test-fixture failures; no Release was published. Product media behavior, prior bounded acceptance and known limitations are unchanged.

# VideoLingo 0.1.7 — Windows media tool setup

Prepares the locked FFmpeg/FFprobe and Deno tools before tests on clean Windows runners. The v0.1.6 tag's CI exposed missing ffprobe; it did not publish a Release and is retained unchanged. Business behavior and the bounded 0.1.6 subtitle/export/voice-preview acceptance below are unchanged; full dubbing and installed/Catalog acceptance retain their stated limits.

# VideoLingo 0.1.6 — Nimi Windows release preparation

- Uses published SDK/Kit 0.21.0 and App Tools 0.13.1 with the existing Streamlit and Electron product.
- Prepares audio through managed artifacts for source separation and retrieves complete terminal Job results.
- Restores technical-session services without replaying old media work.
- Prepares the pinned Python 3.14.4 business environment from the existing lockfile in tests and production builds, including clean CI machines.
- Preserves project media, subtitle proofreading, reference voices and batch workflows. Generated subtitles and dubbing still require human review.

Windows preparation passed 48 tests, production packaging and the frozen-backend checks. The fixed-service supervised App completed real transcription/translation/burning, played and natively exported a 50.64-second subtitle video, and played a 4.16-second Qwen3 Flash / Cherry preview. Full dubbing on this machine remains blocked by Nimi's CUDA dependency admission; the selected Qwen3 VC reference voice was created, but its synthesis returned model-not-found. Installation/Catalog and other platforms require their own acceptance. See the current delivery section for exact scope and retained failures.

Version 0.1.5 below is the retained historical local candidate; its package bytes are not replaced by this release.

# VideoLingo 0.1.5 — consolidated local candidate

Integrates the real VideoLingo workspace, subtitle proofreading, reference-voice dubbing and batch workflows with the Nimi SDK/Kit Host. Project-scoped confirmation protects media and dubbing cleanup; archived projects remain read-only. Uses the explicitly delivered dev-28353e9c9 package set and frozen dependency locks, including session-maintenance recovery, large-audio SDK validation and packaged-worker UTF-8 guidance.

The development long-film workflow completed five source-separation chunks, 48 speech clips, mixing and actual App playback. An explicit continuation recovered one model generation-limit failure while retaining successful clips. The 734.166667-second output decoded completely. Original recognition results still require human proofreading; this is functional acceptance, not a subtitle or voice-quality guarantee. The related 47 App test entries passed.

The 0.1.5 Windows production build, frozen-backend checks and production packaging passed from source dd7b1d5. The frozen candidate is 1,071,656,147 bytes with SHA-256 `977adff370b33dab724569c741ef9ccccdca0946ccda45cca2220109cacb836d`. The Desktop owner verified the local 0.1.4-to-0.1.5 update, installed launch and Nimi Access, retained project media, playback through the existing ten-second subtitle video, and native export matching the pre-update file. This did not rerun all installed AI workflows. **Public Release, Registry admission and Catalog download remain NOT-VERIFIED.** Earlier frozen packages remain unchanged; no release or Registry submission is performed. The following notes describe earlier candidate stages.

# VideoLingo 0.1.4 — consolidated local candidate

Brings the single-project workspace, project history, processing settings and batch page together. Link imports allow connection and website-cookie settings before downloading. Single and batch tasks share saved voice settings, including uploaded references. Media imports show progress and support cancellation.

Fixes independent subtitle proofreading: dubbing tasks now consume the dubbing subtitle pair, so changing display text cannot break or silently change spoken input. Reopening a saved batch reads its current state. Interrupted Host reads are distinguished from confirmed access denial, stop polling and expose redacted diagnostic fields without changing authorization rules.

Concentrated development regression completed import, settings, subtitles, a separate display revision, uploaded-reference dubbing, full playback, and batch stop/resume with reused results and Job references. The related App tests passed (44 test entries, including Python checks). Earlier Nimi foundation and unaffected business results are reused.

This candidate retains the explicitly delivered dev-193f2888a dependency set and frozen locks. Its production build and frozen-backend checks are separate from installation: **0.1.4 installation and installed business behavior are NOT-VERIFIED** until the Desktop owner runs them. The earlier 0.1.3 package remains unchanged. Two intermittent technical-session read failures remain unexplained; a later bounded observation without recurrence is not a platform fix. Long-film automatic subtitle quality failed, human audio-quality review is pending, and representative short-film results do not cover every language, website or voice combination. No public release, Registry submission or remote-setting change is performed.

## Earlier 0.1.3 changes

Fixes the installed Windows worker's locale-dependent decoding of Host JSON. Chinese AI configuration could become mojibake with lone surrogates, then fail during UTF-8 translation-cache persistence. Host messages now use strict UTF-8 binary pipes in both directions; no characters or model responses are repaired or discarded. Existing ASR/NLP checkpoints remain available for an explicit translation retry. The packaged Streamlit entry also applies the existing viewer toolbar setting so deployment controls do not appear in the product.

The frozen-worker check now inspects the actual Unicode configuration, outbound request and retained Host refusal without supplying an AI success. Installed recovery of the original failed task remains a separate acceptance step.

## Retained 0.1.2 scope

Restores the original single-project subtitle and dubbing workflows, processing controls, vocal enhancement before recognition, subtitle ZIP export, archive/restore, scoped cleanup, URL downloads and the original Excel task-sheet handoff. Source separation preserves source sample rate and channels; ASR uses its separate 16 kHz mono input. Nimi sessions, App Access, AI configuration, consumption and managed storage use the SDK/Kit carrier.

Development acceptance completed real one-click subtitles and video dubbing, pause/resume with retained audio, playback, native ZIP export, archive/restore and cleanup. Independent audio-only and video-without-burned-subtitles paths passed; the independent task-sheet batch reused completed results and isolated invalid media. Public HTTPS download and cancellation/retry passed. The YouTube example initially returned HTTP 403; after an isolated fixed-version comparison, pinning yt-dlp 2026.8.19 made the original App URL retry succeed. This does not certify all external links. Long-film automatic subtitle quality did not pass; original results and proofreading drafts are retained. Human audio-quality review is pending.

This package uses explicitly selected manager-delivered local platform archives. Local installation, installed business journeys and public release admission remain separate checks. The earlier partial 0.1.2 and frozen 0.1.1 packages remain preserved. No release or Registry submission is performed.
