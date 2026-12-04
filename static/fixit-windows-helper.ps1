# FixIt Windows Network Check and Guided Repair
# Runs local network checks, then offers a narrowly-scoped repair with consent.
# It does not upload data, change adapter settings, disable security, reset the
# network stack, delete files, or elevate itself.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

function Get-FixItNetworkReport {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    $adapters = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } | ForEach-Object {
        [pscustomobject]@{ Name = $_.Name; Status = $_.Status; LinkSpeed = $_.LinkSpeed }
    })
    $ipConfig = @(Get-NetIPConfiguration | Where-Object { $_.NetAdapter.Status -eq 'Up' })
    $hasGateway = [bool](@($ipConfig | Where-Object { $_.IPv4DefaultGateway }).Count)
    $hasDns = [bool](@($ipConfig | Where-Object { $_.DNSServer.ServerAddresses }).Count)
    $internet = [bool](Test-NetConnection -ComputerName '1.1.1.1' -Port 443 -InformationLevel Quiet)
    $dns = [bool](Resolve-DnsName -Name 'example.com' -Type A -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress })

    [pscustomobject]@{
        CheckedAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz')
        Windows = "$($os.Caption) (version $($os.Version), build $($os.BuildNumber))"
        ActivePhysicalAdapters = if ($adapters.Count) { ($adapters | ForEach-Object { "$($_.Name): $($_.Status), $($_.LinkSpeed)" }) -join '; ' } else { 'No active physical adapter detected' }
        DefaultGatewayConfigured = $hasGateway
        DnsServerConfigured = $hasDns
        InternetTcpCheckToCloudflareDns = $internet
        ExampleDomainDnsLookup = $dns
    }
}

Write-Host ''
Write-Host 'FixIt Windows Network Check and Guided Repair' -ForegroundColor Cyan
Write-Host 'This checks Windows network status and DNS. It runs locally and sends nothing.'
Write-Host 'The report includes your Windows version and network adapter names; review it before sharing.'
Write-Host 'No repair runs unless you choose it and type Y to confirm.'
Write-Host ''

$report = Get-FixItNetworkReport
$report | Format-List

$runRepair = $false
$repairCommand = $null
if (-not $report.InternetTcpCheckToCloudflareDns) {
    Write-Host 'The network check could not reach 1.1.1.1 on TCP port 443.' -ForegroundColor Yellow
    Write-Host 'A DHCP lease refresh may help if this device has a stale network address. It can briefly interrupt this connection.'
    Write-Host 'If other devices are also offline, check the router or internet provider instead. Do not press the router reset button or disable your firewall.'
    $answer = Read-Host 'Would you like to try refreshing this device IP lease with ipconfig /renew? Type Y to proceed'
    if ($answer -match '^(y|yes)$') { $runRepair = $true; $repairCommand = 'renew' }
}
elseif (-not $report.ExampleDomainDnsLookup) {
    Write-Host 'Internet connectivity responded, but the DNS lookup did not.' -ForegroundColor Yellow
    Write-Host 'Flushing the DNS cache clears temporary name lookup entries. It does not remove saved networks.'
    $answer = Read-Host 'Would you like to flush the Windows DNS cache? Type Y to proceed'
    if ($answer -match '^(y|yes)$') { $runRepair = $true; $repairCommand = 'flush' }
}
else {
    Write-Host 'The basic internet and DNS checks responded. No network repair is indicated by these checks.' -ForegroundColor Green
    Write-Host 'If one app or website still fails, use its exact error message in FixIt search.'
}

if ($runRepair) {
    $ipconfig = Join-Path $env:SystemRoot 'System32\ipconfig.exe'
    if ($repairCommand -eq 'renew') {
        Write-Host 'Refreshing the IP lease. The connection may pause briefly...' -ForegroundColor Cyan
        & $ipconfig /renew
    }
    elseif ($repairCommand -eq 'flush') {
        Write-Host 'Flushing the DNS cache...' -ForegroundColor Cyan
        & $ipconfig /flushdns
    }
    Write-Host ''
    Write-Host 'Checking again...' -ForegroundColor Cyan
    $report = Get-FixItNetworkReport
    $report | Format-List
    if ($report.InternetTcpCheckToCloudflareDns -and $report.ExampleDomainDnsLookup) {
        Write-Host 'The checks now pass. Retry the app or website that had the problem.' -ForegroundColor Green
    }
    else {
        Write-Host 'The issue remains or this check could not confirm a repair. No further changes were made.' -ForegroundColor Yellow
        Write-Host 'Use FixIt guided steps or share the reviewed report with your network administrator or internet provider.'
    }
}
elseif (-not $report.InternetTcpCheckToCloudflareDns -or -not $report.ExampleDomainDnsLookup) {
    Write-Host 'No changes made.'
}

Write-Host ''
$save = Read-Host 'Save this report to your Desktop so you can review or share it? Type Y to save'
if ($save -match '^(y|yes)$') {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $reportPath = Join-Path $desktop ("FixIt-Network-Report-{0}.txt" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $report | Format-List | Out-String | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "Report saved to: $reportPath" -ForegroundColor Green
    Write-Host 'Review it for identifying details before sharing.'
}
else {
    Write-Host 'Report not saved.'
}

Write-Host ''
Read-Host 'Press Enter to close'
