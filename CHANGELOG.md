# Changelog

## Unreleased

### Features

- Add **Forgot password?** reset links and passwordless email sign-in links, and track verified email addresses ([#8](https://github.com/guneet-xyz/drawspace/issues/8)).

## [0.6.2](https://github.com/guneet-xyz/drawspace/compare/v0.6.1...v0.6.2) (2026-12-29)


### Bug Fixes

* **editor:** stop losing edits when leaving a large drawing ([#85](https://github.com/guneet-xyz/drawspace/issues/85)) ([0689c6f](https://github.com/guneet-xyz/drawspace/commit/0689c6fafef9ed66d507529b126c3c726d33ea24))
* **editor:** stop saving drawings that were only opened ([#76](https://github.com/guneet-xyz/drawspace/issues/76)) ([6d98a36](https://github.com/guneet-xyz/drawspace/commit/6d98a36a152aa4efbba9138a94a4122a27d92fd5))
* **ui:** make notification text easier to read ([#74](https://github.com/guneet-xyz/drawspace/issues/74)) ([50e4195](https://github.com/guneet-xyz/drawspace/commit/50e4195a6667a15c71558119b94ca2eb63d0e558)), closes [#73](https://github.com/guneet-xyz/drawspace/issues/73)
* **ui:** name the guest sign-up button and stop phones scrolling sideways ([#78](https://github.com/guneet-xyz/drawspace/issues/78)) ([c6f0588](https://github.com/guneet-xyz/drawspace/commit/c6f0588ad1d86c7fdcd3f4d89bce447a421293d8)), closes [#71](https://github.com/guneet-xyz/drawspace/issues/71)

## [0.6.1](https://github.com/guneet-xyz/drawspace/compare/v0.6.0...v0.6.1) (2026-12-27)


### Bug Fixes

* **ui:** make light mode colours easier to read ([#70](https://github.com/guneet-xyz/drawspace/issues/70)) ([a17d49d](https://github.com/guneet-xyz/drawspace/commit/a17d49dd0537c35de07f0dc66db5bd7b9442aba4)), closes [#68](https://github.com/guneet-xyz/drawspace/issues/68)
* **ui:** make light mode grey text easier to read ([#66](https://github.com/guneet-xyz/drawspace/issues/66)) ([a2a6cbe](https://github.com/guneet-xyz/drawspace/commit/a2a6cbe3fc7939cb16fac349827ed7963f6dd3d4)), closes [#64](https://github.com/guneet-xyz/drawspace/issues/64)

## [0.6.0](https://github.com/guneet-xyz/drawspace/compare/v0.5.2...v0.6.0) (2026-12-27)


### Features

* **ui:** add dark mode ([#61](https://github.com/guneet-xyz/drawspace/issues/61)) ([ff5168e](https://github.com/guneet-xyz/drawspace/commit/ff5168e608d209a17c18ed9c40368f6ba4526c83)), closes [#60](https://github.com/guneet-xyz/drawspace/issues/60)

## [0.5.2](https://github.com/guneet-xyz/drawspace/compare/v0.5.1...v0.5.2) (2026-12-26)


### Bug Fixes

* **deps:** update es-toolkit to 1.54.0 ([#56](https://github.com/guneet-xyz/drawspace/issues/56)) ([4d44723](https://github.com/guneet-xyz/drawspace/commit/4d447238e37d5aa8b6168ca12f46f53291164e98))
* **deps:** update semver to 6.3.2 and 7.8.6 ([#59](https://github.com/guneet-xyz/drawspace/issues/59)) ([c6124ee](https://github.com/guneet-xyz/drawspace/commit/c6124ee071e97a954ed6470039faeae0de43611b))

## [0.5.1](https://github.com/guneet-xyz/drawspace/compare/v0.5.0...v0.5.1) (2026-12-16)


### Bug Fixes

* **security:** scope email-confirm rate limiting to prevent global user lockout ([#53](https://github.com/guneet-xyz/drawspace/issues/53)) ([6b6558f](https://github.com/guneet-xyz/drawspace/commit/6b6558fd356122b6c7c43c8c0a0fa192b976cc80))


### Performance Improvements

* **db:** index favorites(user_id, drawing_id) and drawings name sort order ([#51](https://github.com/guneet-xyz/drawspace/issues/51)) ([ecc2f95](https://github.com/guneet-xyz/drawspace/commit/ecc2f952938ea8c5b0bf49fe58a3bea2481a0a1b))

## [0.5.0](https://github.com/guneet-xyz/drawspace/compare/v0.4.4...v0.5.0) (2026-12-15)


### Features

* **ui:** add Drawspace favicon and web manifest kit ([#45](https://github.com/guneet-xyz/drawspace/issues/45)) ([5780824](https://github.com/guneet-xyz/drawspace/commit/57808244267b43802708b7caf76580cf76f1cb4d))
* **ui:** sync in-app brand logo with Bezier Anchor Monogram ([#48](https://github.com/guneet-xyz/drawspace/issues/48)) ([0379390](https://github.com/guneet-xyz/drawspace/commit/0379390e544712c53a67bb069c4f65536855e440))

## [0.4.4](https://github.com/guneet-xyz/drawspace/compare/v0.4.3...v0.4.4) (2026-12-15)


### Bug Fixes

* **security:** enforce streaming 4 KB body cap on Discord confirm endpoint ([#34](https://github.com/guneet-xyz/drawspace/issues/34)) ([2925aa4](https://github.com/guneet-xyz/drawspace/commit/2925aa409ebb731dbe47b397db29d8a36017dc2a))
* **security:** rate-limit workspace member additions to prevent user enumeration ([#39](https://github.com/guneet-xyz/drawspace/issues/39)) ([b6d61f8](https://github.com/guneet-xyz/drawspace/commit/b6d61f8bc57683c0a9468d89b7fedd8bb19334ca))
* **security:** validate reset token before hashing and rate-limit confirm endpoints ([#35](https://github.com/guneet-xyz/drawspace/issues/35)) ([b87f233](https://github.com/guneet-xyz/drawspace/commit/b87f233688e7e9cf7ca8d26ba7dbf0ae43a4bdc5))


### Performance Improvements

* **api:** check drawing role without loading scene JSONB on share listing ([#41](https://github.com/guneet-xyz/drawspace/issues/41)) ([d883f84](https://github.com/guneet-xyz/drawspace/commit/d883f84c1d66ace053b21c3f3d4cf4cb5b1825c6))
* **dashboard:** paginate drawings, serve cached thumbnails, and remove SSR double-serialization ([#42](https://github.com/guneet-xyz/drawspace/issues/42)) ([fdcd7ed](https://github.com/guneet-xyz/drawspace/commit/fdcd7ede01be429b89aba6bb307429c1f92e9dfc))
* **db:** index rate_limits(resets_at) and throttle expired-row cleanup ([#36](https://github.com/guneet-xyz/drawspace/issues/36)) ([0c61e01](https://github.com/guneet-xyz/drawspace/commit/0c61e01a3e30d4865104418069013d0b02fd9e2d))
* **db:** use FOR SHARE workspace lock for concurrent drawing writes ([#40](https://github.com/guneet-xyz/drawspace/issues/40)) ([5fb865f](https://github.com/guneet-xyz/drawspace/commit/5fb865f1b0a42a86fb0ed149bad7541aef629948))
* **editor:** gate and debounce canvas serialization and recovery writes ([#38](https://github.com/guneet-xyz/drawspace/issues/38)) ([ea574d9](https://github.com/guneet-xyz/drawspace/commit/ea574d959572eb8d5ded0d22c72e3b740d61d2c0))

## [0.4.3](https://github.com/guneet-xyz/drawspace/compare/v0.4.2...v0.4.3) (2026-12-10)


### Bug Fixes

* **release:** publish moving alias tags via direct OCI manifest PUT ([#24](https://github.com/guneet-xyz/drawspace/issues/24)) ([57b3b94](https://github.com/guneet-xyz/drawspace/commit/57b3b9445169061eb18ca155272507792dc9f77f)), closes [#20](https://github.com/guneet-xyz/drawspace/issues/20)

## [0.4.2](https://github.com/guneet-xyz/drawspace/compare/v0.4.1...v0.4.2) (2026-12-10)


### Bug Fixes

* **deps:** resolve vulnerable dependencies ([#22](https://github.com/guneet-xyz/drawspace/issues/22)) ([3f9a5c7](https://github.com/guneet-xyz/drawspace/commit/3f9a5c72879801c4bcfa679b3c750c95f11b2946)), closes [#21](https://github.com/guneet-xyz/drawspace/issues/21)

## [0.4.1](https://github.com/guneet-xyz/drawspace/compare/v0.4.0...v0.4.1) (2026-11-16)


### Bug Fixes

* **deps:** resolve vulnerable dependencies ([#18](https://github.com/guneet-xyz/drawspace/issues/18)) ([a842c43](https://github.com/guneet-xyz/drawspace/commit/a842c43d6a65f004101b4869555b9abd7697a2c6)), closes [#17](https://github.com/guneet-xyz/drawspace/issues/17)

## [0.4.0](https://github.com/guneet-xyz/drawspace/compare/v0.3.0...v0.4.0) (2026-11-08)


### Features

* add forgot-password and email sign-in links ([60b1e44](https://github.com/guneet-xyz/drawspace/commit/60b1e44cd885e551956fe0bdda91f9c966ba0403))

## [0.3.0](https://github.com/guneet-xyz/drawspace/compare/v0.2.0...v0.3.0) (2026-11-08)


### Features

* connect Discord to existing accounts via email confirmation ([1267e80](https://github.com/guneet-xyz/drawspace/commit/1267e80d383a5ee980555ae9a9b3c7f4f8c82342))

## [0.2.0](https://github.com/guneet-xyz/drawspace/compare/v0.1.0...v0.2.0) (2026-11-06)


### Features

* add Discord login ([97d94d2](https://github.com/guneet-xyz/drawspace/commit/97d94d20214ecc3036a9cea8b32e9a894fe38d68))

## 0.1.0 (2026-10-04)


### Features

* build self-hosted Drawspace with Excalidraw, workspaces, RBAC, and sharing ([cd70a4a](https://github.com/guneet-xyz/drawspace/commit/cd70a4a379671095fd731a4b60d2cd32461d3c7e))
