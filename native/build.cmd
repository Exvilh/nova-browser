@echo off
rem Builds the prototype into native\out. Needs Visual Studio Build Tools and the Windows SDK.
setlocal
cd /d "%~dp0"
node fetch-sdk.mjs || exit /b 1
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -products * -latest -property installationPath`) do set VS=%%i
set "PATH=%PATH%;%ProgramFiles(x86)%\Microsoft Visual Studio\Installer"
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
if not exist out mkdir out
for %%e in (Fullscreen:vs Blur:ps Glass:ps) do for /f "tokens=1,2 delims=:" %%a in ("%%e") do (
  fxc /nologo /O3 /T %%b_5_0 /E %%a /Fh out\%%a.h /Vn k%%a prototype\glass.hlsl >nul || exit /b 1
)
set SDK=third_party\webview2\build\native
cl /nologo /std:c++20 /utf-8 /EHsc /O2 /W4 /MT /DUNICODE /D_UNICODE /DNOMINMAX /guard:cf /I out /external:W0 /external:I %SDK%\include prototype\main.cpp /Fo:out\main.obj /Fe:out\nova-prototype.exe /link /SUBSYSTEM:WINDOWS /guard:cf /CETCOMPAT %SDK%\x64\WebView2LoaderStatic.lib windowsapp.lib d3d11.lib dxgi.lib d2d1.lib dwrite.lib user32.lib gdi32.lib shlwapi.lib shell32.lib advapi32.lib ole32.lib dwmapi.lib version.lib || exit /b 1
cl /nologo /std:c++20 /utf-8 /EHsc /O2 /W4 /MT /DUNICODE /D_UNICODE /DNOMINMAX /guard:cf /I out prototype\overlay.cpp /Fo:out\overlay.obj /Fe:out\nova-overlay.exe /link /SUBSYSTEM:WINDOWS /guard:cf /CETCOMPAT ws2_32.lib bcrypt.lib crypt32.lib windowsapp.lib d3d11.lib dxgi.lib d2d1.lib dwrite.lib user32.lib gdi32.lib shell32.lib ole32.lib dwmapi.lib || exit /b 1
