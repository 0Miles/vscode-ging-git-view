/*---------------------------------------------------------------------------------------------
 *  Standalone helper git runs as GIT_SEQUENCE_EDITOR, following the same
 *  node-behind-a-shell-script shape as the askpass helper next door: the
 *  Node program around `runSequenceEditor`, which the desktop app runs in its
 *  main process instead (ADR-0039).
 *--------------------------------------------------------------------------------------------*/

import { runSequenceEditor } from "@ging/core/extension/sequenceEditor/sequenceEditorHelper";

process.exit(runSequenceEditor(process.argv.slice(2), process.env));
