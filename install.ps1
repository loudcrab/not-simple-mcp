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
Write-Host "  Not Simple MCP v3.0 — Установщик (MCP + Skill + Extension)" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "Папка проекта : $RootDir"
Write-Host "Профиль юзера : $HomeDir"
Write-Host ""

# 1. Установка зависимостей, сборка и тесты MCP-сервера
Write-Host "[1/3] Установка зависимостей, сборка и проверка mcp-server..." -ForegroundColor Yellow
Push-Location $RootDir
try {
    Invoke-Npm --prefix mcp-server install
    # В архиве extension/ и mcp-server/dist уже собраны, а исходников для сборки и тестов нет
    if (Test-Path "extension-src") {
        Invoke-Npm install
        Invoke-Npm run build
        Invoke-Npm test
    }
} finally {
    Pop-Location
}

# 2. Установка глобального правила использования реального Chrome
Write-Host "`n[2/3] Установка глобального правила real-chrome-browser.md..." -ForegroundColor Yellow
$RulesDir = Join-Path $HomeDir ".gemini\config\rules"
New-Item -ItemType Directory -Force -Path $RulesDir | Out-Null
$RuleContent = @"
# Работа с браузером (Always Use User's Real Chrome)

- При любой задаче, связанной с браузером (сёрч в интернете, открыть URL, протестировать страницу, прокликать флоу, проверить DOM/консоль/сеть, сделать скриншоты или GIF/WebM) — **всегда используй реальный Google Chrome пользователя** через расширение **Not Simple MCP** (`not-simple-mcp` MCP или скилл `not-simple-mcp` / мост `http://127.0.0.1:18991`).
- Никогда не запускай отдельный инстанс Chrome с временным `--user-data-dir` и не используй сторонние headless-браузеры вместо живого Chrome пользователя.
"@
Write-Utf8 (Join-Path $RulesDir "real-chrome-browser.md") $RuleContent

# 3. MCP-сервер и скилл для всех найденных агентов
Write-Host "[3/3] Настройка агентов..." -ForegroundColor Yellow
node $McpEntry setup
if ($LASTEXITCODE -ne 0) {
    Write-Host "`nУстановка не закончена: что исправить, написано выше в строках с ✖. Файл, который не удалось разобрать, не изменён." -ForegroundColor Red
    Write-Host "Потом выполните: node `"$McpEntry`" setup" -ForegroundColor Red
    exit 1
}

try {
    Set-Clipboard -Value $ExtensionDir
    $clipMsg = "(Путь к extension уже скопирован в буфер обмена — просто нажмите Ctrl+V!)"
} catch {
    $clipMsg = ""
}

Write-Host "`n==============================================================" -ForegroundColor Green
Write-Host "  ✅ УСТАНОВКА NOT SIMPLE MCP v3.0 ЗАВЕРШЕНА!" -ForegroundColor Green
Write-Host "==============================================================" -ForegroundColor Green
Write-Host "Что сделать в Google Chrome:" -ForegroundColor White
Write-Host "1. Откройте chrome://extensions/"
Write-Host "2. Включите 'Режим разработчика' (Developer mode)"
Write-Host "3. Нажмите 'Загрузить распакованное расширение' (Load unpacked) и выберите:"
Write-Host "   $ExtensionDir" -ForegroundColor Cyan
if ($clipMsg) { Write-Host "   $clipMsg" -ForegroundColor DarkGray }
Write-Host "4. В карточке расширения (Подробнее / Details) включите 'Allow User Scripts' для работы пользовательских скриптов."
Write-Host "5. Откройте попап Not Simple MCP, скопируйте запрос и отправьте его своему агенту: он свяжет расширение с хабом."
Write-Host ""
