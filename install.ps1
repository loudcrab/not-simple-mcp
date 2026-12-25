$ErrorActionPreference = "Stop"

$RootDir = $PSScriptRoot
$HomeDir = $env:USERPROFILE
$McpEntry = ($RootDir + "\mcp-server\dist\index.js") -replace "\\", "/"
$ExtensionDir = Join-Path $RootDir "extension"

$Built = $false

# $ErrorActionPreference does not stop the script when an external program fails.
# npm.cmd and not npm: npm.ps1 reads the line of the call and loses the arguments inside a function.
function Invoke-Npm {
    npm.cmd @args
    if ($LASTEXITCODE -ne 0) {
        $cmd = $args -join ' '
        if ($Built) {
            throw "npm $cmd ended with code $LASTEXITCODE. The installation has stopped: no agent settings were changed, but extension/ and mcp-server/dist/ already contain the new build."
        }
        if ($cmd -eq 'run build') {
            throw "npm $cmd ended with code $LASTEXITCODE. The installation has stopped: no agent settings were changed, but files in extension/ or mcp-server/dist/ may already have been updated."
        }
        throw "npm $cmd ended with code $LASTEXITCODE. The installation has stopped, no settings were changed."
    }
}

# Set-Content -Encoding UTF8 adds a BOM in PowerShell 5.1.
function Write-Utf8($Path, $Text) { [IO.File]::WriteAllText($Path, $Text) }

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  Not Simple MCP v3.0 — installer (MCP server, skill, extension)" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "Folder of the program: $RootDir"
Write-Host "Your user folder     : $HomeDir"
Write-Host ""

Write-Host "[1/3] Installing the dependencies of mcp-server, building and testing..." -ForegroundColor Yellow
Push-Location -LiteralPath $RootDir
try {
    Invoke-Npm --prefix mcp-server install
    # The bundle brings extension/ and mcp-server/dist ready, and has no sources to build or test.
    if (Test-Path "extension-src") {
        Invoke-Npm install
        Invoke-Npm run build
        $Built = $true
        Invoke-Npm run zip
        Invoke-Npm test
    }
} finally {
    Pop-Location
}

Write-Host "`n[2/3] The rule for Gemini to use your real Chrome..." -ForegroundColor Yellow
# setup takes this folder as a sign that Gemini is here, so it is never made for a computer without it.
if (Test-Path (Join-Path $HomeDir ".gemini")) {
    $RulePath = Join-Path $HomeDir ".gemini\config\rules\real-chrome-browser.md"
    $RuleContent = @"
# Browser work: always use the person's real Chrome

- For every task with a browser (search the web, open a URL, test a page, click through a flow, check the DOM, the console or the network, take screenshots, a GIF or a video) **use the real Google Chrome of the person** through the **Not Simple MCP** extension: the ``not-simple-mcp`` MCP server or the skill ``not-simple-mcp``.
- Never start another Chrome with a temporary profile or a browser without a window instead of it.

"@
    $Known = if (Test-Path $RulePath) { [IO.File]::ReadAllText($RulePath) } else { $null }
    if ($Known -cne $RuleContent) {
        if ($null -ne $Known) { Copy-Item $RulePath "$RulePath.$(Get-Date -Format yyyyMMddHHmmssfff).bak" }
        New-Item -ItemType Directory -Force -Path (Split-Path $RulePath) | Out-Null
        Write-Utf8 $RulePath $RuleContent
    }
    Write-Host "  $RulePath"
} else {
    Write-Host "  Gemini is not on this computer (there is no .gemini folder), nothing to write."
}

Write-Host "`n[3/3] Setting up the agents..." -ForegroundColor Yellow
node $McpEntry setup
if ($LASTEXITCODE -ne 0) {
    Write-Host "`nThe installation is not finished: the lines with ✖ above say what to repair. A file that could not be read was not changed." -ForegroundColor Red
    if ($Built) { Write-Host "extension/ and mcp-server/dist/ already contain the new build." -ForegroundColor Yellow }
    Write-Host "Then run: node `"$McpEntry`" setup" -ForegroundColor Red
    exit 1
}

try {
    Set-Clipboard -Value $ExtensionDir
    $clipMsg = "(The path is in the clipboard, just press Ctrl+V.)"
} catch {
    $clipMsg = ""
}

Write-Host "`n==============================================================" -ForegroundColor Green
Write-Host "  ✅ NOT SIMPLE MCP v3.0 IS INSTALLED" -ForegroundColor Green
Write-Host "==============================================================" -ForegroundColor Green
Write-Host "What to do in Google Chrome:" -ForegroundColor White
Write-Host "1. Open chrome://extensions/"
Write-Host "2. Turn on Developer mode."
Write-Host "3. Press Load unpacked and choose:"
Write-Host "   $ExtensionDir" -ForegroundColor Cyan
if ($clipMsg) { Write-Host "   $clipMsg" -ForegroundColor DarkGray }
Write-Host "4. Open Details on the card of the extension and turn on Allow User Scripts, or userscripts will not run."
Write-Host "5. Open the popup of Not Simple MCP, copy the prompt and send it to your agent: it pairs the extension with the hub."
Write-Host ""
