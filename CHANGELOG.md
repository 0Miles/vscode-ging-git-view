# Changelog

## [0.11.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.10.0...v0.11.0) (2026-12-04)


### Features

* **askpass:** route ssh's prompts through askpass, host key as a choice ([#470](https://github.com/0Miles/vscode-ging-git-view/issues/470)) ([36a87fa](https://github.com/0Miles/vscode-ging-git-view/commit/36a87fac94f54de423319b8d7079a26e0793a20a))
* **core:** add a worktree through the host's prompts ([#509](https://github.com/0Miles/vscode-ging-git-view/issues/509)) ([0e8f080](https://github.com/0Miles/vscode-ging-git-view/commit/0e8f0809f34c19de7f77dcbb8c434e17f8262ddf))
* **core:** add HostConfig.update for writing global settings ([#397](https://github.com/0Miles/vscode-ging-git-view/issues/397)) ([2014c2d](https://github.com/0Miles/vscode-ging-git-view/commit/2014c2d5f36d8eb4dbba991a8e196e273fade668))
* **core:** blame a file as a commit has it, one file at a time ([#409](https://github.com/0Miles/vscode-ging-git-view/issues/409)) ([ba806d0](https://github.com/0Miles/vscode-ging-git-view/commit/ba806d0321650a9fc2dc0a973947cf70d58c8b95))
* **core:** clone a repository, with its progress, a cancel that kills git, and nothing left behind ([#395](https://github.com/0Miles/vscode-ging-git-view/issues/395)) ([5d047d4](https://github.com/0Miles/vscode-ging-git-view/commit/5d047d4a2ce263b4d77f6dcb90c10ce242cfbeac))
* **core:** cut a file's diff into hunks, and stage or unstage one with git apply --cached ([#406](https://github.com/0Miles/vscode-ging-git-view/issues/406)) ([934998a](https://github.com/0Miles/vscode-ging-git-view/commit/934998aea397f6d95770347a392e2baa0dd47da7))
* **core:** hand a conflicted file to the configured merge tool, and mark conflicts resolved ([#410](https://github.com/0Miles/vscode-ging-git-view/issues/410)) ([cbf6bdf](https://github.com/0Miles/vscode-ging-git-view/commit/cbf6bdf9d20a9bd9779004735349eb4e46c56550))
* **core:** initialize a repository in a chosen folder ([#394](https://github.com/0Miles/vscode-ging-git-view/issues/394)) ([9d47ed9](https://github.com/0Miles/vscode-ging-git-view/commit/9d47ed90c5ac6641bab65f97f69dbfc388209433))
* **core:** keep a standalone worktree Tab standalone across sessions ([#516](https://github.com/0Miles/vscode-ging-git-view/issues/516)) ([34d042f](https://github.com/0Miles/vscode-ging-git-view/commit/34d042f457b5409f0dd965627c0b660e29b077e6))
* **core:** keep one ExtensionState per desktop Tab ([#393](https://github.com/0Miles/vscode-ging-git-view/issues/393)) ([e95b6a4](https://github.com/0Miles/vscode-ging-git-view/commit/e95b6a4206490171be719b805a356fa174da41a9))
* **core:** lock, unlock and prune worktrees through the host's prompts ([#511](https://github.com/0Miles/vscode-ging-git-view/issues/511)) ([fc3febe](https://github.com/0Miles/vscode-ging-git-view/commit/fc3febed49cee0b8357172c3b1efe69382d5bb01))
* **core:** move Manage Pull Request Providers into core ([#398](https://github.com/0Miles/vscode-ging-git-view/issues/398)) ([19c6927](https://github.com/0Miles/vscode-ging-git-view/commit/19c6927b65dcf1bb10fe86b0d123b87de001b482))
* **core:** name the worktree holding a branch git refused, and skip it in batches ([#507](https://github.com/0Miles/vscode-ging-git-view/issues/507)) ([833358a](https://github.com/0Miles/vscode-ging-git-view/commit/833358a1619a480318b367d15f2acff3acfdbae6))
* **core:** read a file at a revision or in the working tree per the file encoding ([#404](https://github.com/0Miles/vscode-ging-git-view/issues/404)) ([88d76be](https://github.com/0Miles/vscode-ging-git-view/commit/88d76be138e9819f4fcfa6716ae3bfa248595dd5))
* **core:** read a file's history across renames, a page at a time ([#408](https://github.com/0Miles/vscode-ging-git-view/issues/408)) ([d8ddc6a](https://github.com/0Miles/vscode-ging-git-view/commit/d8ddc6af139a27af84a688e485d27a545b5e3e58))
* **core:** read the working tree, stage and unstage whole files, and commit ([#403](https://github.com/0Miles/vscode-ging-git-view/issues/403)) ([79c2ea1](https://github.com/0Miles/vscode-ging-git-view/commit/79c2ea1de687039f323c8d88e11fba80f8766eec))
* **core:** read worktrees whole, and keep each Tab's repository ([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506)) ([ce3cb86](https://github.com/0Miles/vscode-ging-git-view/commit/ce3cb860163e0b3a060bc379022c1522be419547))
* **core:** remove a worktree through the host's prompts, its links out first ([#510](https://github.com/0Miles/vscode-ging-git-view/issues/510)) ([2224db6](https://github.com/0Miles/vscode-ging-git-view/commit/2224db648a3b77c93711b2a6208bd2aef78362e0))
* **core:** tell and remove a clone URL's credentials ([#471](https://github.com/0Miles/vscode-ging-git-view/issues/471)) ([e8564c9](https://github.com/0Miles/vscode-ging-git-view/commit/e8564c9c71bfe0bee9ec2ce5cd95369a8cbcda5f))
* **desktop:** add the Stash side view under Branches and Remotes ([#400](https://github.com/0Miles/vscode-ging-git-view/issues/400)) ([a4efb68](https://github.com/0Miles/vscode-ging-git-view/commit/a4efb68df31064114917499e79d7a84d45b7974a))
* **desktop:** Add Worktree and Checkout in New Worktree entries ([#509](https://github.com/0Miles/vscode-ging-git-view/issues/509)) ([aac60d4](https://github.com/0Miles/vscode-ging-git-view/commit/aac60d4f77d3df5466bdb0371ebcac8f22fc1053))
* **desktop:** add worktrees from the graph's branch and commit menus ([#513](https://github.com/0Miles/vscode-ging-git-view/issues/513)) ([1c5eb92](https://github.com/0Miles/vscode-ging-git-view/commit/1c5eb92763cab81df11c5d9e89e65ace4b6005d7))
* **desktop:** amend and sign-off in the working tree panel ([#407](https://github.com/0Miles/vscode-ging-git-view/issues/407)) ([27b964c](https://github.com/0Miles/vscode-ging-git-view/commit/27b964cb13443cca3fe5c24ccdf30af69febb08e))
* **desktop:** ask before cloning a URL with credentials in it ([#471](https://github.com/0Miles/vscode-ging-git-view/issues/471)) ([5b2d36a](https://github.com/0Miles/vscode-ging-git-view/commit/5b2d36a2a86be66c840d6250c63cd938ab861140))
* **desktop:** ask before cloning a URL with credentials in it ([#471](https://github.com/0Miles/vscode-ging-git-view/issues/471)) ([2dc28cc](https://github.com/0Miles/vscode-ging-git-view/commit/2dc28cc6422cc5b148b4e1d7667cc5877c0d70c1))
* **desktop:** ask Prompts in a host prompt overlay over the graph's dialog ([#390](https://github.com/0Miles/vscode-ging-git-view/issues/390)) ([ebe5141](https://github.com/0Miles/vscode-ging-git-view/commit/ebe51412da54881f6aafb9f7871363624f826c2f))
* **desktop:** clone from the Welcome page and the menu, asking credentials there, and open the clone in a Tab ([#395](https://github.com/0Miles/vscode-ging-git-view/issues/395)) ([126fa1a](https://github.com/0Miles/vscode-ging-git-view/commit/126fa1ac10c306c3b07f813f84cdab0d059c6e9b))
* **desktop:** clone with Tabs open, the Welcome page brought forward ([#461](https://github.com/0Miles/vscode-ging-git-view/issues/461)) ([ebd2612](https://github.com/0Miles/vscode-ging-git-view/commit/ebd261213a2ff96e5d28c9848ee840d41239de07))
* **desktop:** clone with Tabs open, the Welcome page brought forward ([#461](https://github.com/0Miles/vscode-ging-git-view/issues/461)) ([4208015](https://github.com/0Miles/vscode-ging-git-view/commit/420801513d86f220dc5649b4eddf5b00ddaca74f))
* **desktop:** draw the Branches and Remotes side views beside each Tab's graph ([#399](https://github.com/0Miles/vscode-ging-git-view/issues/399)) ([8af3104](https://github.com/0Miles/vscode-ging-git-view/commit/8af3104a02dbd96ef81da09a4945cb1e980bf3b5))
* **desktop:** epic [#291](https://github.com/0Miles/vscode-ging-git-view/issues/291) phases B6b–D — tabs, clone, settings, side views, working tree, diff, history, blame, conflicts ([a84f150](https://github.com/0Miles/vscode-ging-git-view/commit/a84f1505cd0a0a31e7fac2dcc193b6121879c518))
* **desktop:** grow the application menu into the entry to core's command services ([#396](https://github.com/0Miles/vscode-ging-git-view/issues/396)) ([bc5358d](https://github.com/0Miles/vscode-ging-git-view/commit/bc5358dcc5cc934253ee8d7ae8842b670be76894))
* **desktop:** Lock, Unlock and Prune Worktrees in the Worktrees view ([#511](https://github.com/0Miles/vscode-ging-git-view/issues/511)) ([c4578b5](https://github.com/0Miles/vscode-ging-git-view/commit/c4578b5834026c512e1ef925f48b8fe94be6b608))
* **desktop:** offer a switch to the worktree that has the branch ([#512](https://github.com/0Miles/vscode-ging-git-view/issues/512)) ([89ed3b8](https://github.com/0Miles/vscode-ging-git-view/commit/89ed3b8875dc0ef099e91cead7e6dd1e6516dc07))
* **desktop:** open a file at a revision read-only in the diff viewer ([#405](https://github.com/0Miles/vscode-ging-git-view/issues/405)) ([b7718f2](https://github.com/0Miles/vscode-ging-git-view/commit/b7718f27bb2b35846775674a7f6d500aa9b38391))
* **desktop:** open a working tree file's diff from the panel, and stage or unstage one hunk of it there ([#406](https://github.com/0Miles/vscode-ging-git-view/issues/406), [#460](https://github.com/0Miles/vscode-ging-git-view/issues/460)) ([b1ba91c](https://github.com/0Miles/vscode-ging-git-view/commit/b1ba91cbca9751408ee239174cd17fded00e3455))
* **desktop:** open a worktree in a standalone worktree Tab ([#516](https://github.com/0Miles/vscode-ging-git-view/issues/516)) ([74d70c6](https://github.com/0Miles/vscode-ging-git-view/commit/74d70c654c9d1907ed44edfecc15b7abeb177bca))
* **desktop:** open commit and working-tree diffs in a Monaco diff viewer ([#404](https://github.com/0Miles/vscode-ging-git-view/issues/404)) ([a791ee7](https://github.com/0Miles/vscode-ging-git-view/commit/a791ee751cac4e12510c32eac8990c3f2cce5215))
* **desktop:** open each repository in a Tab of its own ([#393](https://github.com/0Miles/vscode-ging-git-view/issues/393)) ([68196aa](https://github.com/0Miles/vscode-ging-git-view/commit/68196aa241c8535a79799dcf595c0c029be0083c))
* **desktop:** open files, links and terminals, and stub what has no screen yet ([#391](https://github.com/0Miles/vscode-ging-git-view/issues/391)) ([e9d54ec](https://github.com/0Miles/vscode-ging-git-view/commit/e9d54ec42f336b7b56f79fb953446f6a11be47f8))
* **desktop:** Remove… a worktree from the Worktrees view, its Tabs letting go first ([#510](https://github.com/0Miles/vscode-ging-git-view/issues/510)) ([fff7a7f](https://github.com/0Miles/vscode-ging-git-view/commit/fff7a7f858002e0b0e29477b536169e0cbe107f3))
* **desktop:** settings page, settings writes and manual theme ([#397](https://github.com/0Miles/vscode-ging-git-view/issues/397)) ([e1cc6b9](https://github.com/0Miles/vscode-ging-git-view/commit/e1cc6b9e2d86e3ab0f94bf9f8495dab55d7a8d27))
* **desktop:** show a file's blame beside it in the read-only viewer ([#409](https://github.com/0Miles/vscode-ging-git-view/issues/409)) ([8db1058](https://github.com/0Miles/vscode-ging-git-view/commit/8db10580f1b5b769a5a25284c8e3599af8f0ba42))
* **desktop:** show a file's history beside its diffs, from the CDV and the menu ([#408](https://github.com/0Miles/vscode-ging-git-view/issues/408)) ([5a348dd](https://github.com/0Miles/vscode-ging-git-view/commit/5a348dd5fc96c14552edcc90380ccb49a1cbe6b5))
* **desktop:** side views' Search Branch, View Reflog, resizable column, virtualized tree ([#459](https://github.com/0Miles/vscode-ging-git-view/issues/459)) ([09d195d](https://github.com/0Miles/vscode-ging-git-view/commit/09d195d662676dc95b0db39e3ecd85d90e31b09e))
* **desktop:** side views' Search Branch, View Reflog, resizable/collapsible column, virtualized tree ([#459](https://github.com/0Miles/vscode-ging-git-view/issues/459)) ([02c3681](https://github.com/0Miles/vscode-ging-git-view/commit/02c3681faaab48bb8ca0c3aa9b4dcfe9d3d4d7ce))
* **desktop:** the Welcome page becomes a new tab, and the window always has a Tab ([#501](https://github.com/0Miles/vscode-ging-git-view/issues/501)) ([2684319](https://github.com/0Miles/vscode-ging-git-view/commit/2684319a3542f8eec4a74eec959ffe371bb40183))
* **desktop:** thin themed scrollbars, and none on the tab strip ([#500](https://github.com/0Miles/vscode-ging-git-view/issues/500)) ([d516a22](https://github.com/0Miles/vscode-ging-git-view/commit/d516a22aba1f4d07cc400977631a97549e9a4e42))
* **webview:** add the desktop Worktrees side view ([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506)) ([85647c8](https://github.com/0Miles/vscode-ging-git-view/commit/85647c8996ee1e8566835d4ce0d51d1c0957426e))
* **webview:** draw the desktop window's tab strip over its Welcome page ([#393](https://github.com/0Miles/vscode-ging-git-view/issues/393)) ([ff6738d](https://github.com/0Miles/vscode-ging-git-view/commit/ff6738dbbff7ae600a5e9a2960ea10628b72ba88))
* **webview:** draw the desktop working tree panel beside the graph ([#403](https://github.com/0Miles/vscode-ging-git-view/issues/403)) ([fdd9fa3](https://github.com/0Miles/vscode-ging-git-view/commit/fdd9fa3e2baadf6b55c6408584889014cdbc13ce))
* **webview:** let a host entry add items to the graph's branch and commit menus ([#513](https://github.com/0Miles/vscode-ging-git-view/issues/513)) ([5edabe3](https://github.com/0Miles/vscode-ging-git-view/commit/5edabe36763d1045719a607c912b50f615177926))
* **webview:** mark a branch another worktree has checked out with the worktree icon ([#508](https://github.com/0Miles/vscode-ging-git-view/issues/508)) ([933c7eb](https://github.com/0Miles/vscode-ging-git-view/commit/933c7eb85c81fe90111b7603cb48b262bbf0ff79))
* **webview:** offer Clone Repository on the Welcome page and show a clone's progress over it ([#395](https://github.com/0Miles/vscode-ging-git-view/issues/395)) ([a1eeaa8](https://github.com/0Miles/vscode-ging-git-view/commit/a1eeaa86a595c6336554b08b7381c29be2d31c69))
* **webview:** offer Open Folder, Initialize Repository and the recent list on the Welcome page ([#394](https://github.com/0Miles/vscode-ging-git-view/issues/394)) ([4102852](https://github.com/0Miles/vscode-ging-git-view/commit/41028520b4d391f0e760c99a16b16d8fa20c151c))
* **webview:** offer the merge tool, Mark Resolved, Continue and Abort in the working tree panel ([#410](https://github.com/0Miles/vscode-ging-git-view/issues/410)) ([d4906a9](https://github.com/0Miles/vscode-ging-git-view/commit/d4906a9e340bd33e3c784e9df42532b3ff88d857))
* **webview:** Open in New Tab in the Worktrees view, the worktree icon on its Tab ([#516](https://github.com/0Miles/vscode-ging-git-view/issues/516)) ([d6589c9](https://github.com/0Miles/vscode-ging-git-view/commit/d6589c93ac96a9aa8d7caa44fcde2deb853846d2))
* **webview:** show the desktop host's diffs in a diff viewer over the graph ([#404](https://github.com/0Miles/vscode-ging-git-view/issues/404)) ([e1afa59](https://github.com/0Miles/vscode-ging-git-view/commit/e1afa5980d1db1fb37d09134805c5175cc6156f5))


### Bug Fixes

* **askpass:** mask PINs, ask ssh's ask_permission as a choice that cancels to no ([#470](https://github.com/0Miles/vscode-ging-git-view/issues/470)) ([77c3aac](https://github.com/0Miles/vscode-ging-git-view/commit/77c3aacb55078822ddc641f4383d279d1e7ce409))
* **askpass:** pass git's whole prompt through the helper ([#445](https://github.com/0Miles/vscode-ging-git-view/issues/445)) ([6fa1c51](https://github.com/0Miles/vscode-ging-git-view/commit/6fa1c510606a7bdbee5290466b46dd4f02ab87fa))
* **core:** a refused add at a stale registered path is no new worktree ([#509](https://github.com/0Miles/vscode-ging-git-view/issues/509)) ([e9aed1a](https://github.com/0Miles/vscode-ging-git-view/commit/e9aed1a8e472dd9d79baf515872f892158035cd5))
* **core:** bound repoMatch's disk lookups and find nested repos by any spelling ([#521](https://github.com/0Miles/vscode-ging-git-view/issues/521), [#522](https://github.com/0Miles/vscode-ging-git-view/issues/522)) ([eda9f28](https://github.com/0Miles/vscode-ging-git-view/commit/eda9f28ca3e077bae5558765a54283f682b4fae5))
* **core:** check a listed worktree is still this repository's, report network runs ([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506)) ([a31ff79](https://github.com/0Miles/vscode-ging-git-view/commit/a31ff79dbcbb8ea41cd8ca96408bb1d799b8b313))
* **core:** close a streamed git's stdout when killing it, so a closed file history ends ([#484](https://github.com/0Miles/vscode-ging-git-view/issues/484)) ([eff230d](https://github.com/0Miles/vscode-ging-git-view/commit/eff230d64ecdcbebf0461195ef2ea075c5fe52f6))
* **core:** close review 1 of [#507](https://github.com/0Miles/vscode-ging-git-view/issues/507) — desktop no-targets, own-key lookups, -b, watcher, cleanup ([932099f](https://github.com/0Miles/vscode-ging-git-view/commit/932099fcc4791496c709a0f284d310005c10c445))
* **core:** fail the askpass helper closed when it gets no answer ([#529](https://github.com/0Miles/vscode-ging-git-view/issues/529)) ([e53dca5](https://github.com/0Miles/vscode-ging-git-view/commit/e53dca5d9348fd8af29b3ec779cfbc5d7faa1a65))
* **core:** keep background reads off the index lock ([#451](https://github.com/0Miles/vscode-ging-git-view/issues/451), [#466](https://github.com/0Miles/vscode-ging-git-view/issues/466)) ([138bcbb](https://github.com/0Miles/vscode-ging-git-view/commit/138bcbb4af87d08f548dfd21fa60adfb0653da04))
* **core:** keep formatGitError to one line and git's messages English ([#533](https://github.com/0Miles/vscode-ging-git-view/issues/533)) ([20f07d2](https://github.com/0Miles/vscode-ging-git-view/commit/20f07d26f5514d191e8d96e1850605d3ae17908b))
* **core:** keep the hunk read off the index lock too ([#451](https://github.com/0Miles/vscode-ging-git-view/issues/451)) ([5b06bde](https://github.com/0Miles/vscode-ging-git-view/commit/5b06bde116cc2813a90652db9b7ab2dd6faaba30))
* **core:** leave ssh to the user's askpass, skip ssh's notices, fall back on a failed bind ([#532](https://github.com/0Miles/vscode-ging-git-view/issues/532)) ([34c9df4](https://github.com/0Miles/vscode-ging-git-view/commit/34c9df467c19730f3f6a1955d651e11a414c3dbe))
* **core:** look up the auto-fetch's ssh command per repository ([#532](https://github.com/0Miles/vscode-ging-git-view/issues/532)) ([fa1f2f2](https://github.com/0Miles/vscode-ging-git-view/commit/fa1f2f270e73dd8beafe5221b2883d70723979f8))
* **core:** mark a conflicted file resolved by its literal name ([#468](https://github.com/0Miles/vscode-ging-git-view/issues/468)) ([f7585f9](https://github.com/0Miles/vscode-ging-git-view/commit/f7585f983f63254652f8ecc78137124009cdc3fb))
* **core:** mask askpass prompts by what they ask, not their quoted URL ([#530](https://github.com/0Miles/vscode-ging-git-view/issues/530)) ([2236b7c](https://github.com/0Miles/vscode-ging-git-view/commit/2236b7ca2bf016308d13b21c6e368c862f96c72f))
* **core:** match a repo given by its Windows short name or another case ([#413](https://github.com/0Miles/vscode-ging-git-view/issues/413)) ([1bb5c74](https://github.com/0Miles/vscode-ging-git-view/commit/1bb5c747cda34f34f386266f4ad664a46514edc4))
* **core:** name a single resolved path on the command line ([#468](https://github.com/0Miles/vscode-ging-git-view/issues/468)) ([84c5c66](https://github.com/0Miles/vscode-ging-git-view/commit/84c5c66f75666da4af13c1dad953490afeb52c75))
* **core:** never stop a pull, and lead a failed network run's message with stdout ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([2882bca](https://github.com/0Miles/vscode-ging-git-view/commit/2882bca2d5445ca10f31e7636fd016e761facca8))
* **core:** read a lock's reason git C-quoted as it was typed ([#511](https://github.com/0Miles/vscode-ging-git-view/issues/511)) ([cfd9017](https://github.com/0Miles/vscode-ging-git-view/commit/cfd90173059770bf5d192b7d145d5b65352e521f))
* **core:** read the branch facts once per cleanup scan ([#475](https://github.com/0Miles/vscode-ging-git-view/issues/475)) ([25b26be](https://github.com/0Miles/vscode-ging-git-view/commit/25b26be1c5a33518d4af84c188c8414a75d33fae))
* **core:** route tag pushes and pulls through raw, so a host can stop them ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([3472f11](https://github.com/0Miles/vscode-ging-git-view/commit/3472f1185deffdc16cb1ada3ce2fb8067801ef84))
* **core:** run the auto-fetch tick where nothing can ask ([#532](https://github.com/0Miles/vscode-ging-git-view/issues/532)) ([c8ebf96](https://github.com/0Miles/vscode-ging-git-view/commit/c8ebf963eb54e3cd6148ca9bee10ec30e37c9cae))
* **core:** say the merge tool exited, not closed, and read no more of a file than a marker needs ([#410](https://github.com/0Miles/vscode-ging-git-view/issues/410)) ([990eb52](https://github.com/0Miles/vscode-ging-git-view/commit/990eb5200d589ccb23693a1655b275177acd09fd))
* **core:** stop a fetch's git when its host's signal aborts ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([1fbe0e5](https://github.com/0Miles/vscode-ging-git-view/commit/1fbe0e5332411ed499c5b632ac7061941d79be01))
* **core:** stop the graph's own fetch and push, and say nothing of an aborted mutation ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([e27684a](https://github.com/0Miles/vscode-ging-git-view/commit/e27684a079ad0282efaf13c968e0f665d89591c2))
* **core:** turn away an ssh host or user that reads as an option, and remove a cancelled clone only once git is gone ([#395](https://github.com/0Miles/vscode-ging-git-view/issues/395)) ([c4df0b1](https://github.com/0Miles/vscode-ging-git-view/commit/c4df0b187ce4848e6c5a77c9886e0db75610bb93))
* **desktop:** address review of the desktop Tabs ([#393](https://github.com/0Miles/vscode-ging-git-view/issues/393)) ([bd4857b](https://github.com/0Miles/vscode-ging-git-view/commit/bd4857baf9957cc33d742fbb22643fdf339bd6e2))
* **desktop:** address review of the host prompt overlay ([#390](https://github.com/0Miles/vscode-ging-git-view/issues/390)) ([a4aa10d](https://github.com/0Miles/vscode-ging-git-view/commit/a4aa10d33e165e27ee1fff6788c93139fc8c915f))
* **desktop:** bind an amend's pushed-history consent to the commit asked about ([#407](https://github.com/0Miles/vscode-ging-git-view/issues/407)) ([bffa628](https://github.com/0Miles/vscode-ging-git-view/commit/bffa628f4ef266db06032ba54faf32744784052b))
* **desktop:** close review 1 of the repository Tabs ([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506)) ([dabffc0](https://github.com/0Miles/vscode-ging-git-view/commit/dabffc02694332afaca935aaddd271813416dfdf))
* **desktop:** close the opener's ways to run a program from the repository ([#391](https://github.com/0Miles/vscode-ging-git-view/issues/391)) ([d9439ce](https://github.com/0Miles/vscode-ging-git-view/commit/d9439ce7417f13dca79c047fed5276a3cba26108))
* **desktop:** hold settingUpdated until the settings page listens, and send each write once ([#524](https://github.com/0Miles/vscode-ging-git-view/issues/524)) ([ecb91f1](https://github.com/0Miles/vscode-ging-git-view/commit/ecb91f11e559959ca703d1d1c08b2cbee806a4a0))
* **desktop:** keep a parent's suffix in a file's title, and tighten [#405](https://github.com/0Miles/vscode-ging-git-view/issues/405)'s tests ([539480a](https://github.com/0Miles/vscode-ging-git-view/commit/539480abeb93ae129c8b6f1a1b556a7822194c74))
* **desktop:** keep a Tab's own repo whose folder is gone in the recent list ([#454](https://github.com/0Miles/vscode-ging-git-view/issues/454)) ([26792eb](https://github.com/0Miles/vscode-ging-git-view/commit/26792ebcdaf108967e093b442b645deff6f4b6b4))
* **desktop:** keep a Tab's own repository whose folder is not there ([#454](https://github.com/0Miles/vscode-ging-git-view/issues/454)) ([1854ded](https://github.com/0Miles/vscode-ging-git-view/commit/1854dede7afaa8e26fe1efcd65a230091e9c77b7))
* **desktop:** keep the diff viewer from failing after it is closed ([#404](https://github.com/0Miles/vscode-ging-git-view/issues/404)) ([1ea0781](https://github.com/0Miles/vscode-ging-git-view/commit/1ea07815fbf89a8cc25853234399fa198adee002))
* **desktop:** keep the graph's shortcuts and the menu's ampersands ([#396](https://github.com/0Miles/vscode-ging-git-view/issues/396)) ([cbfb89d](https://github.com/0Miles/vscode-ging-git-view/commit/cbfb89df52e5add8ac3500bafe0c4257f27dee22))
* **desktop:** keep the recent list's entries when a Tab's graph fails, and say why a folder opens nothing ([#394](https://github.com/0Miles/vscode-ging-git-view/issues/394)) ([77a5759](https://github.com/0Miles/vscode-ging-git-view/commit/77a57591187afe000434172d781817a2a76dba11))
* **desktop:** keep the working tree panel's message box in place across redraws ([#479](https://github.com/0Miles/vscode-ging-git-view/issues/479)) ([3510eb2](https://github.com/0Miles/vscode-ging-git-view/commit/3510eb2c4afd1516cad68b81ded0be473270d5f7))
* **desktop:** name each hunk by its lines, offer the keyboard's way only in a hunk, and stage no hunk of a converted file ([#406](https://github.com/0Miles/vscode-ging-git-view/issues/406)) ([301fb0b](https://github.com/0Miles/vscode-ging-git-view/commit/301fb0b0a59e72b5504ac404387268b7bb89d0f2))
* **desktop:** name every file the working tree panel stages, never a conflicted one ([#403](https://github.com/0Miles/vscode-ging-git-view/issues/403)) ([3e38c91](https://github.com/0Miles/vscode-ging-git-view/commit/3e38c9151a20e006987ab35c275a78beb2abc944))
* **desktop:** open nothing over a clone under way, its menu entries off and later launches held until it is done ([#395](https://github.com/0Miles/vscode-ging-git-view/issues/395)) ([15b9169](https://github.com/0Miles/vscode-ging-git-view/commit/15b9169aba108e2c0adabf668780ac190dc2be2f))
* **desktop:** pin Settings.onDidUpdate's error report and per-registration entries ([#446](https://github.com/0Miles/vscode-ging-git-view/issues/446)) ([d3ba30b](https://github.com/0Miles/vscode-ging-git-view/commit/d3ba30b6570d87bea141e7516f40376ef92370b2))
* **desktop:** read a diff only from its Tab's repository, as text that fits ([#404](https://github.com/0Miles/vscode-ging-git-view/issues/404)) ([0ba8153](https://github.com/0Miles/vscode-ging-git-view/commit/0ba8153853c44d059ef9c60d7303e87f398316aa))
* **desktop:** read the branches again before refusing a worktree's branch ([#513](https://github.com/0Miles/vscode-ging-git-view/issues/513)) ([1967be3](https://github.com/0Miles/vscode-ging-git-view/commit/1967be335f5395fef2aaa7097841fb5be1a569e8))
* **desktop:** read Windows variables whatever their case ([#391](https://github.com/0Miles/vscode-ging-git-view/issues/391), [#392](https://github.com/0Miles/vscode-ging-git-view/issues/392)) ([aabf07c](https://github.com/0Miles/vscode-ging-git-view/commit/aabf07c9ff5c09a5d5851839f26e344d26d8c9bb))
* **desktop:** reflect settings written elsewhere in the open settings window ([#446](https://github.com/0Miles/vscode-ging-git-view/issues/446)) ([5baa30e](https://github.com/0Miles/vscode-ging-git-view/commit/5baa30edfb89090a2cf3440fb83d4f499109658f))
* **desktop:** refuse removing a Tab's own worktree while another Tab shows main ([#510](https://github.com/0Miles/vscode-ging-git-view/issues/510)) ([94abd08](https://github.com/0Miles/vscode-ging-git-view/commit/94abd08c8a3887001f5949611c2d4d28cd9cfff0))
* **desktop:** share the batch plan and head guard with VS Code, and keep a click's highlight ([#399](https://github.com/0Miles/vscode-ging-git-view/issues/399)) ([85b18b7](https://github.com/0Miles/vscode-ging-git-view/commit/85b18b7c0f2d60e721c8c869cdda2953b180869d))
* **desktop:** show a setting in an open settings window without reloading it ([#398](https://github.com/0Miles/vscode-ging-git-view/issues/398)) ([dde676c](https://github.com/0Miles/vscode-ging-git-view/commit/dde676c1ca402b02813fefa119495cdc488e56b1))
* **desktop:** side views' column keeps its width over a stale layout echo ([#459](https://github.com/0Miles/vscode-ging-git-view/issues/459)) ([8459a9a](https://github.com/0Miles/vscode-ging-git-view/commit/8459a9a053b6c999f53c7fb94a33b88b79b7c632))
* **desktop:** stream a file's history once, show the history opened last, and list a merge only for its own change ([#408](https://github.com/0Miles/vscode-ging-git-view/issues/408)) ([717cdac](https://github.com/0Miles/vscode-ging-git-view/commit/717cdacf5dea563cc672eb9805be1d73592b2777))
* **desktop:** tell the graph a busy Tab stayed, keep submodules in the recent list ([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506)) ([8886c2f](https://github.com/0Miles/vscode-ging-git-view/commit/8886c2fd013622873e268b3729c4f959ba4c282a))
* **desktop:** the clone's askpass route brings the Welcome page forward for ssh's choices too ([#461](https://github.com/0Miles/vscode-ging-git-view/issues/461)) ([92cddd5](https://github.com/0Miles/vscode-ging-git-view/commit/92cddd595e1b169c7c774f864bbe02eb8bd47542))
* **desktop:** wait on quit for the gits a Tab's disposal stopped ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([1d4ae05](https://github.com/0Miles/vscode-ging-git-view/commit/1d4ae0533b92a58faa7cd4c0b6e6632b232e7129))
* **desktop:** write a blame hover through a hover provider, in full or not at all ([#409](https://github.com/0Miles/vscode-ging-git-view/issues/409)) ([d8e58d6](https://github.com/0Miles/vscode-ging-git-view/commit/d8e58d6fa543b52ed38d5cf97c2c930b448f6323))
* **e2e:** stand in for the terminal only, not a detached network git ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([78287a6](https://github.com/0Miles/vscode-ging-git-view/commit/78287a62c3b786a6fe76a3612cdb650e4c2a7dcc))
* first-parent graph lines, 8.3 short-name repo matching, flaky workspaceSearch test ([d295680](https://github.com/0Miles/vscode-ging-git-view/commit/d29568059f8551df9f3eacf803f7631ee677e00e))
* **graph:** draw no line for a parent listed above its child ([#431](https://github.com/0Miles/vscode-ging-git-view/issues/431)) ([307352e](https://github.com/0Miles/vscode-ging-git-view/commit/307352ee6c1d0b17dcc82cbb953badec520b4a5f))
* **l10n:** align capture group, avatar, remote URL and clone credential wording ([#526](https://github.com/0Miles/vscode-ging-git-view/issues/526)) ([86a6f0c](https://github.com/0Miles/vscode-ging-git-view/commit/86a6f0c2c0d8bc36cae8a4ad20350438dd7be206))
* **l10n:** translate zh-cn getVersionInfo command title ([#453](https://github.com/0Miles/vscode-ging-git-view/issues/453)) ([d54497b](https://github.com/0Miles/vscode-ging-git-view/commit/d54497b47c9ab69d621c79efd33f373b609ed27e))
* match one repository under every spelling of its path ([#435](https://github.com/0Miles/vscode-ging-git-view/issues/435)) ([120f510](https://github.com/0Miles/vscode-ging-git-view/commit/120f51037b0ebf0c372b9d2235651a2c93bef346))
* stop a Tab's and the app's running network git on dispose and quit ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([789358c](https://github.com/0Miles/vscode-ging-git-view/commit/789358c520be453d6a31e3fc1fcdf4f8b80334c2))
* **vscode:** check every known-repo addition for another spelling ([#521](https://github.com/0Miles/vscode-ging-git-view/issues/521)) ([3ee41c4](https://github.com/0Miles/vscode-ging-git-view/commit/3ee41c49586f469c66f4ccc20940c449d05b3e27))
* **vscode:** deactivate stops the fetches' git and waits for it ([#450](https://github.com/0Miles/vscode-ging-git-view/issues/450)) ([6b8d2ce](https://github.com/0Miles/vscode-ging-git-view/commit/6b8d2cef95373e3fbbd9794618983dbc606c8858))
* **vscode:** draw the worktree icon from the extension's own codicon copy ([#508](https://github.com/0Miles/vscode-ging-git-view/issues/508)) ([a849541](https://github.com/0Miles/vscode-ging-git-view/commit/a8495416b2bf709ec23c4d0395878f8049f3fe31))
* **vscode:** restore only open repos still repositories, and pin every removal route ([#521](https://github.com/0Miles/vscode-ging-git-view/issues/521)) ([8fa805d](https://github.com/0Miles/vscode-ging-git-view/commit/8fa805dce6aaa5fe3dc731489e2b4e2b55d1465f))
* **vscode:** treat every spelling of a repo as one known repository ([#435](https://github.com/0Miles/vscode-ging-git-view/issues/435)) ([fdb217c](https://github.com/0Miles/vscode-ging-git-view/commit/fdb217cf894d03545146e29a3803effa03a60c72))
* **webview:** change the strip's entries in place as a clone goes ([#461](https://github.com/0Miles/vscode-ging-git-view/issues/461)) ([4bec3f3](https://github.com/0Miles/vscode-ging-git-view/commit/4bec3f3f7b749273a761e51fbefe7789b37201d2))
* **webview:** draw the first shown Search Branch group without its rule ([#535](https://github.com/0Miles/vscode-ging-git-view/issues/535)) ([306e538](https://github.com/0Miles/vscode-ging-git-view/commit/306e5389ece6bd2753ec0a5b744dc739d90a1a98))
* **webview:** move the tab stop to a Branches row right-clicked ([#535](https://github.com/0Miles/vscode-ging-git-view/issues/535)) ([44e1518](https://github.com/0Miles/vscode-ging-git-view/commit/44e15182e80bbfa2d3afe5b95169b059748a648b))
* **webview:** redraw the chips when a soft reload changes only the worktree map ([#508](https://github.com/0Miles/vscode-ging-git-view/issues/508)) ([96b3cc5](https://github.com/0Miles/vscode-ging-git-view/commit/96b3cc50cec0b0a004cc364f9e7dfb6c2fb14c61))
* **webview:** refresh the graph when the holding-worktree switch is taken ([#512](https://github.com/0Miles/vscode-ging-git-view/issues/512)) ([33fc84c](https://github.com/0Miles/vscode-ging-git-view/commit/33fc84c46022c88050378a4ffd36cce97d0ecca0))
* **webview:** share the side view tree keys and end a drag however it ends ([#534](https://github.com/0Miles/vscode-ging-git-view/issues/534), [#535](https://github.com/0Miles/vscode-ging-git-view/issues/535)) ([12b46de](https://github.com/0Miles/vscode-ging-git-view/commit/12b46dee242818cc9ba0e648ad962e4d1e060cdf))


### Performance Improvements

* **core:** ask git only about .git-bearing folders below the search start ([#438](https://github.com/0Miles/vscode-ging-git-view/issues/438)) ([711b41b](https://github.com/0Miles/vscode-ging-git-view/commit/711b41beea87958ed140238fddcf4f536d216fc8))
* **core:** put only folders with a .git entry to git in repo search ([#438](https://github.com/0Miles/vscode-ging-git-view/issues/438)) ([449ba13](https://github.com/0Miles/vscode-ging-git-view/commit/449ba132848c6680c58be9ad7192e2de8e03d1c5))
* **core:** read hunks and HEAD for the diff viewer outside any queue, and tell a conflict by the diff itself ([#406](https://github.com/0Miles/vscode-ging-git-view/issues/406)) ([acce222](https://github.com/0Miles/vscode-ging-git-view/commit/acce222f8ce150be4b9383b46a13817b5491613d))

## [0.10.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.9.0...v0.10.0) (2026-11-16)


### Features

* **core:** count a stash's untracked files and mark their origin ([37d426a](https://github.com/0Miles/vscode-ging-git-view/commit/37d426aad1ca925491158c88fb9ac97d4bc67530)), closes [#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)
* **core:** model the Stash side-view's items and files ([9336966](https://github.com/0Miles/vscode-ging-git-view/commit/9336966f400a5aeaed8a3ea69ba373d070c340bf)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* **core:** name each listed stash by its commit SHA ([bae7573](https://github.com/0Miles/vscode-ging-git-view/commit/bae7573598b77954b68bcbf9cee76f930bcb0eea)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* **core:** read a stash's untracked file from where the stash keeps it ([1cd54ef](https://github.com/0Miles/vscode-ging-git-view/commit/1cd54efec4139fa9003932d8dea0ab566b683cd5)), closes [#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)
* **core:** watch the stash log from its nearest existing folder ([76d404f](https://github.com/0Miles/vscode-ging-git-view/commit/76d404f83a3b994051c9db1e6301b605a3eae46a)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* **desktop:** add the apps/desktop skeleton and its Electron E2E ([3487242](https://github.com/0Miles/vscode-ging-git-view/commit/34872428f19c0a731a3397396e1c027688d4af08))
* **desktop:** add the apps/desktop skeleton and its Electron E2E ([f36e9ba](https://github.com/0Miles/vscode-ging-git-view/commit/f36e9ba3177a61b63be8b51a2aa6030dd9be1a72))
* **desktop:** build a dispatch per webview instance and draw the first graph ([94f690f](https://github.com/0Miles/vscode-ging-git-view/commit/94f690fce850ebad354ca751333a9b43d51f28d2))
* **desktop:** build a dispatch per webview instance and draw the first graph ([01fbe26](https://github.com/0Miles/vscode-ging-git-view/commit/01fbe261cc1d8d83ffcd34fc52604d98d24b7312))
* **desktop:** implement the non-UI host ports and the settings schema ([a8f17c4](https://github.com/0Miles/vscode-ging-git-view/commit/a8f17c41acc406b564913e1247601a156298cf88))
* **desktop:** implement the non-UI host ports and the settings schema ([7c33f1c](https://github.com/0Miles/vscode-ging-git-view/commit/7c33f1cd9475f0486ca3c3e4f53a634a1d921220))
* drop and rename stashes from the Stash side view ([52bf285](https://github.com/0Miles/vscode-ging-git-view/commit/52bf285f24699a81977c5b8199213b67a309d6fe))
* **stash-view:** apply and pop from the Stash side-view ([17461cd](https://github.com/0Miles/vscode-ging-git-view/commit/17461cd84381a0e115387f8f6c602b437b8fbb98))
* **stash:** add a read-only Stash side view ([#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)) ([9c67548](https://github.com/0Miles/vscode-ging-git-view/commit/9c67548ee2798733c11ec26731923e726ad94965))
* **stash:** add a read-only Stash side view ([#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)) ([2eeec09](https://github.com/0Miles/vscode-ging-git-view/commit/2eeec090a26b64f9c34c16a44aeafd377b068e5a))
* **stash:** apply and pop from the Stash side view, one conflict judgement ([#337](https://github.com/0Miles/vscode-ging-git-view/issues/337)) ([9d6543b](https://github.com/0Miles/vscode-ging-git-view/commit/9d6543bae4d60d18a0c6206888608ab43570bccf))
* **stash:** drop and rename from the Stash side view, ADR-0029 ([#336](https://github.com/0Miles/vscode-ging-git-view/issues/336)) ([777063d](https://github.com/0Miles/vscode-ging-git-view/commit/777063d03fe683e981a6d814c0d3f3aba9a56ed6))
* **stash:** judge apply and pop by the unmerged paths around them ([75c0e62](https://github.com/0Miles/vscode-ging-git-view/commit/75c0e62acd1cc01a5827831a63c130d465b307a4))
* **stash:** refuse a stash action whose selector no longer names its stash ([d385333](https://github.com/0Miles/vscode-ging-git-view/commit/d3853338db399004d8cdcce22dff02c979e2a8e3)), closes [#334](https://github.com/0Miles/vscode-ging-git-view/issues/334)
* **stash:** refuse stash actions whose selector moved ([#334](https://github.com/0Miles/vscode-ging-git-view/issues/334)) ([4a0e911](https://github.com/0Miles/vscode-ging-git-view/commit/4a0e911fb091067dd827c4cdff13260b8efd2321))
* **stash:** refuse stash actions whose selector moved ([#334](https://github.com/0Miles/vscode-ging-git-view/issues/334)) ([44fc3fa](https://github.com/0Miles/vscode-ging-git-view/commit/44fc3fa2348ff9f71432750821d37185b82d7080))
* **stash:** show the host's moved-stash refusal as dialogStashMoved ([77df252](https://github.com/0Miles/vscode-ging-git-view/commit/77df252b17ddef177a72169ea132ab2eed9495b4)), closes [#334](https://github.com/0Miles/vscode-ging-git-view/issues/334)
* **vscode:** add a read-only Stash side-view ([e3e6896](https://github.com/0Miles/vscode-ging-git-view/commit/e3e68960fddf60419c269d475b02a34c75fdae5e)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* **webview:** add a desktop entry beside the VS Code one ([f3d89a8](https://github.com/0Miles/vscode-ging-git-view/commit/f3d89a8a9145c0424f13f594df66988edcd4ec38))
* **webview:** hand a file row's origin back with every read of it ([9be4905](https://github.com/0Miles/vscode-ging-git-view/commit/9be49050197a9b7d8de5533770370cefee4ce3b1)), closes [#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)
* **webview:** report a stash apply or pop from the host's judgement ([c6347d6](https://github.com/0Miles/vscode-ging-git-view/commit/c6347d6e2acbb823a5450294ab040740888c52c4))


### Bug Fixes

* **blame:** use a valid theme colour id so other extensions' colours register ([#432](https://github.com/0Miles/vscode-ging-git-view/issues/432)) ([0187d08](https://github.com/0Miles/vscode-ging-git-view/commit/0187d08e3482b46d32188e0b74ccd5a1851ee324))
* **blame:** use a valid theme colour id so other extensions' colours register ([#432](https://github.com/0Miles/vscode-ging-git-view/issues/432)) ([469b34a](https://github.com/0Miles/vscode-ging-git-view/commit/469b34a691f698b1ec3b2dade0971803764bc224))
* **build:** the import guard also refuses nested actions and queries paths ([040138b](https://github.com/0Miles/vscode-ging-git-view/commit/040138b2e61e8802c13f592d3b173eeddfb62550))
* **core:** one way for the command services to find the repo, list its remotes and report a failure ([d1eecfa](https://github.com/0Miles/vscode-ging-git-view/commit/d1eecfabe829b546b2df7222a1a8420f166e93f9))
* **core:** re-read the stash list once the side-view's watch is up ([7a65a15](https://github.com/0Miles/vscode-ging-git-view/commit/7a65a15779598629b9c9c91a486fe6736a2d9957)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* **core:** read a stash's untracked files only when it has them ([a6d7354](https://github.com/0Miles/vscode-ging-git-view/commit/a6d735470c3c04a67c1e6c3a548d3e47e207868f)), closes [#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)
* **core:** reset a stash's untracked file from the stash's third parent ([1351341](https://github.com/0Miles/vscode-ging-git-view/commit/135134152a782f247e905bcaf3b18e7d9e557c97)), closes [#349](https://github.com/0Miles/vscode-ging-git-view/issues/349)
* **core:** set the global user details with no current repository, as before ([14c8bde](https://github.com/0Miles/vscode-ging-git-view/commit/14c8bdec64cf0e5ac713fcb94fbf0839beaabdaa))
* **fetch:** consolidate fetch into one core service, auto-fetch included ([#351](https://github.com/0Miles/vscode-ging-git-view/issues/351)) ([10788cf](https://github.com/0Miles/vscode-ging-git-view/commit/10788cf5c726ca0cca03e255b8e362b7ede0730f))
* **fetch:** refresh the side views after a command or timed fetch with no graph open ([#351](https://github.com/0Miles/vscode-ging-git-view/issues/351)) ([c6fa643](https://github.com/0Miles/vscode-ging-git-view/commit/c6fa643415c288d499c7a51e99943cc46b3eff4d))
* **fetch:** refresh the side views after Fetch Remote, as the other fetches do ([d689a3a](https://github.com/0Miles/vscode-ging-git-view/commit/d689a3a47dc5232ab7063435dbb6257a25b4a29a))
* **fetch:** skip an auto-fetch tick while the last one runs, and say when there is no repository ([#351](https://github.com/0Miles/vscode-ging-git-view/issues/351)) ([1451e5d](https://github.com/0Miles/vscode-ging-git-view/commit/1451e5dd2c04bc77966fdce86d27bbd239e26f33))
* **l10n:** call it "還原 index" / "还原 index" on the graph's checkbox too ([0af6bb8](https://github.com/0Miles/vscode-ging-git-view/commit/0af6bb8f9c1f65e19ee63d67f111cfeed3d36151)), closes [#338](https://github.com/0Miles/vscode-ging-git-view/issues/338)
* refuse Copy Stash Name once the stash has moved ([5ddaf99](https://github.com/0Miles/vscode-ging-git-view/commit/5ddaf991df909145a3f2b3259bf22523d5b4483a)), closes [#335](https://github.com/0Miles/vscode-ging-git-view/issues/335)
* reset a stash's untracked file from where the stash keeps it ([#349](https://github.com/0Miles/vscode-ging-git-view/issues/349)) ([284b50c](https://github.com/0Miles/vscode-ging-git-view/commit/284b50c4dc4741a7f77a2784ac0bef4e786eae9d))
* show and read a stash's untracked files in the commit details view ([#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)) ([4407950](https://github.com/0Miles/vscode-ging-git-view/commit/440795094a13880cc6cce59a3673e30c2b965ea9))
* **stash:** apply the verified stash by its SHA ([#365](https://github.com/0Miles/vscode-ging-git-view/issues/365)) ([1e88912](https://github.com/0Miles/vscode-ging-git-view/commit/1e889124b26e49b26e2038086575707e3cebee0b))
* **stash:** apply the verified stash by its SHA, not its number ([#365](https://github.com/0Miles/vscode-ging-git-view/issues/365)) ([4dc9e23](https://github.com/0Miles/vscode-ging-git-view/commit/4dc9e2309066a132a18345d3daa84c4100cc4391))
* **stash:** keep reporting a conflict when the stash list can't be read ([8fef70a](https://github.com/0Miles/vscode-ging-git-view/commit/8fef70afbe7448913ec7422bf7cb97e8ca12309e))
* **stash:** report git's own failures from the selector check as git's ([083496b](https://github.com/0Miles/vscode-ging-git-view/commit/083496ba24f4fc5187afaa4db6ead84b2da66cca)), closes [#334](https://github.com/0Miles/vscode-ging-git-view/issues/334)
* **vscode:** cancel waiting watcher batches on dispose ([137e9d1](https://github.com/0Miles/vscode-ging-git-view/commit/137e9d14a4e2f573a60015dc903dc29be389cbaf)), closes [#286](https://github.com/0Miles/vscode-ging-git-view/issues/286)
* **webview:** hand the file's origin back with Reset File to this Revision ([367a80e](https://github.com/0Miles/vscode-ging-git-view/commit/367a80e3881a1511e3174bd27173a46872ea7b56)), closes [#349](https://github.com/0Miles/vscode-ging-git-view/issues/349)


### Performance Improvements

* **commit-details:** read a stash's untracked files alongside its changes ([c71c7c7](https://github.com/0Miles/vscode-ging-git-view/commit/c71c7c70a4b85be9fbc69e63056ae54435d81e62)), closes [#332](https://github.com/0Miles/vscode-ging-git-view/issues/332)
* **core:** read the user name and email in parallel ([1b7b4a7](https://github.com/0Miles/vscode-ging-git-view/commit/1b7b4a77ba522b16e1eac0095a4b5bc624e2d827))

## [0.9.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.8.0...v0.9.0) (2026-11-10)


### Features

* **blame:** end-of-line blame annotation on the cursor line ([#306](https://github.com/0Miles/vscode-ging-git-view/issues/306)) ([63bf9b0](https://github.com/0Miles/vscode-ging-git-view/commit/63bf9b098867da453f5bf701e9be9a697bd007e5))
* **blame:** follow unsaved edits, typing, commits and checkouts ([#307](https://github.com/0Miles/vscode-ging-git-view/issues/307)) ([f25648e](https://github.com/0Miles/vscode-ging-git-view/commit/f25648ee341b55a154aedcca50756a66fc05fc69))
* **blame:** hover card on the inline blame annotation, with copyable SHAs ([#308](https://github.com/0Miles/vscode-ging-git-view/issues/308)) ([51073a1](https://github.com/0Miles/vscode-ging-git-view/commit/51073a1baf38bbdc1a3c593f8d8662893b28de09))
* **blame:** inline git blame in the editor — annotation, hover card, line diff ([#305](https://github.com/0Miles/vscode-ging-git-view/issues/305)) ([55fb65e](https://github.com/0Miles/vscode-ging-git-view/commit/55fb65e925fb028edea917e196d59af44a40b6ec))
* **blame:** let the graph select and scroll to a located commit ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([5f0dadf](https://github.com/0Miles/vscode-ging-git-view/commit/5f0dadf2c3dc6946d748af389ab4d5300b28c177))
* **blame:** link the hover to the commit's place in the GING graph ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([a0db6cc](https://github.com/0Miles/vscode-ging-git-view/commit/a0db6ccf9ef10b7d072adccb6266fd293f5d2b55))
* **blame:** locate the blamed commit in the GING graph ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([21bb971](https://github.com/0Miles/vscode-ging-git-view/commit/21bb971690bdec6f19eb080a8da7c860869faa92))
* **blame:** measure a commit's position in the graph's history ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([8a00a09](https://github.com/0Miles/vscode-ging-git-view/commit/8a00a09f4d7c0a3a520157b27f82a35e2cf80a6b))
* **blame:** open the blamed line's change in a diff editor from the hover ([#309](https://github.com/0Miles/vscode-ging-git-view/issues/309)) ([8a237f5](https://github.com/0Miles/vscode-ging-git-view/commit/8a237f5411240141381767732cd90778ceb43ab8))
* **checkout:** pull the remote into the existing local branch ([#290](https://github.com/0Miles/vscode-ging-git-view/issues/290)) ([1ac71b9](https://github.com/0Miles/vscode-ging-git-view/commit/1ac71b9be1898b86a9ee0e39fbe531333647aefd))
* **checkout:** pull the remote into the existing local branch ([#290](https://github.com/0Miles/vscode-ging-git-view/issues/290)) ([4249cd4](https://github.com/0Miles/vscode-ging-git-view/commit/4249cd4b86a3006236d1cd0c5cd0073729335648))
* **push:** advanced options to push one branch to a chosen remote and target ([67fceb7](https://github.com/0Miles/vscode-ging-git-view/commit/67fceb7413af3e3324c3afe1e86bac891ff6d67a)), closes [#303](https://github.com/0Miles/vscode-ging-git-view/issues/303)
* **push:** fold the remote ticks, target and preview under Advanced ([64b00a1](https://github.com/0Miles/vscode-ging-git-view/commit/64b00a1ede9996960b17fd0fecb118731ee2584e)), closes [#17](https://github.com/0Miles/vscode-ging-git-view/issues/17)
* **push:** push dialog advanced options for remote and target branch ([c95c091](https://github.com/0Miles/vscode-ging-git-view/commit/c95c09115e9bfba6bea6dd6346c7258728b7138c))
* **push:** show where a single-branch push goes before it is sent ([23c2785](https://github.com/0Miles/vscode-ging-git-view/commit/23c27859a369d5a80f9fdadc98cff4c51d0bb3ab)), closes [#304](https://github.com/0Miles/vscode-ging-git-view/issues/304)


### Bug Fixes

* **blame:** blame clean files with mixed line endings from disk ([#307](https://github.com/0Miles/vscode-ging-git-view/issues/307)) ([d03ea1c](https://github.com/0Miles/vscode-ging-git-view/commit/d03ea1cd7ca891fe05ff1f3d42fbadcbba4d6b52))
* **blame:** bound what the hover keeps per change ([#308](https://github.com/0Miles/vscode-ging-git-view/issues/308)) ([4955786](https://github.com/0Miles/vscode-ging-git-view/commit/4955786b20ef9d7b9e20380f3aba435690d4b83e))
* **blame:** clear the branch filter only when it hides the located commit ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([cc9d37b](https://github.com/0Miles/vscode-ging-git-view/commit/cc9d37b0682a120e297907e09ea6e11ee32a88aa))
* **blame:** code-review round 1 for live updates ([#307](https://github.com/0Miles/vscode-ging-git-view/issues/307)) ([7714e1a](https://github.com/0Miles/vscode-ging-git-view/commit/7714e1a76aa782222402d24b54e7c46efa22908d))
* **blame:** code-review round 1 for opening the line's change ([#309](https://github.com/0Miles/vscode-ging-git-view/issues/309)) ([e04e962](https://github.com/0Miles/vscode-ging-git-view/commit/e04e962c34cbff94c1a5b6964baa8d477b5a1b38))
* **blame:** code-review round 1 for the blame hover ([#308](https://github.com/0Miles/vscode-ging-git-view/issues/308)) ([5a110f7](https://github.com/0Miles/vscode-ging-git-view/commit/5a110f71b176e18e2dad20ed98f6ea3734abc957))
* **blame:** code-review round 1 for the cursor-line annotation ([#306](https://github.com/0Miles/vscode-ging-git-view/issues/306)) ([1edd657](https://github.com/0Miles/vscode-ging-git-view/commit/1edd657ed53f3b2bddf87f650896302145fab671))
* **blame:** code-review round 2 — stale versions and dead PIDs ([#306](https://github.com/0Miles/vscode-ging-git-view/issues/306)) ([3d6cfd3](https://github.com/0Miles/vscode-ging-git-view/commit/3d6cfd338854b9c0fc52a6ef6ab339d9f9ac42fb))
* **blame:** code-review round 2 for live updates ([#307](https://github.com/0Miles/vscode-ging-git-view/issues/307)) ([1d5dff2](https://github.com/0Miles/vscode-ging-git-view/commit/1d5dff29e3d9fd424e035d17196a685b3192a637))
* **blame:** hold the whole lookup to 5 s and make the toggle flip what the user sees ([1441db5](https://github.com/0Miles/vscode-ging-git-view/commit/1441db57176da4c699d31bd4e33f84e24418cbb5))
* **blame:** host review round 1 for locating the commit ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([5f2f4c1](https://github.com/0Miles/vscode-ging-git-view/commit/5f2f4c14e8306729d39ea23c4617ce362ecc6bea))
* **blame:** host review round 1 for opening the line's change ([#309](https://github.com/0Miles/vscode-ging-git-view/issues/309)) ([3f93c41](https://github.com/0Miles/vscode-ging-git-view/commit/3f93c4160e18e6e677f2e7d292a1e7f312acf11b))
* **blame:** host review round 1 for the blame hover ([#308](https://github.com/0Miles/vscode-ging-git-view/issues/308)) ([637715a](https://github.com/0Miles/vscode-ging-git-view/commit/637715a7a1a87b8e8219554724c6371c74af948e))
* **blame:** host review round 2 for locating the commit ([#310](https://github.com/0Miles/vscode-ging-git-view/issues/310)) ([98f4336](https://github.com/0Miles/vscode-ging-git-view/commit/98f43362fc741dc69cb8c6f2b63c02ea4d2206c9))
* **graph:** host review round 1 for delegated messages ([#325](https://github.com/0Miles/vscode-ging-git-view/issues/325)) ([06d23a6](https://github.com/0Miles/vscode-ging-git-view/commit/06d23a6fdf92465f7275739f36dd9f38e7a76693))
* **graph:** queue delegated messages and scope Show All to its repo ([#325](https://github.com/0Miles/vscode-ging-git-view/issues/325)) ([4748ce6](https://github.com/0Miles/vscode-ging-git-view/commit/4748ce6816731390d4ef3f382888a670d938240d))
* **graph:** queue delegated messages and scope Show All to its repo ([#325](https://github.com/0Miles/vscode-ging-git-view/issues/325)) ([7905870](https://github.com/0Miles/vscode-ging-git-view/commit/7905870ec227cc3785414eb54f90c513a834d1fc))
* **l10n:** add the Find "open details" tooltip string ([#313](https://github.com/0Miles/vscode-ging-git-view/issues/313)) ([b9d6f1c](https://github.com/0Miles/vscode-ging-git-view/commit/b9d6f1c70de4619c1889ead1bfe24cd8c6eaa144))
* **l10n:** add the Find "open details" tooltip string ([#313](https://github.com/0Miles/vscode-ging-git-view/issues/313)) ([1354c16](https://github.com/0Miles/vscode-ging-git-view/commit/1354c16d58587ce746b14654b445d9e3b79a623c))
* **l10n:** say the Find details toggle works while navigating ([#313](https://github.com/0Miles/vscode-ging-git-view/issues/313)) ([05bffb4](https://github.com/0Miles/vscode-ging-git-view/commit/05bffb48858cf421401d85cce00bc40a47847785))
* **push:** host review round 1 for the named-target lease hint ([#311](https://github.com/0Miles/vscode-ging-git-view/issues/311)) ([0e73271](https://github.com/0Miles/vscode-ging-git-view/commit/0e7327131d745a46764f80912ad7d2d6f8b92fe1))
* **push:** point a lease refused on a named target at Force ([#311](https://github.com/0Miles/vscode-ging-git-view/issues/311)) ([c5d69d0](https://github.com/0Miles/vscode-ging-git-view/commit/c5d69d02b83d0bf914766443bc6b606eccee6b99))
* **push:** point a lease refused on a renamed target at Force ([#311](https://github.com/0Miles/vscode-ging-git-view/issues/311)) ([b1f82a0](https://github.com/0Miles/vscode-ging-git-view/commit/b1f82a0d671b9de8282195f20796d0611cc05d20))
* **push:** review round for the named-target lease hint ([#311](https://github.com/0Miles/vscode-ging-git-view/issues/311)) ([6aa9ce4](https://github.com/0Miles/vscode-ging-git-view/commit/6aa9ce44d3ea56189b83f9ad404b1232f32f1625))

## [0.8.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.7.0...v0.8.0) (2026-10-31)


### Features

* **graph:** carry a copy of a dragged branch label under the pointer ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([5055779](https://github.com/0Miles/vscode-ging-git-view/commit/5055779af5c93d49adb7abd908b7569df0f4e857))
* **graph:** move a branch by dragging its label onto a commit ([468c19f](https://github.com/0Miles/vscode-ging-git-view/commit/468c19fab61e2afbfca43f22593a51a89b12dc17))
* **graph:** move a branch by dragging its label onto a commit ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([dc93666](https://github.com/0Miles/vscode-ging-git-view/commit/dc936660bcd6e33db953ff0e28f52b9e98fb7c2b))
* **graph:** open Reset when the checked-out branch is dropped ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([eccf57b](https://github.com/0Miles/vscode-ging-git-view/commit/eccf57bf90958e13d8e786d6e245136f9101d11f))
* **graph:** show the progress dialog while a dragged branch moves ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([2dd16a6](https://github.com/0Miles/vscode-ging-git-view/commit/2dd16a6395378b0654e606d3d35f00c2d9ea4857))
* **reset:** offer Keep in the Reset dialog ([1b6ff29](https://github.com/0Miles/vscode-ging-git-view/commit/1b6ff297f76b388da338f1b81564d21d631c2c47))
* **reset:** offer Keep in the Reset dialog ([9332887](https://github.com/0Miles/vscode-ging-git-view/commit/933288769331b930981c3d33a2b79f02e05bd9a7)), closes [#207](https://github.com/0Miles/vscode-ging-git-view/issues/207)
* **webview:** freeze the control bar and column headers at the top ([a983a61](https://github.com/0Miles/vscode-ging-git-view/commit/a983a61c03d07459f011773bbe48eac61a86f331))
* **webview:** freeze the control bar and column headers at the top ([675bb40](https://github.com/0Miles/vscode-ging-git-view/commit/675bb4018d8817c55ea90e4957640f836420a943)), closes [#206](https://github.com/0Miles/vscode-ging-git-view/issues/206)
* **webview:** make the dialog's file list and buttons keyboard-operable ([#145](https://github.com/0Miles/vscode-ging-git-view/issues/145)) ([d815fd0](https://github.com/0Miles/vscode-ging-git-view/commit/d815fd0b61bdb7692f580a7ea52f35f303d16f76))
* **webview:** make the dialog's file list and buttons keyboard-operable ([#145](https://github.com/0Miles/vscode-ging-git-view/issues/145)) ([86b99e1](https://github.com/0Miles/vscode-ging-git-view/commit/86b99e18d30b56db80d555e184ae097b433d5182))


### Bug Fixes

* clear the 15 raw issues filed during the gtw-76 run ([70416e5](https://github.com/0Miles/vscode-ging-git-view/commit/70416e5daef99292133aee2bfc689977390f682f))
* dedupe stash rows that --reflog already lists ([#105](https://github.com/0Miles/vscode-ging-git-view/issues/105)) ([273b433](https://github.com/0Miles/vscode-ging-git-view/commit/273b4334816f4857c9efa4cd9d245190a011c3c7))
* dedupe stash rows that --reflog already lists ([#105](https://github.com/0Miles/vscode-ging-git-view/issues/105)) ([6cbe796](https://github.com/0Miles/vscode-ging-git-view/commit/6cbe7965fadedf519ff021babcdfecfe93e7decf))
* dedupe stash rows that --reflog already lists ([#105](https://github.com/0Miles/vscode-ging-git-view/issues/105)) ([c7f6a42](https://github.com/0Miles/vscode-ging-git-view/commit/c7f6a42fddb70240e72f0da1a8ddd065fb6af6b4))
* **graph:** centre a progress dialog that has no buttons ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([92b067a](https://github.com/0Miles/vscode-ging-git-view/commit/92b067a60fc2dccd79b07d1863b77b44838f7516))
* **graph:** cover commit order and remote branches defaults too ([#211](https://github.com/0Miles/vscode-ging-git-view/issues/211)) ([56f38df](https://github.com/0Miles/vscode-ging-git-view/commit/56f38dfc9c75a1318eadbc6d3134ea91c0191674))
* **graph:** draw only the first parent when history follows first parents ([f184a13](https://github.com/0Miles/vscode-ging-git-view/commit/f184a135c83877fc75af9f3f257680267ae32c44))
* **graph:** draw only the first parent when history follows first parents ([#205](https://github.com/0Miles/vscode-ging-git-view/issues/205)) ([f0b8dec](https://github.com/0Miles/vscode-ging-git-view/commit/f0b8dec199ef81c2a0a3a64557f01118668fb83f))
* **graph:** drop Dismiss from a moving branch's progress dialog ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([a2b6883](https://github.com/0Miles/vscode-ging-git-view/commit/a2b68830b9e3addd42ff836b3b8bb0b9056aa7dd))
* **graph:** hold a branch drag's confirmation to what it said ([#208](https://github.com/0Miles/vscode-ging-git-view/issues/208)) ([f3f8df2](https://github.com/0Miles/vscode-ging-git-view/commit/f3f8df2a49e3cd5ca11a1975dc369845de3a1ba7))
* **graph:** keep the line to a loaded second parent in first-parent mode ([#205](https://github.com/0Miles/vscode-ging-git-view/issues/205)) ([ef7d463](https://github.com/0Miles/vscode-ging-git-view/commit/ef7d463eb4f1e45d35b12522cd4d6cb250271d1e))
* **graph:** reload when a Repository Setting default changes in VS Code settings ([#211](https://github.com/0Miles/vscode-ging-git-view/issues/211)) ([dcffcdb](https://github.com/0Miles/vscode-ging-git-view/commit/dcffcdbcab938490e32bb744d47df9db45b6abd1))
* **graph:** reload when a Repository Setting default changes in VS Code settings ([#211](https://github.com/0Miles/vscode-ging-git-view/issues/211)) ([bc128fd](https://github.com/0Miles/vscode-ging-git-view/commit/bc128fd269ae1e26d131c01285f59b0a24b0a852))
* **graph:** reload when a Repository Setting default changes in VS Code's settings ([#211](https://github.com/0Miles/vscode-ging-git-view/issues/211)) ([f543b6e](https://github.com/0Miles/vscode-ging-git-view/commit/f543b6e62117237bbec9504bc7249a5541a26f6c))
* **harness:** answer the webview's load requests with their own token ([#235](https://github.com/0Miles/vscode-ging-git-view/issues/235)) ([663a9d9](https://github.com/0Miles/vscode-ging-git-view/commit/663a9d9396b907e73afe74f9bb1b53aa14331468))
* **l10n:** fix graph, zh-TW description and mixed-width punctuation ([#156](https://github.com/0Miles/vscode-ging-git-view/issues/156)) ([aa4369d](https://github.com/0Miles/vscode-ging-git-view/commit/aa4369de0a39006c11f72c7cc63d15c4bb41d57a))
* **l10n:** fix graph, zh-TW description and mixed-width punctuation ([#156](https://github.com/0Miles/vscode-ging-git-view/issues/156)) ([8c8c2a6](https://github.com/0Miles/vscode-ging-git-view/commit/8c8c2a67bc15355a2e802c54e85b01af94f834c2))
* **l10n:** keep 选取 in the zh-CN Source Control selection setting ([#156](https://github.com/0Miles/vscode-ging-git-view/issues/156)) ([03f71f7](https://github.com/0Miles/vscode-ging-git-view/commit/03f71f7b12f01a5d3eac70d8445c2fdbce60ca4f))
* **l10n:** repair zh-TW/zh-CN wording and add a punctuation check ([#155](https://github.com/0Miles/vscode-ging-git-view/issues/155), [#156](https://github.com/0Miles/vscode-ging-git-view/issues/156)) ([4fb4780](https://github.com/0Miles/vscode-ging-git-view/commit/4fb478066075c7f141876dba3a17ebfb1bd3f2c2))
* **l10n:** restore label/tab wording over-replaced by tag ([#155](https://github.com/0Miles/vscode-ging-git-view/issues/155)) ([d03eedb](https://github.com/0Miles/vscode-ging-git-view/commit/d03eedbcb18825d992539b40268e82bc08b291d7))
* **l10n:** restore label/tab wording over-replaced by tag ([#155](https://github.com/0Miles/vscode-ging-git-view/issues/155)) ([a2b23aa](https://github.com/0Miles/vscode-ging-git-view/commit/a2b23aabde4b78255e26197658326d0b8b6d9ec7))
* **l10n:** word the zh-CN editor tab as 选项卡 ([#155](https://github.com/0Miles/vscode-ging-git-view/issues/155)) ([de2e620](https://github.com/0Miles/vscode-ging-git-view/commit/de2e6201b0bc996b154718cd2e39846ce4ae8959))
* **l10n:** word the zh-CN Source Control selection setting in mainland terms ([#156](https://github.com/0Miles/vscode-ging-git-view/issues/156)) ([294d3d3](https://github.com/0Miles/vscode-ging-git-view/commit/294d3d32d3ccbed06f06580c1c04c0e93ca9fec2))
* never splice a stash that --reflog will list ([#105](https://github.com/0Miles/vscode-ging-git-view/issues/105)) ([bdafd28](https://github.com/0Miles/vscode-ging-git-view/commit/bdafd287bbdd009aa6f1d75f3fcc54e4ad44ddfc))
* **push:** explain a lease refused for stale info ([#201](https://github.com/0Miles/vscode-ging-git-view/issues/201)) ([7523846](https://github.com/0Miles/vscode-ging-git-view/commit/752384606f3edf719288567410fada663cff8d8d))
* **push:** explain a lease refused for stale info ([#201](https://github.com/0Miles/vscode-ging-git-view/issues/201)) ([a0d6825](https://github.com/0Miles/vscode-ging-git-view/commit/a0d68253b49d8872f7e09096a76b1f36d5a68bf6))
* **push:** report every remote's failure for tag pushes and remote deletes ([#264](https://github.com/0Miles/vscode-ging-git-view/issues/264)) ([346e70f](https://github.com/0Miles/vscode-ging-git-view/commit/346e70f5146bb52b902d7c206c3e44d85a2a034d))
* **push:** report every remote's refusal, after every remote has answered ([#264](https://github.com/0Miles/vscode-ging-git-view/issues/264)) ([e93f232](https://github.com/0Miles/vscode-ging-git-view/commit/e93f232af089966995905aea0d602e311b848067))
* **push:** type batch results per action and explain stale-info lease refusals ([#202](https://github.com/0Miles/vscode-ging-git-view/issues/202), [#201](https://github.com/0Miles/vscode-ging-git-view/issues/201)) ([a2feb5f](https://github.com/0Miles/vscode-ging-git-view/commit/a2feb5f594414be04569818bdfb404ffe31bfc94))
* **push:** word the stale-info explanation in each bundle's own terms ([#201](https://github.com/0Miles/vscode-ging-git-view/issues/201)) ([b73134a](https://github.com/0Miles/vscode-ging-git-view/commit/b73134ab724aafaf1f923e9ef9e3af4a8237c39c))
* **reset:** describe Keep as moving the branch and keeping changes ([0a51681](https://github.com/0Miles/vscode-ging-git-view/commit/0a516814f5357cdc0d72f3e0894e31b03d7b557c)), closes [#207](https://github.com/0Miles/vscode-ging-git-view/issues/207)
* **webview:** bind form dialogs to the repository state at consent ([#132](https://github.com/0Miles/vscode-ging-git-view/issues/132)) ([3875152](https://github.com/0Miles/vscode-ging-git-view/commit/3875152be59a4919f3d4b618ac9548e4e122eea0))
* **webview:** bind form dialogs to the repository state at consent ([#132](https://github.com/0Miles/vscode-ging-git-view/issues/132)) ([1bccbd4](https://github.com/0Miles/vscode-ging-git-view/commit/1bccbd471b264293ced78d4e644fe102b7a4a641))
* **webview:** bind the graph table's chip, header and resize handlers within #commitTable ([#166](https://github.com/0Miles/vscode-ging-git-view/issues/166)) ([9891ba7](https://github.com/0Miles/vscode-ging-git-view/commit/9891ba77aa9d4d2dc1e79ea31a951e84b31d6586))
* **webview:** bind the graph table's chip, header and resize handlers within #commitTable ([#166](https://github.com/0Miles/vscode-ging-git-view/issues/166)) ([eb87fb7](https://github.com/0Miles/vscode-ging-git-view/commit/eb87fb78a0d9020e4e773ce42eb5882ea7e5a846))
* **webview:** bind the rest of the form dialogs to the moment of consent ([#132](https://github.com/0Miles/vscode-ging-git-view/issues/132)) ([55d6584](https://github.com/0Miles/vscode-ging-git-view/commit/55d658444267563e98fd7ec67394fb67f5af8959))
* **webview:** bring a docked CDV's commit out from under the panel ([#231](https://github.com/0Miles/vscode-ging-git-view/issues/231)) ([cbc7acf](https://github.com/0Miles/vscode-ging-git-view/commit/cbc7acf8b95df3e3c05af0f0da1a4db1a1c5ddb2))
* **webview:** bring a docked CDV's commit out from under the panel ([#231](https://github.com/0Miles/vscode-ging-git-view/issues/231)) ([7d077d3](https://github.com/0Miles/vscode-ging-git-view/commit/7d077d3abaab7f1a529944cc3e6a087196e73ab6))
* **webview:** centre Find's match when the CDV it opened cannot load ([#256](https://github.com/0Miles/vscode-ging-git-view/issues/256)) ([e4cbf67](https://github.com/0Miles/vscode-ging-git-view/commit/e4cbf67fc8b4df3aeaab931c5c5067719ede0879))
* **webview:** centre the Commit Details View on its measured block ([#216](https://github.com/0Miles/vscode-ging-git-view/issues/216)) ([4b15368](https://github.com/0Miles/vscode-ging-git-view/commit/4b15368d185c8479580b774a3a04877e60fdd71a))
* **webview:** centre the Commit Details View on its measured block ([#216](https://github.com/0Miles/vscode-ging-git-view/issues/216)) ([85137f3](https://github.com/0Miles/vscode-ging-git-view/commit/85137f3b3f63d9aea6210d5f7db265abebd9bd5c))
* **webview:** centre the Commit Details View on its measured block ([#216](https://github.com/0Miles/vscode-ging-git-view/issues/216)) ([10b31e5](https://github.com/0Miles/vscode-ging-git-view/commit/10b31e5d860213a52a42e9b4627f1dfd7bedafdf))
* **webview:** claim the busy indicator for a menu commit-order change ([#245](https://github.com/0Miles/vscode-ging-git-view/issues/245)) ([f27edb1](https://github.com/0Miles/vscode-ging-git-view/commit/f27edb1fc6de278b39e32de73844e3728d758a8c))
* **webview:** close a context menu anchored in the graph before a redraw ([#126](https://github.com/0Miles/vscode-ging-git-view/issues/126)) ([d1a2fd0](https://github.com/0Miles/vscode-ging-git-view/commit/d1a2fd0a7980aca502c0659739d96915cef4388b))
* **webview:** close a context menu anchored in the graph before a redraw ([#126](https://github.com/0Miles/vscode-ging-git-view/issues/126)) ([77d5194](https://github.com/0Miles/vscode-ging-git-view/commit/77d51949a2f0876b8ee6b8a9c26df6a18e05aac3))
* **webview:** close a context menu anchored in the graph before a redraw ([#126](https://github.com/0Miles/vscode-ging-git-view/issues/126)) ([d779e9a](https://github.com/0Miles/vscode-ging-git-view/commit/d779e9a32d5bedbf31dcf5fbade603331615c448))
* **webview:** close an open context menu when a dialog takes the screen ([#218](https://github.com/0Miles/vscode-ging-git-view/issues/218)) ([13e3eee](https://github.com/0Miles/vscode-ging-git-view/commit/13e3eee72387ecd3d9c72adedbeefbb4e5e4c5bd))
* **webview:** fill ref names into l10n templates with fillTemplate ([#264](https://github.com/0Miles/vscode-ging-git-view/issues/264)) ([8564012](https://github.com/0Miles/vscode-ging-git-view/commit/85640123eaa3f377907ef7caafea20e567cd5126))
* **webview:** hold the page still behind a modal dialog ([#230](https://github.com/0Miles/vscode-ging-git-view/issues/230)) ([c811557](https://github.com/0Miles/vscode-ging-git-view/commit/c811557d29cab20306cea745cbc445adeeedb066))
* **webview:** hold the page still behind a modal dialog ([#230](https://github.com/0Miles/vscode-ging-git-view/issues/230)) ([365c7af](https://github.com/0Miles/vscode-ging-git-view/commit/365c7af5ab00b1936ec0143394af136c2fe75cb1))
* **webview:** keep cleanup refetch and scan results off a replacing dialog ([#127](https://github.com/0Miles/vscode-ging-git-view/issues/127)) ([7db2771](https://github.com/0Miles/vscode-ging-git-view/commit/7db27714ab1c9725ad52c8f7308009622414b95a))
* **webview:** keep Find in place when a pending step's branch is gone ([#246](https://github.com/0Miles/vscode-ging-git-view/issues/246)) ([4705c5a](https://github.com/0Miles/vscode-ging-git-view/commit/4705c5a4c59ee8338b2bbb309d43b09e8b966b7f))
* **webview:** keep focus off &lt;body&gt; on head chips and CDV links across a redraw ([#251](https://github.com/0Miles/vscode-ging-git-view/issues/251)) ([2c9ed2f](https://github.com/0Miles/vscode-ging-git-view/commit/2c9ed2fa34fe6f496bea5b23d2dc5c33b6767eb0))
* **webview:** keep focus on the frozen header row from scrolling the page ([9ff0cf7](https://github.com/0Miles/vscode-ging-git-view/commit/9ff0cf79adbc744a3ca7aedad00a2f92eab2fb36)), closes [#206](https://github.com/0Miles/vscode-ging-git-view/issues/206)
* **webview:** keep rows clear of the docked Commit Details View when scrolling ([#217](https://github.com/0Miles/vscode-ging-git-view/issues/217)) ([81e71cb](https://github.com/0Miles/vscode-ging-git-view/commit/81e71cb9cb1be19d1ab7187d382fdb58e6893d11))
* **webview:** keep rows clear of the docked Commit Details View when scrolling ([#217](https://github.com/0Miles/vscode-ging-git-view/issues/217)) ([5334363](https://github.com/0Miles/vscode-ging-git-view/commit/53343634317288f47d312d5c5dba4963eb2045d5))
* **webview:** keep rows clear of the docked Commit Details View when scrolling ([#217](https://github.com/0Miles/vscode-ging-git-view/issues/217)) ([86723ea](https://github.com/0Miles/vscode-ging-git-view/commit/86723ead4f453232848c51b6ea82f35aaa112b83))
* **webview:** keep the CDV file list's tab stop across a redraw ([#129](https://github.com/0Miles/vscode-ging-git-view/issues/129)) ([090586e](https://github.com/0Miles/vscode-ging-git-view/commit/090586eb76a8003f6ec3eb6e88d93ba3a033a807))
* **webview:** keep the CDV file list's tab stop across a redraw ([#129](https://github.com/0Miles/vscode-ging-git-view/issues/129)) ([f556614](https://github.com/0Miles/vscode-ging-git-view/commit/f5566140287b7f79d0ca3aac50f5de31983e5e72))
* **webview:** keep the CDV file list's tab stop across a redraw ([#129](https://github.com/0Miles/vscode-ging-git-view/issues/129)) ([8ce1a18](https://github.com/0Miles/vscode-ging-git-view/commit/8ce1a1852ecdcd2e734a7d3103149de644f7aaba))
* **webview:** keep the commit row in sight when centring a tall panel ([#216](https://github.com/0Miles/vscode-ging-git-view/issues/216)) ([5d56c19](https://github.com/0Miles/vscode-ging-git-view/commit/5d56c19c750ca237fd0a108e1c4ce2e1d35ae0ad))
* **webview:** let a confirmed Find step supersede a pending one ([#247](https://github.com/0Miles/vscode-ging-git-view/issues/247)) ([2608cc6](https://github.com/0Miles/vscode-ging-git-view/commit/2608cc604214268129ef0ddc025a861efac72925))
* **webview:** let a later Find press supersede a pending step ([#247](https://github.com/0Miles/vscode-ging-git-view/issues/247)) ([d373375](https://github.com/0Miles/vscode-ging-git-view/commit/d373375179ad1ffff40dd6aad0db9879acc7afd6))
* **webview:** make dialogs modal end to end ([#127](https://github.com/0Miles/vscode-ging-git-view/issues/127), [#134](https://github.com/0Miles/vscode-ging-git-view/issues/134), [#230](https://github.com/0Miles/vscode-ging-git-view/issues/230), [#141](https://github.com/0Miles/vscode-ging-git-view/issues/141), [#145](https://github.com/0Miles/vscode-ging-git-view/issues/145)) ([06eeee9](https://github.com/0Miles/vscode-ging-git-view/commit/06eeee9c83e5be45f2be7b0393fa90f6ec494e20))
* **webview:** make modal dialogs modal to the keyboard ([#141](https://github.com/0Miles/vscode-ging-git-view/issues/141)) ([556ca57](https://github.com/0Miles/vscode-ging-git-view/commit/556ca572d9d0a69041ec9110004fd67dcb661d94))
* **webview:** make modal dialogs modal to the keyboard ([#141](https://github.com/0Miles/vscode-ging-git-view/issues/141)) ([f8af71f](https://github.com/0Miles/vscode-ging-git-view/commit/f8af71f480f3ca4373e7a18c47b0198b0a856d75))
* **webview:** measure CDV scroll-into-view and bring docked commits out from under the panel ([#228](https://github.com/0Miles/vscode-ging-git-view/issues/228), [#231](https://github.com/0Miles/vscode-ging-git-view/issues/231)) ([a8f508d](https://github.com/0Miles/vscode-ging-git-view/commit/a8f508d3f6dea425a23ca75cdf4b5267fc83390e))
* **webview:** measure the CDV's up/down scroll on screen ([#228](https://github.com/0Miles/vscode-ging-git-view/issues/228)) ([76756b1](https://github.com/0Miles/vscode-ging-git-view/commit/76756b1920c43356e238ef077a84c4a0a583c8b0))
* **webview:** measure the CDV's up/down scroll on screen ([#228](https://github.com/0Miles/vscode-ging-git-view/issues/228)) ([3dcc013](https://github.com/0Miles/vscode-ging-git-view/commit/3dcc013993c458cc323a751f55515447688559f9))
* **webview:** owe Find's late step dialogs and drop debts from a left repository ([#243](https://github.com/0Miles/vscode-ging-git-view/issues/243), [#269](https://github.com/0Miles/vscode-ging-git-view/issues/269)) ([fb58bf5](https://github.com/0Miles/vscode-ging-git-view/commit/fb58bf5706e923065aaa256c9b0a10b70fa31da2))
* **webview:** owe late host answers instead of writing over the user's dialog ([#243](https://github.com/0Miles/vscode-ging-git-view/issues/243)) ([cb271af](https://github.com/0Miles/vscode-ging-git-view/commit/cb271affbfa5b05a5642adc1555ed62d214d24ae))
* **webview:** pay an owed batch summary only if it was owed when the slot emptied ([#134](https://github.com/0Miles/vscode-ging-git-view/issues/134)) ([7e79853](https://github.com/0Miles/vscode-ging-git-view/commit/7e79853c2c1bc466f0591ea4ea0c93f769ff6266))
* **webview:** push to the remotes a form showed, by name ([#132](https://github.com/0Miles/vscode-ging-git-view/issues/132)) ([a664046](https://github.com/0Miles/vscode-ging-git-view/commit/a664046563307eae9971405239d881c294eadb52))
* **webview:** put the dialog backing above every other layer ([#218](https://github.com/0Miles/vscode-ging-git-view/issues/218)) ([8cd04ed](https://github.com/0Miles/vscode-ging-git-view/commit/8cd04ed4008abf595d57748252440fe7f196789f))
* **webview:** put the dialog backing above every other layer ([#218](https://github.com/0Miles/vscode-ging-git-view/issues/218)) ([99e8816](https://github.com/0Miles/vscode-ging-git-view/commit/99e88162ce0d9288700bda20421319e93608fb7f))
* **webview:** put the dialog backing above every other layer ([#218](https://github.com/0Miles/vscode-ging-git-view/issues/218)) ([e8ad1a6](https://github.com/0Miles/vscode-ging-git-view/commit/e8ad1a6afe7f83ee5b5f1aa63abb614664d1be04))
* **webview:** queue owed batch summaries so a second abandoned run cannot overwrite the first ([#253](https://github.com/0Miles/vscode-ging-git-view/issues/253)) ([f7aeaad](https://github.com/0Miles/vscode-ging-git-view/commit/f7aeaad376da0a7b31923707d9f403bd6d52e93d))
* **webview:** refuse a rebase --onto whose repo moved under it ([#132](https://github.com/0Miles/vscode-ging-git-view/issues/132)) ([35d21db](https://github.com/0Miles/vscode-ging-git-view/commit/35d21db0d71123a4e9527df0b57ee09ed33ad93f))
* **webview:** release busy loads on throw; add Find, busy, CDV and direct-write vocabulary ([#138](https://github.com/0Miles/vscode-ging-git-view/issues/138), [#118](https://github.com/0Miles/vscode-ging-git-view/issues/118), [#81](https://github.com/0Miles/vscode-ging-git-view/issues/81), [#157](https://github.com/0Miles/vscode-ging-git-view/issues/157)) ([ba80e5b](https://github.com/0Miles/vscode-ging-git-view/commit/ba80e5bbe523f5f4516f5ef3ebd6cc38a39a84d7))
* **webview:** release load callbacks when a handler or close-out throws ([#138](https://github.com/0Miles/vscode-ging-git-view/issues/138)) ([8d9f773](https://github.com/0Miles/vscode-ging-git-view/commit/8d9f773848ed8d3b42a05a05bc0c4cd62d9f945c))
* **webview:** release load callbacks when a handler or close-out throws ([#138](https://github.com/0Miles/vscode-ging-git-view/issues/138)) ([70078f2](https://github.com/0Miles/vscode-ging-git-view/commit/70078f2ef49efbe311530bf8f2ef3ce1bd7fc23b))
* **webview:** release the load gate when a request fails to send ([#241](https://github.com/0Miles/vscode-ging-git-view/issues/241)) ([942ffdd](https://github.com/0Miles/vscode-ging-git-view/commit/942ffdd3dbcd0224d88f34d289cd4072c4d667b2))
* **webview:** remember the CDV file tab stop under the panel's drawn identity ([#268](https://github.com/0Miles/vscode-ging-git-view/issues/268)) ([c659862](https://github.com/0Miles/vscode-ging-git-view/commit/c6598625a70077d30aec788de8a897fe819161f0))
* **webview:** retry a waiting ref action when a commit request fails to send ([#241](https://github.com/0Miles/vscode-ging-git-view/issues/241)) ([e4b9f21](https://github.com/0Miles/vscode-ging-git-view/commit/e4b9f21bb7b6d9892b374700bab5a3507d48a144))
* **webview:** run the pending ref action even when a close-out throws ([#138](https://github.com/0Miles/vscode-ging-git-view/issues/138)) ([ca046bc](https://github.com/0Miles/vscode-ging-git-view/commit/ca046bc414bfdddefe1fe9cf9bb8ae17bc317cf2))
* **webview:** scope the uncommitted-row rewrite and keep hidden column widths ([#261](https://github.com/0Miles/vscode-ging-git-view/issues/261)) ([f6b6c8a](https://github.com/0Miles/vscode-ging-git-view/commit/f6b6c8a7d9ab8b870d780acc9be742680416302f))
* **webview:** scroll once when Find opens the CDV, and keep docked space across a swap ([#256](https://github.com/0Miles/vscode-ging-git-view/issues/256)) ([5347592](https://github.com/0Miles/vscode-ging-git-view/commit/53475922de97a1d643204219df6adc08998b219e))
* **webview:** tell a dialog's dismissal hook whether the user or the system closed it ([#134](https://github.com/0Miles/vscode-ging-git-view/issues/134)) ([876fa02](https://github.com/0Miles/vscode-ging-git-view/commit/876fa026db1d28c6ebdc9497a6ef9927afc58b37))
* **webview:** tell a dialog's dismissal hook whether the user or the system closed it ([#134](https://github.com/0Miles/vscode-ging-git-view/issues/134)) ([2ee69d2](https://github.com/0Miles/vscode-ging-git-view/commit/2ee69d2c217a6536991780f493217c60d9ab8124))
* **webview:** tell only the refusal when an owed force-delete offer outlives a repo switch ([#243](https://github.com/0Miles/vscode-ging-git-view/issues/243)) ([f867cfd](https://github.com/0Miles/vscode-ging-git-view/commit/f867cfdfac02e4b6de43230f74b65372052bff49))
* **webview:** tie progress dialog answers to the dialog that asked ([#127](https://github.com/0Miles/vscode-ging-git-view/issues/127)) ([b1a7239](https://github.com/0Miles/vscode-ging-git-view/commit/b1a72394213c5106f0e98795cc93f1e29ab125fa))
* **webview:** tie progress dialog answers to the dialog that asked ([#127](https://github.com/0Miles/vscode-ging-git-view/issues/127)) ([ef02572](https://github.com/0Miles/vscode-ging-git-view/commit/ef025724967a61a88aa2c532ad3205fd54dad22f))

## [0.7.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.6.1...v0.7.0) (2026-09-27)


### Features

* **webview:** a Repository Settings dialog behind a toolbar gear ([2cfc426](https://github.com/0Miles/vscode-ging-git-view/commit/2cfc426329f4def6391d738afdb237b6c57733c6)), closes [#183](https://github.com/0Miles/vscode-ging-git-view/issues/183) [#175](https://github.com/0Miles/vscode-ging-git-view/issues/175)
* **webview:** a Repository Settings drawer behind a toolbar gear ([ed82dde](https://github.com/0Miles/vscode-ging-git-view/commit/ed82dde9b4157523605280355e673a6eb0a8d040))
* **webview:** Repository Settings slides out of the gear, and applies as it changes ([8f87f57](https://github.com/0Miles/vscode-ging-git-view/commit/8f87f57be30ef57c005e8cc560b9aa1395ae0fc1))


### Bug Fixes

* **l10n:** call first-parent-only what it shows, the mainline ([26fd886](https://github.com/0Miles/vscode-ging-git-view/commit/26fd886892ce8004e9a3765a18105bf7ba5ea2d9))
* **push:** drop doubled emphasis in the zh lease-refused copy ([b97e3f3](https://github.com/0Miles/vscode-ging-git-view/commit/b97e3f3fad8524b99adc1ae9f66ef2baeb318225)), closes [#198](https://github.com/0Miles/vscode-ging-git-view/issues/198)
* **push:** explain a batch lease refused for an unintegrated remote tip ([31e0f06](https://github.com/0Miles/vscode-ging-git-view/commit/31e0f06f067439d1243dd0f058833ac94434487e)), closes [#199](https://github.com/0Miles/vscode-ging-git-view/issues/199) [#193](https://github.com/0Miles/vscode-ging-git-view/issues/193)
* **push:** force-with-lease only over a remote tip that was integrated ([798c674](https://github.com/0Miles/vscode-ging-git-view/commit/798c6746571b4b49359334ec32a6a1cb993cad4f))
* **push:** only force-with-lease over a remote tip that was integrated ([4c1b16e](https://github.com/0Miles/vscode-ging-git-view/commit/4c1b16ed084c7d8baf5ca5b331c4777d2295a0b6)), closes [#198](https://github.com/0Miles/vscode-ging-git-view/issues/198) [#193](https://github.com/0Miles/vscode-ging-git-view/issues/193)


### Performance Improvements

* land [#190](https://github.com/0Miles/vscode-ging-git-view/issues/190) on main — two quadratic layout walks, and a dispatch that checks itself ([8568c15](https://github.com/0Miles/vscode-ging-git-view/commit/8568c15daccdc212e52f6c956999a156859113c8))

## [0.6.1](https://github.com/0Miles/vscode-ging-git-view/compare/v0.6.0...v0.6.1) (2026-09-04)


### Bug Fixes

* **git-client:** build the client before the setters commit to it ([1eb280c](https://github.com/0Miles/vscode-ging-git-view/commit/1eb280c6c2c99907586eb5acc9d8152f2b5ed5b1))
* give GING a terminal state for a Current repository that is gone ([6fe851f](https://github.com/0Miles/vscode-ging-git-view/commit/6fe851fa6f80bfe583b78159e6b3cae1199e243c))
* **l10n:** git refuses, it does not "may refuse" ([5f4fded](https://github.com/0Miles/vscode-ging-git-view/commit/5f4fdedc186289c4616c17a2a96a922e0362f114))
* **repo-boot:** seed the graph with a repository it can actually open ([6eeb465](https://github.com/0Miles/vscode-ging-git-view/commit/6eeb465dbd30693eb9ddd7e251d615ab43e78e4a))
* **repo-selection:** bind the git client before selectRepo commits to it ([9aa58de](https://github.com/0Miles/vscode-ging-git-view/commit/9aa58de877cc1898cf7caf3315d3cbd363303ae8))
* **repo-selection:** refuse a repository that is empty or gone ([9e8f90c](https://github.com/0Miles/vscode-ging-git-view/commit/9e8f90c78c447f66660573d5fba323c9efba5c64))
* **repo-state:** resolve the persisted repo path before anything reads it ([084af45](https://github.com/0Miles/vscode-ging-git-view/commit/084af45eaad6f50f0b44578d6ca0d70e109af17f))
* the graph must not land on a repository nobody chose ([a1f63bc](https://github.com/0Miles/vscode-ging-git-view/commit/a1f63bc9f0e0ecc58d3b67e5d8f62d2a2da0e313))
* **ui:** polish branch cleanup feedback ([bdc0a3d](https://github.com/0Miles/vscode-ging-git-view/commit/bdc0a3dc5c976636a928fa53fc4b515e95f3384c))
* **ui:** polish branch cleanup feedback ([2ccdc39](https://github.com/0Miles/vscode-ging-git-view/commit/2ccdc39ab462870be30cda63ed58b6439fe15362))
* **webview:** "no repository" is an answer, not a repository path ([cbfb28b](https://github.com/0Miles/vscode-ging-git-view/commit/cbfb28bd90872652d423e656a70aa8068ea35c36))
* **webview:** a navigation must settle what it abandoned, and ignore what predates it ([c1dbaca](https://github.com/0Miles/vscode-ging-git-view/commit/c1dbacafbfcf245b696e4bf08daa39bc698439fc))
* **webview:** close the holes the first pass at the no-repository state left ([1116f7f](https://github.com/0Miles/vscode-ging-git-view/commit/1116f7f4ec749ba687a18068b1bdd2bd59da5172))
* **webview:** hiding a remote is a navigation, not a droppable refresh ([3742412](https://github.com/0Miles/vscode-ging-git-view/commit/37424126d43503811089f773979034165e5ca5c7))
* **webview:** navigation abandons the load in flight ([#84](https://github.com/0Miles/vscode-ging-git-view/issues/84)) ([2cbbe3f](https://github.com/0Miles/vscode-ging-git-view/commit/2cbbe3f23adc95d397deb79f95714d9d08672ec2))
* **webview:** navigation abandons the load in flight ([#84](https://github.com/0Miles/vscode-ging-git-view/issues/84)) ([a07b58c](https://github.com/0Miles/vscode-ging-git-view/commit/a07b58c5a19d0b3b1f5029b0f52700c5f3cca5ba))
* **webview:** navigation abandons the load in flight ([#84](https://github.com/0Miles/vscode-ging-git-view/issues/84)) ([9c24e9c](https://github.com/0Miles/vscode-ging-git-view/commit/9c24e9c9d8278eb2bdb9d0ed417acfda43eeed55))

## [0.6.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.5.0...v0.6.0) (2026-09-01)


### ⚠ BREAKING CHANGES

* **rebase:** replay both commits the compared range names
* **rebase:** the `ging-git-view.contextMenuActions.commit.rebaseOnto` setting key is removed. The range rebase is now the same menu entry as the plain one and is hidden by `contextMenuActions.commit.rebase`. A `rebaseOnto` key left in user settings is ignored. Removing it also resolves the contradiction #172 left behind, where the plain entry could emit `rebaseOnto` while `commit.rebaseOnto` was switched off.

### Features

* **rebase:** choose the git command from which commits are kept ([84be267](https://github.com/0Miles/vscode-ging-git-view/commit/84be267a49640af8b476eadc8ef6bcb0a6d35e2e))
* **rebase:** list the commits a rebase will replay, each tickable ([5ae24ca](https://github.com/0Miles/vscode-ging-git-view/commit/5ae24ca6ec59df6103f521149889373668699c01))
* **rebase:** replay both commits the compared range names ([90b46ad](https://github.com/0Miles/vscode-ging-git-view/commit/90b46add7c9a7e4f7f5d94c4112dc60d1ff62cf1))
* **rebase:** the compared range takes over the existing rebase entries ([1a94e02](https://github.com/0Miles/vscode-ging-git-view/commit/1a94e022ffbd5778d6a622ff48d936c04d3d0675))


### Bug Fixes

* **l10n:** translate the View Diff actions in zh-tw and zh-cn ([6e8dace](https://github.com/0Miles/vscode-ging-git-view/commit/6e8dace70cf07d4a907e82f922201c0878623542))
* **l10n:** translate the View Diff actions in zh-tw and zh-cn ([8dec46e](https://github.com/0Miles/vscode-ging-git-view/commit/8dec46e8b0eefb91f712746a03f151d70682911e))
* **rebase:** keep the replay checklist's promises when the range holds a merge ([48c8122](https://github.com/0Miles/vscode-ging-git-view/commit/48c81221fbf22d3954614c9943cedaf1ee90d8bb))
* **rebase:** let the command preview speak for the dialog ([a29252e](https://github.com/0Miles/vscode-ging-git-view/commit/a29252ef3564d864739d6bce951d712dcea91338))
* **rebase:** print the ref name the rebase runs against, not its HTML ([83189a4](https://github.com/0Miles/vscode-ging-git-view/commit/83189a46a19f40d641be80663220df81b94d431a))

## [0.5.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.4.0...v0.5.0) (2026-08-31)


### ⚠ BREAKING CHANGES

* **webview:** load-more-on-scroll, fixed and on by default ([#90](https://github.com/0Miles/vscode-ging-git-view/issues/90))

### Features

* rebase a selected commit range onto another commit, and configurable pull request providers ([#62](https://github.com/0Miles/vscode-ging-git-view/issues/62)) ([d654f19](https://github.com/0Miles/vscode-ging-git-view/commit/d654f19bd872b8b9dc13771948c1863822fd21f6))
* **webview:** load-more-on-scroll, fixed and on by default ([#90](https://github.com/0Miles/vscode-ging-git-view/issues/90)) ([b58af65](https://github.com/0Miles/vscode-ging-git-view/commit/b58af65cd39ab947d56800783c4e57bb6c5ebe20))


### Bug Fixes

* **adr:** fail the check on an ADR reference written as a path ([5814725](https://github.com/0Miles/vscode-ging-git-view/commit/5814725ff8886069b0debf3c3dea894dd1b726de))
* **adr:** fail the check on an ADR reference written as a path ([b803f95](https://github.com/0Miles/vscode-ging-git-view/commit/b803f9577dc0983ed153228d5cd7866b2c94d630)), closes [#59](https://github.com/0Miles/vscode-ging-git-view/issues/59)
* **branches:** arm the selection suppression only when a branch is cleared ([#66](https://github.com/0Miles/vscode-ging-git-view/issues/66)) ([2fc3f43](https://github.com/0Miles/vscode-ging-git-view/commit/2fc3f4364b323ea3bb00a36ad78924679a4562b6))
* **extension:** a repo switch gives up on the suppression's missing event ([4b4ca16](https://github.com/0Miles/vscode-ging-git-view/commit/4b4ca1666a3c503372c1efdb70f5735ae31f6e9c)), closes [#43](https://github.com/0Miles/vscode-ging-git-view/issues/43)
* **extension:** only a real repo switch gives up on the awaited event ([f6f4221](https://github.com/0Miles/vscode-ging-git-view/commit/f6f422188f85b6e9bcd0b0da461eee0785c540a7)), closes [#43](https://github.com/0Miles/vscode-ging-git-view/issues/43)
* **l10n:** say it the way a zh-CN reader would ([4df0616](https://github.com/0Miles/vscode-ging-git-view/commit/4df06161e073cb17d77aac7758b277faf74ebf04))
* **l10n:** say it the way a zh-CN reader would ([9b6b987](https://github.com/0Miles/vscode-ging-git-view/commit/9b6b987e74b7df94bdca9d110be91d559409b4c0))
* **l10n:** the load-more count is an increment, not a button's payload ([27427bc](https://github.com/0Miles/vscode-ging-git-view/commit/27427bc50fc635ca7828b7e446fb9b089cb92adc))
* **l10n:** the load-more count is an increment, not a button's payload ([3dc0cc7](https://github.com/0Miles/vscode-ging-git-view/commit/3dc0cc77c5461f6bbf3fe1599424a7a982039a4c)), closes [#75](https://github.com/0Miles/vscode-ging-git-view/issues/75)
* **tests:** the guard on a missing menu item never fired ([2153419](https://github.com/0Miles/vscode-ging-git-view/commit/215341951cd59b638ffac307f0eba3c05c51431e))
* **tests:** the guard on a missing menu item never fired ([5024091](https://github.com/0Miles/vscode-ging-git-view/commit/502409139f1e4a6a6978c612eeb0f01641217e8c)), closes [#131](https://github.com/0Miles/vscode-ging-git-view/issues/131)
* **webview:** a batch run survives losing the dialog that held its question ([#125](https://github.com/0Miles/vscode-ging-git-view/issues/125)) ([68078d2](https://github.com/0Miles/vscode-ging-git-view/commit/68078d22b952c467374119a60383b8e3b467727e))
* **webview:** close the last two ways a redraw moves the reader ([#114](https://github.com/0Miles/vscode-ging-git-view/issues/114)) ([6bfd3b1](https://github.com/0Miles/vscode-ging-git-view/commit/6bfd3b12f6ad9d11546929fd7d0262a9c2306bfa))
* **webview:** four ways the graph acted on something the user was not looking at ([9fd2a77](https://github.com/0Miles/vscode-ging-git-view/commit/9fd2a7780ed0706cd9364157b573c655adf8f07d))
* **webview:** reach the footer by keyboard, and stop the redraw laying out twice ([#123](https://github.com/0Miles/vscode-ging-git-view/issues/123)) ([69ff854](https://github.com/0Miles/vscode-ging-git-view/commit/69ff8541057db8e4d0d2be3511d14ebbc5b8cf13))
* **webview:** say the four refusals that were said in silence ([f25f55a](https://github.com/0Miles/vscode-ging-git-view/commit/f25f55a21d54e91d5f40b08266bbcf5e0bb12190)), closes [#137](https://github.com/0Miles/vscode-ging-git-view/issues/137)
* **webview:** stop the wheel widening the graph behind a dialog ([5f2f0c4](https://github.com/0Miles/vscode-ging-git-view/commit/5f2f0c48cfbe20dd034391b7cff25ad9ee4d58c0)), closes [#124](https://github.com/0Miles/vscode-ging-git-view/issues/124)
* **webview:** the dialog's commit rows are not the graph's to act on ([49ea6c6](https://github.com/0Miles/vscode-ging-git-view/commit/49ea6c6de4c2435fdf96a3a135c1918340b94ebf)), closes [#144](https://github.com/0Miles/vscode-ging-git-view/issues/144)
* **webview:** the dialog's file rows are not the panel's to act on ([bb31994](https://github.com/0Miles/vscode-ging-git-view/commit/bb31994d59f0c846c1d25a329f21699843d59a5f)), closes [#128](https://github.com/0Miles/vscode-ging-git-view/issues/128)
* **webview:** the graph's commit rows are the graph's to read as well ([faa70ba](https://github.com/0Miles/vscode-ging-git-view/commit/faa70ba0ac2464492c2ac64c071d7bd710cacd6e))
* **webview:** the graph's commit rows are the graph's to read as well ([690179c](https://github.com/0Miles/vscode-ging-git-view/commit/690179c47927bf30bff91355629d908258c2a896)), closes [#150](https://github.com/0Miles/vscode-ging-git-view/issues/150)
* **webview:** what the dialog asked about may not be what Yes acts on ([#139](https://github.com/0Miles/vscode-ging-git-view/issues/139)) ([cc6b893](https://github.com/0Miles/vscode-ging-git-view/commit/cc6b89304b6964608efc95aad2166e1f13de0b2c))

## [0.4.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.3.2...v0.4.0) (2026-08-15)


### Features

* **branches:** 清理候選 branch 的對話框 ([#40](https://github.com/0Miles/vscode-ging-git-view/issues/40)) ([0422ec9](https://github.com/0Miles/vscode-ging-git-view/commit/0422ec9686ee1fbb0e753e34cd2646bd464ce0f1))
* **graph:** reach every context menu from the keyboard ([#37](https://github.com/0Miles/vscode-ging-git-view/issues/37)) ([805b1a6](https://github.com/0Miles/vscode-ging-git-view/commit/805b1a68ca9b3fc85178a2699747d778db86d4d3))
* **webview:** report webview failures to the Output Channel ([#41](https://github.com/0Miles/vscode-ging-git-view/issues/41)) ([b6e8b15](https://github.com/0Miles/vscode-ging-git-view/commit/b6e8b150503d9f266cd4e35f91cbab56988f6927))

## [0.3.2](https://github.com/0Miles/vscode-ging-git-view/compare/v0.3.1...v0.3.2) (2026-08-11)


### Bug Fixes

* **fetch:** prune deleted remote-tracking branches by default ([#34](https://github.com/0Miles/vscode-ging-git-view/issues/34)) ([c892d8c](https://github.com/0Miles/vscode-ging-git-view/commit/c892d8c8f7f31754d724eae43e1c868ec10c97fd))
* **graph:** stop the graph panel multiplying across host restarts ([#32](https://github.com/0Miles/vscode-ging-git-view/issues/32)) ([860a047](https://github.com/0Miles/vscode-ging-git-view/commit/860a0476500ce0fefe7a88c70d379251104c117b))
* **graph:** sweep graph tabs the accumulation bug already left behind ([87cf7be](https://github.com/0Miles/vscode-ging-git-view/commit/87cf7be3aae1cbcb3e52b5023b5ebbba7c18216d))

## [0.3.1](https://github.com/0Miles/vscode-ging-git-view/compare/v0.3.0...v0.3.1) (2026-08-05)


### Bug Fixes

* **branches:** address code-review findings on the catalogue refactor ([72af9d4](https://github.com/0Miles/vscode-ging-git-view/commit/72af9d41efa5d57bf972e935a10eee085532d751))
* **graph:** gate the repo dropdown on VSCode's repo-selection mode ([021ace1](https://github.com/0Miles/vscode-ging-git-view/commit/021ace1247d22ea250bba551085a8a691e23bf21))
* **graph:** keep the focused repo in view when arrowing the dropdown ([adf96bf](https://github.com/0Miles/vscode-ging-git-view/commit/adf96bf452ab0a8f50332a4febd6655b9e75d870))
* **graph:** show a repo dropdown in the toolbar when several repos are known ([09b9d21](https://github.com/0Miles/vscode-ging-git-view/commit/09b9d21ef1008adc570df952a8da812220106244)), closes [#16](https://github.com/0Miles/vscode-ging-git-view/issues/16)
* **graph:** stop the repo title swallowing clicks and its own tooltip ([bd44c57](https://github.com/0Miles/vscode-ging-git-view/commit/bd44c576cfd1dbaed058eed94b4b538d97e64095))
* **harness:** align seeded messages with the current ResponseMessage types ([#28](https://github.com/0Miles/vscode-ging-git-view/issues/28)) ([db6986d](https://github.com/0Miles/vscode-ging-git-view/commit/db6986db232c52c353a80057111c3b6df6752749)), closes [#14](https://github.com/0Miles/vscode-ging-git-view/issues/14)
* **watcher:** stop muting the file watcher for query messages ([#27](https://github.com/0Miles/vscode-ging-git-view/issues/27)) ([b4e3aa6](https://github.com/0Miles/vscode-ging-git-view/commit/b4e3aa657ab89f788bc76baabc4710dedcb8c03a))

## [0.3.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.2.0...v0.3.0) (2026-08-03)


### Features

* **branches:** act on the whole selection in the sidebar menu ([e691493](https://github.com/0Miles/vscode-ging-git-view/commit/e69149327807b651786955b587aaae81a0e7feea))
* **graph:** dress the context menus as native ones, with icons and keyboard navigation ([1c7c716](https://github.com/0Miles/vscode-ging-git-view/commit/1c7c716afcd644039971f3f221fa15bed98a7bc4))
* **graph:** report the branch filter in the toolbar, and let it be cleared there ([70050b2](https://github.com/0Miles/vscode-ging-git-view/commit/70050b293e55cca8045746b363433ac19fbf50b0))


### Bug Fixes

* **branches:** offer the force delete a failed delete was meant to offer ([99e9d91](https://github.com/0Miles/vscode-ging-git-view/commit/99e9d91e4ab7ed2da75eb309571db3b5ad6f10b8))

## [0.2.0](https://github.com/0Miles/vscode-ging-git-view/compare/v0.1.0...v0.2.0) (2026-08-03)


### Features

* add button at scm title ([#43](https://github.com/0Miles/vscode-ging-git-view/issues/43)) ([6477346](https://github.com/0Miles/vscode-ging-git-view/commit/6477346402abcd3adade1d45642d0225163dc710))
* add initial test suite and CI configuration ([#7](https://github.com/0Miles/vscode-ging-git-view/issues/7)) ([0b66a23](https://github.com/0Miles/vscode-ging-git-view/commit/0b66a238fd8d1e474e38be37db82151464512413))
* add internationalization support ([#35](https://github.com/0Miles/vscode-ging-git-view/issues/35)) ([59374d6](https://github.com/0Miles/vscode-ging-git-view/commit/59374d613dccf6e299654bbadc302685a660c2cd))
* Branches & Remotes sidebar views ([28be27e](https://github.com/0Miles/vscode-ging-git-view/commit/28be27e346a71973654d14389889a8ddb214d25c))
* **branches:** check whether a branch still has unmerged changes ([ec427e9](https://github.com/0Miles/vscode-ging-git-view/commit/ec427e95b72093e84f74892b17c2276da27c6b7b))
* **branches:** date the branch the unmerged check measured against ([7397892](https://github.com/0Miles/vscode-ging-git-view/commit/73978920141654e8cb3b66119e8c5e5820ed7176))
* **branches:** date the check's basis from the reflog when there is one ([47afb2e](https://github.com/0Miles/vscode-ging-git-view/commit/47afb2e7da997296b2c6919ac9f284c682057095))
* **branches:** list the branch's commits in the unmerged-changes dialog ([047015d](https://github.com/0Miles/vscode-ging-git-view/commit/047015da98a88420a72a30f77f48639f0f6058e7))
* **branches:** mark and hide branches merged into the default branch ([fdf4a00](https://github.com/0Miles/vscode-ging-git-view/commit/fdf4a002331ed40f484ee4fb221778764e5e8dc4))
* commit-graph webview UI & styling ([7824be6](https://github.com/0Miles/vscode-ging-git-view/commit/7824be6d4d8cbd06d749294512782d386012b87a))
* extension host & native Source Control integration ([8662ec2](https://github.com/0Miles/vscode-ging-git-view/commit/8662ec24e7bfe6c29fbe4cf23c658d43d3b7272f))
* Git backend — history queries, actions & utilities ([caedea2](https://github.com/0Miles/vscode-ging-git-view/commit/caedea2d6099a35eda948216e1e39006772a659c))
* introduce gitClient based on simple-git ([#13](https://github.com/0Miles/vscode-ging-git-view/issues/13)) ([d402f18](https://github.com/0Miles/vscode-ging-git-view/commit/d402f181cfabfd472bf910db5fe331f197d25c4b))
* **scm:** add graph button on the focused repository row ([8622bf6](https://github.com/0Miles/vscode-ging-git-view/commit/8622bf69812a0d2a5f74ea246e492796d5e15693))
* Traditional & Simplified Chinese localization ([9807c48](https://github.com/0Miles/vscode-ging-git-view/commit/9807c48698ada765f83f1f5c5bb1fdc9be1c5cbe))


### Bug Fixes

* **avatars:** drop inherited hardcoded GitLab token, make it a user setting ([a09bf8d](https://github.com/0Miles/vscode-ging-git-view/commit/a09bf8db3c3bc17efc442d6cd762ec6ee215b2cc))
* **branches:** correct the unmerged-changes report and its docs ([9574c67](https://github.com/0Miles/vscode-ging-git-view/commit/9574c676d8a0130122472add40bfaf12a457b556))
* **branches:** keep one-line answers in a plain dialog ([55ec9cd](https://github.com/0Miles/vscode-ging-git-view/commit/55ec9cd67e1cddd326ac6298bb2507ce870b0ca7))
* **branches:** repair the layout of the unmerged-changes dialog ([cb9f5cd](https://github.com/0Miles/vscode-ging-git-view/commit/cb9f5cd322de1aa27a8b89675b09f3c9386e5954))
* escape HTML in git output before rendering  ([#42](https://github.com/0Miles/vscode-ging-git-view/issues/42)) ([6df298b](https://github.com/0Miles/vscode-ging-git-view/commit/6df298bf98c6dcf390abc9752f421ad0d57478be))
* extension not activating in devcontainer ([81f4fca](https://github.com/0Miles/vscode-ging-git-view/commit/81f4fcac6d2dc76565e83c401231274b8a20ed10))
* extension test regression after i18n support ([#37](https://github.com/0Miles/vscode-ging-git-view/issues/37)) ([1351fcb](https://github.com/0Miles/vscode-ging-git-view/commit/1351fcb7483697b08ce27310facfc4a53f2161ff))
* **l10n:** complete missing translations and add CI validation ([#39](https://github.com/0Miles/vscode-ging-git-view/issues/39)) ([8cf46e5](https://github.com/0Miles/vscode-ging-git-view/commit/8cf46e588a95f80cefe2ad2b0ba9a84a8a39d053))
* **l10n:** lead Chinese menu labels with the action ([8a1d39a](https://github.com/0Miles/vscode-ging-git-view/commit/8a1d39a3e70a9eaf121b99076c3a5938fc536e8d))
* prevent star activation event ([258c184](https://github.com/0Miles/vscode-ging-git-view/commit/258c184715a8109306f6a7b4a9e2457c7bf10a6d))
* remove information message ([#15](https://github.com/0Miles/vscode-ging-git-view/issues/15)) ([f5b0582](https://github.com/0Miles/vscode-ging-git-view/commit/f5b0582d18bd1258fd1d7b231ab3a0b95a48553f)), closes [#14](https://github.com/0Miles/vscode-ging-git-view/issues/14)
* **tests:** restore LANG env var after branch tests ([24d836a](https://github.com/0Miles/vscode-ging-git-view/commit/24d836a4c9aed0ff01128983591227108ff70214))
* **test:** use longer timeout in workspaceWatcher deduplication test ([dfeb865](https://github.com/0Miles/vscode-ging-git-view/commit/dfeb865da7894b36a23b1f3aa6b351fdb7f8f1be))

## 0.1.0

Initial release of **GING**.
