@echo off
setlocal
set CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" (
    echo ERROR: csc.exe not found at %CSC%
    exit /b 1
)

set SCRIPT=%~dp0VI-Launcher.ps1
set ICON=%~dp0icon.ico
set ICONARG=
if exist "%ICON%" set ICONARG=/win32icon:"%ICON%"

echo Building VI PC.exe...
"%CSC%" /nologo /target:exe /out:"%~dp0VI PC.exe" %ICONARG% "%~dp0wrapper.cs" /define:PRESET_PC /define:QUICK
if errorlevel 1 exit /b 1

echo Building VI Ally.exe...
"%CSC%" /nologo /target:exe /out:"%~dp0VI Ally.exe" %ICONARG% "%~dp0wrapper.cs" /define:PRESET_ALLY /define:QUICK
if errorlevel 1 exit /b 1

echo Building VI Launcher.exe...
"%CSC%" /nologo /target:exe /out:"%~dp0VI Launcher.exe" %ICONARG% "%~dp0wrapper.cs" /define:WINDOWED
if errorlevel 1 exit /b 1

echo Building VI Pull Save.exe...
"%CSC%" /nologo /target:exe /out:"%~dp0VI Pull Save.exe" %ICONARG% "%~dp0wrapper.cs" /define:PULL
if errorlevel 1 exit /b 1

echo All exes built successfully.
endlocal