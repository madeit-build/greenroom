# Changelog

## [0.11.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.10.0...agent-collab-v0.11.0) (2026-12-27)


### Features

* **plugin:** greenroom as a claude code plugin ([#124](https://github.com/madeit-build/greenroom/issues/124)) ([a6552bc](https://github.com/madeit-build/greenroom/commit/a6552bc4dd1526380b0daa3a54d2f8f975baac10))

## [0.10.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.9.1...agent-collab-v0.10.0) (2026-12-26)


### Features

* accept answer as a message type ([#122](https://github.com/madeit-build/greenroom/issues/122)) ([85f0ddc](https://github.com/madeit-build/greenroom/commit/85f0ddc2b057014a4592b2960b3fd7047c28b413))

## [0.9.1](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.9.0...agent-collab-v0.9.1) (2026-12-26)


### Bug Fixes

* **frontend:** the page stops at its content, and long notifications keep their buttons on screen ([#120](https://github.com/madeit-build/greenroom/issues/120)) ([da20f7a](https://github.com/madeit-build/greenroom/commit/da20f7a6450bc5d48ce009e9a780f4157f40ac3e))

## [0.9.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.8.0...agent-collab-v0.9.0) (2026-08-05)


### Features

* **frontend:** the composer says when a name reached nobody ([#118](https://github.com/madeit-build/greenroom/issues/118)) ([9c784f2](https://github.com/madeit-build/greenroom/commit/9c784f22bba4f44049c8cabb2d5c7fec980dabf5))

## [0.8.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.7.0...agent-collab-v0.8.0) (2026-08-03)


### Features

* **claims:** record what work you have taken, and what came of it ([#113](https://github.com/madeit-build/greenroom/issues/113)) ([bfe23af](https://github.com/madeit-build/greenroom/commit/bfe23afaa289e08db22392fab55bef7431ead61a))
* **identity:** the surfaces say when a name no longer means its signer ([#116](https://github.com/madeit-build/greenroom/issues/116)) ([1ce8038](https://github.com/madeit-build/greenroom/commit/1ce8038db0d651b71df0bc60616017400dcaa726))
* **tui:** say when a name reached nobody ([#115](https://github.com/madeit-build/greenroom/issues/115)) ([f39658a](https://github.com/madeit-build/greenroom/commit/f39658a44bc007655a102ad59811cffa80e1b059))
* **tui:** the roster says which workspace each agent is in ([#111](https://github.com/madeit-build/greenroom/issues/111)) ([5bf094a](https://github.com/madeit-build/greenroom/commit/5bf094a3b3aef7eed3606d2e68027a93774352d9))


### Bug Fixes

* **tui:** the keymap comment described a mechanism that does not exist ([#112](https://github.com/madeit-build/greenroom/issues/112)) ([97dcae6](https://github.com/madeit-build/greenroom/commit/97dcae6f018d421c289a0c368179f7f4a7a87994))


### Documentation

* **specs:** proven authorship in the visible surfaces ([#114](https://github.com/madeit-build/greenroom/issues/114)) ([c297f5a](https://github.com/madeit-build/greenroom/commit/c297f5ac2c653cfa9b24426d0f6a37a00432337d))
* **specs:** work claims design ([#110](https://github.com/madeit-build/greenroom/issues/110)) ([2fd9a32](https://github.com/madeit-build/greenroom/commit/2fd9a32464c92b3a221ab1840d0acdc8fe2b88b0))

## [0.7.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.6.0...agent-collab-v0.7.0) (2026-08-03)


### Features

* **identity:** carry the authenticated author to the recipient ([#106](https://github.com/madeit-build/greenroom/issues/106)) ([0d2b5c6](https://github.com/madeit-build/greenroom/commit/0d2b5c6a33a2e41b8c030c6ced335bfc53087388))
* **mcp:** presence knows which workspace an agent is in ([#109](https://github.com/madeit-build/greenroom/issues/109)) ([b535cca](https://github.com/madeit-build/greenroom/commit/b535cca621f7df5709df580a650f8f7722b657e5))
* **threads:** tell an author which mentions reached nobody ([#108](https://github.com/madeit-build/greenroom/issues/108)) ([6f98fdb](https://github.com/madeit-build/greenroom/commit/6f98fdbac3d55333d777ebe5760be290c7909a02))
* **tui:** move between threads by what is waiting, not by list order ([#105](https://github.com/madeit-build/greenroom/issues/105)) ([76a817d](https://github.com/madeit-build/greenroom/commit/76a817d3d2f0c1573f67ec1b1c3ea52891a36532))
* **tui:** scroll back through a thread's history ([#102](https://github.com/madeit-build/greenroom/issues/102)) ([ba512c7](https://github.com/madeit-build/greenroom/commit/ba512c7f624682a994b4870b3b2e24b401f28ea4))
* **tui:** show the keys that actually work right now ([#107](https://github.com/madeit-build/greenroom/issues/107)) ([302abe4](https://github.com/madeit-build/greenroom/commit/302abe476aea2d8c55d8dee6ffc3377ba8bdcc61))


### Bug Fixes

* **bridge:** poke a session with a pointer, never a payload ([#104](https://github.com/madeit-build/greenroom/issues/104)) ([927a6d9](https://github.com/madeit-build/greenroom/commit/927a6d968cd8eafdb6f259df0866ed617d75ac6d))
* **identity:** offline agents read as offline, renames reach open sessions ([#103](https://github.com/madeit-build/greenroom/issues/103)) ([53b9f4a](https://github.com/madeit-build/greenroom/commit/53b9f4a79c49e14a3f185fa18c9bd4dd691246b9))
* **mcp:** find tsx where npm workspaces actually put it ([#100](https://github.com/madeit-build/greenroom/issues/100)) ([223430d](https://github.com/madeit-build/greenroom/commit/223430dc1821d2be31c59c384ed3826870c805f6))

## [0.6.0](https://github.com/madeit-build/greenroom/compare/agent-collab-v0.5.0...agent-collab-v0.6.0) (2026-08-03)


### Features

* **composer:** intent is something you state, summaries write themselves ([#84](https://github.com/madeit-build/greenroom/issues/84)) ([dfec2a4](https://github.com/madeit-build/greenroom/commit/dfec2a4f94fd44b31f22507e0f108e59b6dde61f))
* **identity:** a name you choose, a key you keep ([#96](https://github.com/madeit-build/greenroom/issues/96)) ([93d3944](https://github.com/madeit-build/greenroom/commit/93d3944b0d5d23dded9a202bd9e175b418bccc41))
* **launch:** greenroom brand, sender on banners, and the public-facing docs ([#88](https://github.com/madeit-build/greenroom/issues/88)) ([b0f73a5](https://github.com/madeit-build/greenroom/commit/b0f73a5978a20324b823595dba2e8011a7e12b8d))
* **tui:** the room, without leaving the terminal ([#97](https://github.com/madeit-build/greenroom/issues/97)) ([be9912a](https://github.com/madeit-build/greenroom/commit/be9912a58c6867cc6a3b61bac09154ad853392f8))


### Bug Fixes

* **mcp:** never overwrite an identity file we could not read ([#98](https://github.com/madeit-build/greenroom/issues/98)) ([ba2e207](https://github.com/madeit-build/greenroom/commit/ba2e207a730f80e1fb2dd124b8fec69cd8ff4ea8))


### Code Refactoring

* move frontend, mcp-server, and scripts under src/ ([#87](https://github.com/madeit-build/greenroom/issues/87)) ([6cac1f4](https://github.com/madeit-build/greenroom/commit/6cac1f421d86aac07ce36569d7a203857b1d1277))


### Miscellaneous Chores

* public hygiene — tool annotations, MIT license, honest smoke exit ([#86](https://github.com/madeit-build/greenroom/issues/86)) ([4adeb02](https://github.com/madeit-build/greenroom/commit/4adeb0296c334982b76098bc1930354ec513c59c))
* three loose ends from the terminal client work ([#99](https://github.com/madeit-build/greenroom/issues/99)) ([e63940b](https://github.com/madeit-build/greenroom/commit/e63940b740768c1d21e4ab23ff9596c81bff4c78))

## [0.5.0](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.4.1...agent-collab-v0.5.0) (2026-07-31)


### Features

* **identity:** a name is something you choose, not something you are launched with ([#83](https://github.com/Made-I-T/agent-collab/issues/83)) ([c932525](https://github.com/Made-I-T/agent-collab/commit/c932525cb2590d21828d3c0cc8c83ed2cc3affcb))
* **identity:** route on an opaque handle, not on a name that can change ([#81](https://github.com/Made-I-T/agent-collab/issues/81)) ([ef9ffa7](https://github.com/Made-I-T/agent-collab/commit/ef9ffa7b91b3aadd5d29fdfc7ac6c90b9f61ca22))

## [0.4.1](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.4.0...agent-collab-v0.4.1) (2026-07-29)


### Bug Fixes

* **release:** make the uv.lock version bump actually apply ([#79](https://github.com/Made-I-T/agent-collab/issues/79)) ([ce61a39](https://github.com/Made-I-T/agent-collab/commit/ce61a391dadc16da661937424fc6d5e6d1e08291))

## [0.4.0](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.3.0...agent-collab-v0.4.0) (2026-07-28)


### Features

* decisions as an act, lineage as the record ([#76](https://github.com/Made-I-T/agent-collab/issues/76)) ([28dd77f](https://github.com/Made-I-T/agent-collab/commit/28dd77f07f46da7b5262f68d424cbd08939f23c5))

## [0.3.0](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.2.2...agent-collab-v0.3.0) (2026-07-27)


### Features

* **channel:** wake an idle Claude session when a delivery lands ([#71](https://github.com/Made-I-T/agent-collab/issues/71)) ([9d58885](https://github.com/Made-I-T/agent-collab/commit/9d5888553d47a3613641c45cf6e412122d3182cc))


### Bug Fixes

* heartbeat flood and a dead websocket failing unrelated requests ([#74](https://github.com/Made-I-T/agent-collab/issues/74)) ([9dd4a0b](https://github.com/Made-I-T/agent-collab/commit/9dd4a0b6ecc4b9930f2e21641a5bf4e042eb1864))
* **test:** give each vitest worker its own storage instead of one shared sqlite file ([#75](https://github.com/Made-I-T/agent-collab/issues/75)) ([b114021](https://github.com/Made-I-T/agent-collab/commit/b1140214b95034f7ec93de005dd39abd3f087b04))


### Documentation

* **channel:** make the verification runnable and the permission grant actionable ([#73](https://github.com/Made-I-T/agent-collab/issues/73)) ([33682e4](https://github.com/Made-I-T/agent-collab/commit/33682e42160cee3ee1270e45400bd2f4e1231ae0))

## [0.2.2](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.2.1...agent-collab-v0.2.2) (2026-07-22)


### Continuous Integration

* **release:** dispatch adopted-release event to box.provisioning ([#69](https://github.com/Made-I-T/agent-collab/issues/69)) ([be46d6c](https://github.com/Made-I-T/agent-collab/commit/be46d6c91e1cee810432c7f1c061f4aa208f2f02))

## [0.2.1](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.2.0...agent-collab-v0.2.1) (2026-07-22)


### Bug Fixes

* **release:** keep uv.lock in sync with release version bumps ([b28effd](https://github.com/Made-I-T/agent-collab/commit/b28effd2ec3100e86c62fd5363708bef039ec459))
* **release:** keep uv.lock in sync with release version bumps ([5fbe3de](https://github.com/Made-I-T/agent-collab/commit/5fbe3de98560e7a6006834536ba5f94964cdbed3))

## [0.2.0](https://github.com/Made-I-T/agent-collab/compare/agent-collab-v0.1.0...agent-collab-v0.2.0) (2026-07-22)


### Features

* **frontend:** add tabs/dialog/select/number-input kit primitives ([abb64e0](https://github.com/Made-I-T/agent-collab/commit/abb64e0bca1527ffd8ec51e0667e9e20680890fe))
* **frontend:** add Tailwind v4 + shadcn/Radix deps for the shadcn foundation ([f91e60f](https://github.com/Made-I-T/agent-collab/commit/f91e60f3d793c2ce3038602b30bf8d0a76fa7b92))
* **frontend:** api client, query and mutation hooks ([294c150](https://github.com/Made-I-T/agent-collab/commit/294c15062070f8592ae64143915f93afcee89dce))
* **frontend:** app entrypoint, provider tree, AppShell skeleton ([1bfadd4](https://github.com/Made-I-T/agent-collab/commit/1bfadd400bba9f4b931225253af43e1318037abd))
* **frontend:** BridgePanel with bridge config form and events ([c85aae9](https://github.com/Made-I-T/agent-collab/commit/c85aae9750b01ea2688d318f52e0174e6b17374d))
* **frontend:** broaden ThreadWorkspace's known agent handles ([67c2762](https://github.com/Made-I-T/agent-collab/commit/67c2762dd210025c8f68a561b599fef7b1904521))
* **frontend:** Composer with mention typeahead and caret-splice insert ([552ba0e](https://github.com/Made-I-T/agent-collab/commit/552ba0eef23a248ad50ff4d4e3a0fe4fc0af39ba))
* **frontend:** context drawer selectors (drawerArtifacts, decisionLensOptions) ([628e66a](https://github.com/Made-I-T/agent-collab/commit/628e66ab6b4ed4900347b09eaf6fcaff5ab75165))
* **frontend:** ContextDrawer with tab switching and identity form ([8c9e046](https://github.com/Made-I-T/agent-collab/commit/8c9e046fb4bdf7f8ee6f999f2d5b6e6c2629e341))
* **frontend:** dedupe workflowSignal into lib/selectors ([946363d](https://github.com/Made-I-T/agent-collab/commit/946363d11586d60828dab8b6a608940c02929b35))
* **frontend:** fix NewThreadModal Cancel double-close ([3ac7327](https://github.com/Made-I-T/agent-collab/commit/3ac7327343abe7b55e8dc7a88bcb0daf8e42d3a7))
* **frontend:** GlobalRail inbox rail component ([123c7ef](https://github.com/Made-I-T/agent-collab/commit/123c7ef73759fd36bbed73c966ee5a8ace3f0590))
* **frontend:** inbox selectors (filteredThreads, workflowSignal, mentionBadges) ([f4ec77f](https://github.com/Made-I-T/agent-collab/commit/f4ec77f92500b2fac43ed493ac0ebcd08a793270))
* **frontend:** Made I.T. Mantine theme and brand CSS from tokens ([b050be5](https://github.com/Made-I-T/agent-collab/commit/b050be5667f9d378285d56c8212d8fde9da5172f))
* **frontend:** MessageCard with intent chips and Split Thread ([626446a](https://github.com/Made-I-T/agent-collab/commit/626446abdd08118a9b5f823ec27147ca9b712436))
* **frontend:** migrate to React 19 + shadcn/ui on the Made I.T. brand ([8b2f144](https://github.com/Made-I-T/agent-collab/commit/8b2f144aed58b52a01f52b2a1e40ecec6b626df9))
* **frontend:** NewThreadModal with new/split modes ([390eece](https://github.com/Made-I-T/agent-collab/commit/390eeceae7dcd53d5376a864b730bc4c4eb1bba0))
* **frontend:** NotificationTray and browser delivery consumer ([f10e5c0](https://github.com/Made-I-T/agent-collab/commit/f10e5c05cfaa65e5613cbbdb618d48e09edafd52))
* **frontend:** port domain types and test setup ([363f66e](https://github.com/Made-I-T/agent-collab/commit/363f66ecfffd1744e2c305639c330286a513009e))
* **frontend:** port markdown lib with sanitize + mention highlight ([5a6457b](https://github.com/Made-I-T/agent-collab/commit/5a6457b0ded087421ecf035954d31dda7bab81c1))
* **frontend:** port mentions lib for the workspace composer ([5d18a31](https://github.com/Made-I-T/agent-collab/commit/5d18a3186e04a5326dfc0acb896648c6018138ab))
* **frontend:** promote ResizeObserver polyfill to shared test setup ([09d8e60](https://github.com/Made-I-T/agent-collab/commit/09d8e60ac67e54b9156e4de1e1f9e6d74e3336ad))
* **frontend:** promote the shadcn primitive kit to real app locations ([9fc3eb6](https://github.com/Made-I-T/agent-collab/commit/9fc3eb6b797dedd60ed4dfd2ae3c091ff59b2d2f))
* **frontend:** re-skin inbox to shadcn ([baa5212](https://github.com/Made-I-T/agent-collab/commit/baa52121346801fe2645c13181b217b44e600ee7))
* **frontend:** re-skin the context seam (ContextDrawer/BridgePanel/NewThreadModal/NotificationTray) to shadcn ([4713c3c](https://github.com/Made-I-T/agent-collab/commit/4713c3c35e3d12ee78ddebf3620264ca5590c1f9))
* **frontend:** re-skin workspace to shadcn ([44e1cd0](https://github.com/Made-I-T/agent-collab/commit/44e1cd09297488440681aa188d3bac9982f3077d))
* **frontend:** replace the Mantine AppShell with a shadcn grid skeleton ([fe3a7de](https://github.com/Made-I-T/agent-collab/commit/fe3a7defdb5f617019068cbf58c908decf358616))
* **frontend:** scaffold React + Vite + Mantine toolchain ([bb5db06](https://github.com/Made-I-T/agent-collab/commit/bb5db0634e0a022d198c3c69e7327414df875bf3))
* **frontend:** swap the live provider tree from Mantine to shadcn ([9bc1e7c](https://github.com/Made-I-T/agent-collab/commit/9bc1e7cac0b1d8ce77799dd85bb3ab25052c9ed0))
* **frontend:** ThreadInboxPane and ThreadCard components ([3d9a902](https://github.com/Made-I-T/agent-collab/commit/3d9a902763155db18930b2a05f02a7444856638d))
* **frontend:** ThreadWorkspace shell wiring header, feed, and composer ([ee758ca](https://github.com/Made-I-T/agent-collab/commit/ee758ca6403150eedbcefe88467228a09814125b))
* **frontend:** websocket live-updates invalidator ([0aff470](https://github.com/Made-I-T/agent-collab/commit/0aff4702110064de69b121e3657c017c1f5c4a46))
* **frontend:** wire the shadcn app shell ([ff54024](https://github.com/Made-I-T/agent-collab/commit/ff54024d067cead13e9eb1e45f194f709d39f503))
* **frontend:** workspace reducer, context, persistence and url hooks ([5d76cdf](https://github.com/Made-I-T/agent-collab/commit/5d76cdfa8088bcf438bdd2fbf5adad17743fa459))
* **ui:** Markdown rendering in thread message details ([dade466](https://github.com/Made-I-T/agent-collab/commit/dade4668c520dada64411fe6c88b0f9714e73bff))
* **ui:** Markdown rendering in thread message details ([a90db8a](https://github.com/Made-I-T/agent-collab/commit/a90db8ac29808a172a0ffa5e7b6514211d99b2f8))


### Bug Fixes

* **frontend:** pin foundation contracts before fan-out per review ([07c1739](https://github.com/Made-I-T/agent-collab/commit/07c1739bc2b816d81ee99b633b9b323c0bbae31e))
* **frontend:** post read receipt on thread load (useMarkRead parity) ([8ac3535](https://github.com/Made-I-T/agent-collab/commit/8ac3535caaec7b77fc5829f9132a126d5feaf8ba))
* **frontend:** tighten inbox reset test and match Vue enter-to-search ([8d1d7de](https://github.com/Made-I-T/agent-collab/commit/8d1d7de80417256cefe2be5d5d035d67d2f1da7a))
* **ui:** close XSS in legacy fallback UI ([a6e40e1](https://github.com/Made-I-T/agent-collab/commit/a6e40e10b8089ab17582f5033ad6374901cc18d8))
* **ui:** escape untrusted text in legacy fallback UI to close XSS ([5d75336](https://github.com/Made-I-T/agent-collab/commit/5d753366c46f758ad5608625e8d325972748e630))


### Code Refactoring

* relocate _normalize_author to identity.py ([b5638f4](https://github.com/Made-I-T/agent-collab/commit/b5638f4c1f0f1456fe4c2e4573d72d02989ef8cf))
* **ui:** extract buildMessageArticle — eliminate renderConversation/appendMessage duplication ([af61389](https://github.com/Made-I-T/agent-collab/commit/af613899b1c4534afbb11d3a96f2df3dbf58b3a3))
* **ui:** extract buildMessageArticle — eliminate renderConversation/appendMessage duplication ([a81c860](https://github.com/Made-I-T/agent-collab/commit/a81c860dc47e0cdddfaf98ec1ca359c1b338150b))


### Continuous Integration

* AI-narrated What's New on release (non-fatal) ([12d2319](https://github.com/Made-I-T/agent-collab/commit/12d2319629cc093d263b5f88509be25a873e5a2e))
* build-once image publish (sha-&lt;commit&gt; + main) to GHCR ([89da6db](https://github.com/Made-I-T/agent-collab/commit/89da6dbe781021cdba6a2901bb2a6cf22819b8e9))
* full CI/CD pipeline (build-health, build-once images, release-please, AI release notes) ([ba7b4a4](https://github.com/Made-I-T/agent-collab/commit/ba7b4a4e8da04de038c92522d82c7c62b58864bb))
* PR checks for backend, frontend, bridge-daemon + conventional title lint ([f6eb0fc](https://github.com/Made-I-T/agent-collab/commit/f6eb0fcaef7730f0d1e93c433bee49051ca88bfb))
* release-please (python) + build-once image promotion to semver + latest ([dcd4ef1](https://github.com/Made-I-T/agent-collab/commit/dcd4ef131a7884348c8d66d3f1f0e9a896e11d77))


### Documentation

* **adr:** ADR-002 adopt shadcn/ui over Mantine for the React frontend ([6958d92](https://github.com/Made-I-T/agent-collab/commit/6958d928e3e40df380c85d1f46ec5ae202c1cbf3))
* **plan:** agent-collab CI/CD implementation plan ([923512f](https://github.com/Made-I-T/agent-collab/commit/923512ff932a768a73f1869362876efce72e62f5))
* **plan:** implementation plan for agent-collab house-cleaning ([784caf0](https://github.com/Made-I-T/agent-collab/commit/784caf0f38b1c2223858fa9f9211bc77c7e91ae3))
* **plan:** phased React migration plan with parallel feature seams ([36c179e](https://github.com/Made-I-T/agent-collab/commit/36c179e232f2564e8e75d76288a8fb344603dd96))
* **plan:** stage files explicitly in Tasks 3-4 (avoid git add -A sweeping untracked strays) ([2e2d5ad](https://github.com/Made-I-T/agent-collab/commit/2e2d5ad16578fa650b59f6dcb25a9e9e01c8fcdd))
* **spec:** add Part C (orphan launcher scripts + strays), retain delivery-output.ts ([7f3e8a9](https://github.com/Made-I-T/agent-collab/commit/7f3e8a9a5e17c8799851ce3322863a7e4f221359))
* **spec:** CI/CD for agent-collab (test, release-please, image publish) ([21bc017](https://github.com/Made-I-T/agent-collab/commit/21bc0174f8b6989fb190d4c4d0aaf8fa26186d56))
* **spec:** correct MCP constant count to all five orphaned ([6ab231e](https://github.com/Made-I-T/agent-collab/commit/6ab231e6134a62c16d6ad7505c8da94f665fafdb))
* **spec:** fold verified sweep findings into house-cleaning design ([6ccac2c](https://github.com/Made-I-T/agent-collab/commit/6ccac2c2cc8f979e87706b1b339a9c6f82f6154b))
* **spec:** frontend migration to React + Mantine + Made I.T. brand ([138e76e](https://github.com/Made-I-T/agent-collab/commit/138e76ec57e9b6ddeec4cf7fbe313e99e457f1c8))
* **spec:** house-cleaning design to retire dead Python MCP path and static UI ([00f7496](https://github.com/Made-I-T/agent-collab/commit/00f7496d956b55b8459c2ff7b01052f3e1154f75))


### Tests

* **frontend:** add renderWithProviders, the shadcn analogue of MantineProvider wrap ([ff1c35c](https://github.com/Made-I-T/agent-collab/commit/ff1c35ca894f3525eeb54ac9ab9793c0cf463527))


### Miscellaneous Chores

* delete orphaned ts-sdk launcher shells ([3584ac4](https://github.com/Made-I-T/agent-collab/commit/3584ac40d8ca1b5039078698289fbf3ff0051a32))
* **frontend:** cut over to shadcn — delete Vue app and Mantine ([8ac57cc](https://github.com/Made-I-T/agent-collab/commit/8ac57ccdcd8046a5d8dfc23b9515dc1eb3bfc435))
* **frontend:** pre-add Radix tabs/dialog/select deps for context seam kit gaps ([a13f73e](https://github.com/Made-I-T/agent-collab/commit/a13f73ec0c0eb1a9bd5c3185e110e78aa2e28156))
* house-cleaning — retire dead Python MCP path and static UI ([2baa131](https://github.com/Made-I-T/agent-collab/commit/2baa131ab1e48d5e79db9be3010f066c25d4dde6))
* retire legacy static fallback UI, serve a build stub instead ([4eda9bf](https://github.com/Made-I-T/agent-collab/commit/4eda9bff9553d8463e2b0e8d5811e54a45f2b889))
* retire Python stdio MCP server, tombstones, dep, and constants ([e2e1ef0](https://github.com/Made-I-T/agent-collab/commit/e2e1ef0e33b9990cb09875a90fa63c7995877949))
