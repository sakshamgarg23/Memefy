$ErrorActionPreference = 'Stop'

function Read-CloudflareJson([scriptblock] $Command, [string] $Metric) {
    $ErrorActionPreference = 'Continue'
    $output = & $Command 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Cloudflare could not read $Metric. Check the CLI sign-in and account access."
    }
    $json = ($output | Where-Object { $_ -is [string] }) -join [Environment]::NewLine
    return ConvertFrom-Json -InputObject $json -ErrorAction Stop
}

function Measure-R2Bytes($StorageClass) {
    $total = [decimal] 0
    foreach ($group in @($StorageClass.uploaded, $StorageClass.published)) {
        if ($null -eq $group.payloadSize -or $null -eq $group.metadataSize) {
            throw 'Cloudflare returned incomplete R2 storage metrics.'
        }
        $total += [decimal] $group.payloadSize + [decimal] $group.metadataSize
    }
    return $total
}

function Find-CloudflareAnalyticsCli {
    $cache = Join-Path $env:LOCALAPPDATA 'npm-cache/_npx'
    foreach ($directory in Get-ChildItem -LiteralPath $cache -Directory -ErrorAction SilentlyContinue) {
        $manifest = Join-Path $directory.FullName 'node_modules/cf/package.json'
        $cli = Join-Path $directory.FullName 'node_modules/cf/bin/cf'
        $runtime = Join-Path $directory.FullName 'node_modules/node/bin/node.exe'
        if ((Test-Path -LiteralPath $manifest -PathType Leaf) -and (Test-Path -LiteralPath $cli -PathType Leaf) -and
            (Test-Path -LiteralPath $runtime -PathType Leaf)) {
            $package = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
            if ($package.name -eq 'cf' -and $package.version -eq '1.4.0') {
                return @{ runtime = $runtime; cli = $cli }
            }
        }
    }
    throw 'Cloudflare CLI 1.4.0 and its compatible Node runtime are missing from the local npm cache.'
}

$now = [datetime]::UtcNow
$monthStart = [datetime]::new($now.Year, $now.Month, 1, 0, 0, 0, [DateTimeKind]::Utc)
$monthEnd = $monthStart.AddMonths(1)
$month = $monthStart.ToString('yyyy-MM')
$from = $monthStart.ToString('yyyy-MM-ddTHH:mm:ssZ')
$until = $now.ToString('yyyy-MM-ddTHH:mm:ssZ')

$analytics = Find-CloudflareAnalyticsCli
$storage = Read-CloudflareJson { & $analytics.runtime $analytics.cli r2 buckets metrics list } 'R2 storage'
$storageBytes = Measure-R2Bytes $storage.standard
$infrequentBytes = Measure-R2Bytes $storage.infrequentAccess
$usage = Read-CloudflareJson {
    & $analytics.runtime $analytics.cli sql query 'SELECT COUNT(*) AS operations FROM events.r2CombinedOperations' --time-since $from --time-until $until
} 'R2 request analytics'
if ($usage.rows -ne 1 -or $null -eq $usage.data[0].operations) {
    throw 'Cloudflare returned incomplete R2 request analytics.'
}
$requests = [decimal] $usage.data[0].operations

$stateDir = Join-Path (Split-Path $PSScriptRoot -Parent) '.memeify-data'
$historyPath = Join-Path $stateDir 'r2-allowance-history.json'
$samples = @()
if (Test-Path -LiteralPath $historyPath) {
    $savedSamples = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $historyPath -Raw)
    $samples = @($savedSamples | Where-Object { $_.at -is [string] })
}
$samples = @($samples | Where-Object { ([datetime] $_.at).ToUniversalTime() -ge $now.AddDays(-7) })
$older = $samples | Where-Object { ([datetime] $_.at).ToUniversalTime() -le $now.AddHours(-20) } | Select-Object -Last 1
$projectedStorage = $storageBytes
$projectedRequests = $requests
if ($older) {
    $days = ($now - ([datetime] $older.at).ToUniversalTime()).TotalDays
    $projectedStorage += [math]::Max(0, ($storageBytes - [decimal] $older.storageBytes) / $days) * 7
    if ($older.month -eq $month) {
        $projectedRequests += [math]::Max(0, ($requests - [decimal] $older.requests) / $days) * ($monthEnd - $now).TotalDays
    }
}

# The operations dataset combines reads and writes. Use the lower Class A
# allowance for a conservative warning without estimating the request mix.
$checks = @(
    [pscustomobject] @{ metric = 'Standard storage'; used = $storageBytes; projected = $projectedStorage; allowance = 10000000000; unit = 'bytes'; forecastWindow = 'next 7 days' }
    [pscustomobject] @{ metric = 'Combined R2 requests'; used = $requests; projected = $projectedRequests; allowance = 1000000; unit = 'requests'; forecastWindow = 'UTC month end' }
)
$alerts = @(
    foreach ($check in $checks) {
        $severity = if ($check.used -ge $check.allowance * .90) { 'urgent' }
            elseif ($check.used -ge $check.allowance * .70) { 'warning' }
            elseif ($check.projected -ge $check.allowance) { 'forecast' }
        if ($severity) {
            [pscustomobject] @{ metric = $check.metric; severity = $severity }
        }
    }
    if ($infrequentBytes -gt 0) {
        [pscustomobject] @{ metric = 'Infrequent Access storage'; severity = 'warning' }
    }
)
$sample = [pscustomobject] @{ at = $now.ToString('o'); month = $month; storageBytes = $storageBytes; requests = $requests }
$samples += $sample
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
$tempPath = Join-Path $stateDir ('r2-allowance-' + [guid]::NewGuid().ToString('N') + '.tmp')
try {
    ConvertTo-Json -InputObject $samples -Compress | Set-Content -LiteralPath $tempPath -Encoding UTF8
    Move-Item -LiteralPath $tempPath -Destination $historyPath -Force
} finally {
    if (Test-Path -LiteralPath $tempPath) { Remove-Item -LiteralPath $tempPath -Force }
}

[pscustomobject] @{ checkedAt = $sample.at; month = $month; checks = $checks; infrequentBytes = $infrequentBytes; alerts = $alerts } |
    ConvertTo-Json -Depth 5 -Compress
