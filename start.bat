@echo off
setlocal

echo Starting open-x in WSL...
wsl.exe -e bash -lc "cd /home/carlos/projetos/open-x-cli ^&^& ./start.sh %*"

if errorlevel 1 (
  echo.
  echo open-x could not be started. Review the error above.
  pause
  exit /b 1
)

echo.
echo open-x is ready. The managed browser runs headless in WSL.
pause
