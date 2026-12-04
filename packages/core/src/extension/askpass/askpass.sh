#!/bin/sh
NEO_GIT_GRAPH_ASKPASS_PIPE=`mktemp`
NEO_GIT_GRAPH_ASKPASS_PIPE="$NEO_GIT_GRAPH_ASKPASS_PIPE" "$NEO_GIT_GRAPH_ASKPASS_NODE" "$NEO_GIT_GRAPH_ASKPASS_MAIN" "$@"
status=$?
# No answer (GING gone, or it failed to ask): fail closed. An empty answer
# would be a yes to some of ssh's questions; a non-0 exit is a no (#529).
if [ "$status" -ne 0 ]; then
  rm -f "$NEO_GIT_GRAPH_ASKPASS_PIPE"
  exit "$status"
fi
cat "$NEO_GIT_GRAPH_ASKPASS_PIPE"
rm "$NEO_GIT_GRAPH_ASKPASS_PIPE"
