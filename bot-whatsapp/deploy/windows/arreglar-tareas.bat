@echo off
rem Ejecutar UNA VEZ como administrador (boton derecho > Ejecutar como administrador).
rem Arregla las tareas «VM Cliente» y «VM Empresa»: Windows las creaba con un limite de 72 HORAS (a los 3 dias las paraba y no volvian a arrancar hasta reiniciar el
rem ordenador) y con «no iniciar con bateria». Aqui se quita el limite (sin limite de tiempo), se permite iniciar con bateria y, si se cae, Windows lo vuelve a arrancar.
rem No toca datos, claves ni configuracion.
powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach ($n in 'VM Cliente','VM Empresa') { $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue; if (-not $t) { Write-Host ('No existe la tarea ' + $n); continue }; $t.Settings.ExecutionTimeLimit = 'PT0S'; $t.Settings.DisallowStartIfOnBatteries = $false; $t.Settings.StopIfGoingOnBatteries = $false; $t.Settings.RestartCount = 999; $t.Settings.RestartInterval = 'PT1M'; Set-ScheduledTask -InputObject $t | Out-Null; $v = (Get-ScheduledTask -TaskName $n).Settings; Write-Host ($n + ': limite de tiempo = ' + $v.ExecutionTimeLimit + ' (PT0S = sin limite) · con bateria = ' + (-not $v.DisallowStartIfOnBatteries)) }"
echo.
echo Hecho. Comprueba con:  schtasks /Query /TN "VM Cliente" /V /FO LIST   (debe decir 0 horas / sin limite)
