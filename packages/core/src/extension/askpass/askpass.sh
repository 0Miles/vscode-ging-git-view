#!/bin/sh
# GING_HELPER_SWITCHES (split on spaces) and GING_HELPER_APP are the desktop
# app's (helperLaunch.ts); unset or empty, they pass nothing.
NEO_GIT_GRAPH_ASKPASS_PIPE=`mktemp`
NEO_GIT_GRAPH_ASKPASS_PIPE="$NEO_GIT_GRAPH_ASKPASS_PIPE" "$NEO_GIT_GRAPH_ASKPASS_NODE" $GING_HELPER_SWITCHES ${GING_HELPER_APP:+"$GING_HELPER_APP"} "$NEO_GIT_GRAPH_ASKPASS_MAIN" "$@"
status=$?
# No answer (GING gone, or it failed to ask): fail closed. An empty answer
# would be a yes to some of ssh's questions; a non-0 exit is a no (#529).
if [ "$status" -ne 0 ]; then
  rm -f "$NEO_GIT_GRAPH_ASKPASS_PIPE"
  exit "$status"
fi
cat "$NEO_GIT_GRAPH_ASKPASS_PIPE"
rm "$NEO_GIT_GRAPH_ASKPASS_PIPE"
