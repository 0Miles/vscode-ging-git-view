#!/bin/sh
# GING_HELPER_SWITCHES (split on spaces) and GING_HELPER_APP are the desktop
# app's (helperLaunch.ts); unset or empty, they pass nothing.
"$GING_SEQUENCE_EDITOR_NODE" $GING_HELPER_SWITCHES ${GING_HELPER_APP:+"$GING_HELPER_APP"} "$GING_SEQUENCE_EDITOR_MAIN" "$1"
