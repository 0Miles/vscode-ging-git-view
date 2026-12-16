@echo off
rem GING's `ging` command (#710) for Windows: `ging [path]` opens the
rem repository at path, or the one the terminal is in, in GING.
rem
rem It hands its arguments to GING's own executable after --ging-cli and does
rem nothing else: the app makes the paths absolute, starts itself detached from
rem the terminal and exits, and with it this script (apps/desktop/src/cliShim.ts).
rem A batch file cannot read its arguments safely, so it reads none: %* is
rem handed on as typed.
rem
rem Installed in the app's resources\bin, which the installer adds to the
rem user's PATH (build-resources/installer.nsh).
setlocal
"%~dp0..\..\GING.exe" --ging-cli %*
exit /b %ERRORLEVEL%
