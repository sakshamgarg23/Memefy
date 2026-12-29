$ErrorActionPreference = 'Stop'
$stateDir = Join-Path (Split-Path $PSScriptRoot -Parent) '.memeify-data'
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
$lastCheckPath = Join-Path $stateDir 'r2-allowance-last-check.json'
$deliveryPath = Join-Path $stateDir 'r2-allowance-notifications.json'
$now = [datetime]::UtcNow
$recent = @()
if (Test-Path -LiteralPath $deliveryPath) {
    $savedDeliveries = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $deliveryPath -Raw)
    $recent = @($savedDeliveries | Where-Object { $_.at -is [string] -and ([datetime] $_.at).ToUniversalTime() -ge $now.AddHours(-24) })
}

$messages = @()
try {
    $checkScript = Join-Path $PSScriptRoot 'check-r2-allowance.ps1'
    try {
        $result = & $checkScript | ConvertFrom-Json
    } catch {
        Start-Sleep -Seconds 5
        $result = & $checkScript | ConvertFrom-Json
    }
    $result | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $lastCheckPath -Encoding UTF8
    foreach ($alert in $result.alerts) {
        $key = $result.month + ':' + $alert.metric + ':' + $alert.severity
        $check = $result.checks | Where-Object metric -eq $alert.metric | Select-Object -First 1
        if ($alert.metric -eq 'Infrequent Access storage') {
            $detail = 'Infrequent Access storage is in use and has separate pricing.'
        } elseif ($check.unit -eq 'bytes') {
            $detail = '{0:N2} GB stored out of the 10 GB planning limit. Seven-day projection: {1:N2} GB.' -f ($check.used / 1e9), ($check.projected / 1e9)
        } else {
            $detail = '{0:N0} total requests this month. Month-end estimate: {1:N0}. The early-warning allowance is 1 million combined requests.' -f $check.used, $check.projected
        }
        $messages += [pscustomobject] @{ key = $key; text = $alert.severity.ToUpperInvariant() + [Environment]::NewLine + $detail }
    }
} catch {
    [pscustomobject] @{ checkedAt = $now.ToString('o'); failure = $_.Exception.Message } |
        ConvertTo-Json -Compress | Set-Content -LiteralPath $lastCheckPath -Encoding UTF8
    $messages += [pscustomobject] @{ key = 'check-failure'; text = 'R2 usage could not be checked. Confirm the Cloudflare CLI sign-in and internet connection.' }
}

$emailAlerts = @($messages | Where-Object { $recent.key -notcontains ('email:' + $_.key) })
$desktopAlerts = @($messages | Where-Object { $recent.key -notcontains $_.key })
if ($emailAlerts.Count) {
    $repo = Split-Path $PSScriptRoot -Parent
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (!$node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
    try {
        $payload = @{ text = ($emailAlerts.text -join "`n`n") } | ConvertTo-Json -Compress
        $payload | & $node "--env-file=$(Join-Path $repo '.env')" (Join-Path $PSScriptRoot 'send-r2-usage-alert.mjs')
        if ($LASTEXITCODE -ne 0) { throw 'Brevo rejected the usage notification.' }
        foreach ($alert in $emailAlerts) {
            $recent += [pscustomobject] @{ key = 'email:' + $alert.key; at = $now.ToString('o') }
        }
    } catch {
        if ($recent.key -notcontains 'email-failure') {
            $desktopAlerts += [pscustomobject] @{ key = 'email-failure'; text = 'The usage alert email could not be sent. The monitor will retry on its next check.' }
        }
    }
}

if ($desktopAlerts.Count) {
    $shell = New-Object -ComObject WScript.Shell
    [void] $shell.Popup(($desktopAlerts.text -join "`n`n"), 30, 'Memeify R2 usage', 48)
    foreach ($message in $desktopAlerts) {
        $recent += [pscustomobject] @{ key = $message.key; at = $now.ToString('o') }
    }
}
ConvertTo-Json -InputObject $recent -Compress | Set-Content -LiteralPath $deliveryPath -Encoding UTF8
