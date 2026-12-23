$ErrorActionPreference = "Stop"

$RootDir = $PSScriptRoot
$HomeDir = $env:USERPROFILE
$McpEntry = ($RootDir + "\mcp-server\dist\index.js") -replace "\\", "/"
$ExtensionDir = Join-Path $RootDir "extension"

# $ErrorActionPreference не останавливает скрипт на ошибках внешних программ
# npm.cmd, а не npm: npm.ps1 разбирает строку вызова и теряет аргументы внутри функции
function Invoke-Npm {
    npm.cmd @args
    if ($LASTEXITCODE -ne 0) { throw "npm $args завершился с кодом $LASTEXITCODE. Установка остановлена, настройки не изменены." }
}

# Set-Content -Encoding UTF8 в PowerShell 5.1 добавляет BOM
function Write-Utf8($Path, $Text) { [IO.File]::WriteAllText($Path, "$Text`n") }

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  Not Simple MCP v2.4 — Установщик (MCP + Skill + Extension)" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "Папка проекта : $RootDir"
Write-Host "Профиль юзера : $HomeDir"
Write-Host ""

# 1. Установка зависимостей, сборка и тесты MCP-сервера
Write-Host "[1/4] Установка зависимостей, сборка и проверка mcp-server..." -ForegroundColor Yellow
Push-Location $RootDir
try {
    Invoke-Npm --prefix mcp-server install
    if (Test-Path "extension-src") {
        Invoke-Npm run build
        Invoke-Npm test
    } else {
        # В архиве extension/ уже собрана, а исходников для сборки и тестов нет
        Invoke-Npm --prefix mcp-server run build
    }
} finally {
    Pop-Location
}

# 2. Установка глобального скилла not-simple-mcp
Write-Host "`n[2/4] Установка глобального скилла ~/.gemini/config/skills/not-simple-mcp..." -ForegroundColor Yellow
$TargetSkillDir = Join-Path $HomeDir ".gemini\config\skills\not-simple-mcp"
$TargetScriptsDir = Join-Path $TargetSkillDir "scripts"
New-Item -ItemType Directory -Force -Path $TargetScriptsDir | Out-Null

Copy-Item (Join-Path $RootDir "skill\not-simple-mcp\SKILL.md") (Join-Path $TargetSkillDir "SKILL.md") -Force
Copy-Item (Join-Path $RootDir "skill\not-simple-mcp\scripts\nsm-cli.mjs") (Join-Path $TargetScriptsDir "nsm-cli.mjs") -Force

# [ordered]: иначе в PowerShell 7 порядок ключей меняется от запуска к запуску
$NsmConfig = [ordered]@{
    mcpServerEntry = $McpEntry
    extensionDir   = ($ExtensionDir -replace "\\", "/")
} | ConvertTo-Json -Depth 4
Write-Utf8 (Join-Path $TargetScriptsDir "nsm-config.json") $NsmConfig

# 3. Установка глобального правила использования реального Chrome
Write-Host "[3/4] Установка глобального правила real-chrome-browser.md..." -ForegroundColor Yellow
$RulesDir = Join-Path $HomeDir ".gemini\config\rules"
New-Item -ItemType Directory -Force -Path $RulesDir | Out-Null
$RuleContent = @"
# Работа с браузером (Always Use User's Real Chrome)

- При любой задаче, связанной с браузером (сёрч в интернете, открыть URL, протестировать страницу, прокликать флоу, проверить DOM/консоль/сеть, сделать скриншоты или GIF/WebM) — **всегда используй реальный Google Chrome пользователя** через расширение **Not Simple MCP** (`not-simple-mcp` MCP или скилл `not-simple-mcp` / мост `http://127.0.0.1:18991`).
- Никогда не запускай отдельный инстанс Chrome с временным `--user-data-dir` и не используй сторонние headless-браузеры вместо живого Chrome пользователя.
"@
Write-Utf8 (Join-Path $RulesDir "real-chrome-browser.md") $RuleContent

# 4. Регистрация MCP-сервера в mcp_config.json (без затирания существующих серверов)
Write-Host "[4/4] Регистрация MCP-сервера not-simple-mcp в конфигурациях..." -ForegroundColor Yellow
$McpTargets = @(
    (Join-Path $HomeDir ".gemini\config\mcp_config.json")
)
if (Test-Path (Join-Path $HomeDir ".cursor")) {
    $McpTargets += (Join-Path $HomeDir ".cursor\mcp.json")
}

node (Join-Path $RootDir "scripts\register-mcp.mjs") $McpEntry @McpTargets
if ($LASTEXITCODE -ne 0) {
    Write-Host "`nУстановка не закончена: исправьте указанный выше файл и запустите установщик ещё раз." -ForegroundColor Red
    exit 1
}

try {
    Set-Clipboard -Value $ExtensionDir
    $clipMsg = "(Путь к extension уже скопирован в буфер обмена — просто нажмите Ctrl+V!)"
} catch {
    $clipMsg = ""
}

Write-Host "`n==============================================================" -ForegroundColor Green
Write-Host "  ✅ УСТАНОВКА NOT SIMPLE MCP v2.4 ЗАВЕРШЕНА!" -ForegroundColor Green
Write-Host "==============================================================" -ForegroundColor Green
Write-Host "Что сделать в Google Chrome:" -ForegroundColor White
Write-Host "1. Откройте chrome://extensions/"
Write-Host "2. Включите 'Режим разработчика' (Developer mode)"
Write-Host "3. Нажмите 'Загрузить распакованное расширение' (Load unpacked) и выберите:"
Write-Host "   $ExtensionDir" -ForegroundColor Cyan
if ($clipMsg) { Write-Host "   $clipMsg" -ForegroundColor DarkGray }
Write-Host "4. В карточке расширения (Подробнее / Details) включите 'Allow User Scripts' для работы пользовательских скриптов."
Write-Host "5. Откройте попап Not Simple MCP и нажмите кнопку авто-привязки токена."
Write-Host ""
