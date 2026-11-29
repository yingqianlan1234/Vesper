# Vesper Code Signing Policy

## Overview & Signing Service

This policy applies to official Windows releases of [Vesper](https://github.com/yingqianlan1234/Vesper). The project plans to use the free open-source code signing service provided by [SignPath.io](https://signpath.io/), with a code signing certificate issued by the [SignPath Foundation](https://signpath.org/). Under this service, the Windows Authenticode signing private key will be held in a hardware security module (HSM) managed by SignPath. Project maintainers will have no access to or possession of that private key. Vesper currently uses minisign signatures to verify in-app updates. SignPath Authenticode signing is planned.

## Build & Release Provenance

Official Windows executables and NSIS installers are built exclusively by the public GitHub Actions [release workflow](.github/workflows/release.yml) from source in the public repository. The workflow supports version-tag triggers and manual dispatch, and attaches artifacts to GitHub releases identified by version tags.

The official packages contain the open-source application and its open-source bundled components. They do not include malicious software or proprietary bundled software. Vesper uses the Microsoft Edge WebView2 Runtime as a system dependency. If it is missing, the installer can download the WebView2 bootstrapper separately from Microsoft.

## Project Roles & Security

- **Maintainer** — [@yingqianlan1234](https://github.com/yingqianlan1234)
- **Reviewer** — [@yingqianlan1234](https://github.com/yingqianlan1234)
- **Approver** — [@yingqianlan1234](https://github.com/yingqianlan1234)

All accounts with repository administration, merge, or signing approval permissions must have multi-factor authentication (MFA / 2FA) enabled. Every production signing request requires explicit approval by the designated Approver.

## Privacy Policy

Vesper does not collect telemetry, tracking events, usage analytics, or advertising data. It does not silently upload user activity to external servers. The app makes external requests to support the following features when users use them or when the corresponding feature is enabled.

1. **Music services.** Vesper contacts NetEase Cloud Music and QQ Music, including their authentication and content delivery endpoints, for the services the user chooses to use. Requests support sign-in, saved-session restoration, account and playlist retrieval, search, recommendations, lyrics, artwork, and audio streaming. NetEase Cloud Music also receives changes when users update their likes or edit a platform playlist. Some requests can occur automatically, such as when restoring a previously authorized session. Vesper is for personal study and local music management and does not bypass platform copyright protections or paid membership restrictions.
2. **Application updates.** The Windows updater uses GitHub Releases by default. Users can choose a mirror in Settings for update checks and downloads. The updater verifies the downloaded update's minisign signature before installation. Automatic update checks are enabled by default and can be disabled in Settings.
3. **Issue feedback.** Vesper sends a report only when the user fills in the issue feedback form in Settings and clicks Submit. The client sends the category, title, description, and any contact information the user provides to the [feedback endpoint](https://feedback.yingqianlan.top/api/feedback) to create a public GitHub issue in the Vesper repository. If the user includes environment information, the report can also contain the app version, operating system, CPU architecture, active music source, playback quality settings, and theme. The feedback service uses a hash of the client IP address for rate limiting.

Saved login credentials are stored in separate entries for each music service in Windows Credential Manager or macOS Keychain. Vesper's local playlists, playback history, and preferences are stored in the local user data directory.

## Reporting Security & Tampering Issues

Report suspected tampering with a Windows release or other security issues through [GitHub Issues](https://github.com/yingqianlan1234/Vesper/issues).
