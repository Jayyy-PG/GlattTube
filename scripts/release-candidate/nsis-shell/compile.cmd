@echo off
setlocal
call "%GT_NSIS_VCVARS%" >nul || exit /b 1
cl.exe /nologo /std:c++17 /EHsc /O2 /MT /LD /DUNICODE /D_UNICODE /W4 "%GT_NSIS_SHELL%\shell.cpp" /link /Brepro /DEF:"%GT_NSIS_SHELL%\shell.def" /OUT:WinShell.dll ole32.lib shell32.lib uuid.lib
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /O2 /MT /DUNICODE /D_UNICODE /W4 "%GT_NSIS_SHELL%\shell-test.cpp" /link /OUT:shell-test.exe ole32.lib shell32.lib uuid.lib
exit /b %ERRORLEVEL%
