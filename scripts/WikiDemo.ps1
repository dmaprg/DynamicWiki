param(
    [ValidateSet('FULL','MVP')][string]$Layout,
    [string]$Organization = 'bardydx',
    [string]$Project,
    [string]$PortalUrl,
    [switch]$Apply,
    [switch]$CreateWiki
)

$ErrorActionPreference = 'Stop'
$portal = [uri]$PortalUrl
if (!$portal.IsAbsoluteUri -or $portal.UserInfo -or $portal.Query -or $portal.Fragment -or
    ($portal.Scheme -ne 'https' -and !($portal.IsLoopback -and $portal.Scheme -eq 'http'))) {
    throw 'Use an HTTPS or local HTTP portal URL without credentials, query or fragment.'
}

function Read-Outline {
    $lines = Get-Content -Encoding UTF8 "$PSScriptRoot\..\docs\STATIC-WIKI-$Layout.md"
    $start = [array]::IndexOf($lines, '```text')
    $end = [array]::IndexOf($lines, '```')
    if ($start -lt 0 -or $end -le $start + 2) { throw 'Missing Markdown tree.' }
    $parents = @()
    $seen = @{}
    foreach ($line in $lines[($start+1)..($end-1)]) {
        if ($line -match '^[ \u2502]*$') { continue }
        # Four columns per level; escaped box characters also work in Windows PowerShell 5.1.
        if ($line -notmatch '^((?:[ \u2502]   )*(?:[\u251c\u2514]\u2500\u2500 )?)(.+)$') {
            throw "Invalid tree line: $line"
        }
        $depth = $Matches[1].Length / 4
        $label = $Matches[2]
        $title = $label -replace '^\p{Cs}{2} ', '' -replace '/', '-' -replace '[\[\]]', ''
        if ($depth -gt $parents.Count -or ($depth -eq 0 -and $parents.Count) -or
            $title -notmatch '^[A-Za-z0-9][A-Za-z0-9 .-]*[A-Za-z0-9]$') {
            throw "Invalid tree entry: $line"
        }
        $parents = @($parents | Select-Object -First $depth) + $title
        $path = '/' + ($parents -join '/')
        if ($seen.ContainsKey($path)) { throw "Duplicate page: $path" }
        $seen[$path] = $true
        [pscustomobject]@{ Path = $path; Content = "# $label`n`n[Open DynamicWiki Web App](<$($portal.AbsoluteUri)>)" }
    }
}

$pages = @(Read-Outline)
if (!$Apply) {
    $pages.Path
    "Preview: $($pages.Count) pages in $Organization/$Project. Portal: $portal. No Azure requests."
    return
}
if ($Organization -notmatch '^[a-z0-9][a-z0-9-]*$' -or [string]::IsNullOrWhiteSpace($Project)) {
    throw 'Supply -Organization with the organization name (not URL) and a nonempty project.'
}

$token = az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --query accessToken -o tsv
if ($LASTEXITCODE -ne 0 -or !$token) { throw 'Azure CLI sign-in required.' }
function Invoke-WikiApi($method, $route, $payload) {
    $request = @{
        Uri = "https://dev.azure.com/$Organization/$route"
        Method = $method
        Headers = @{ Authorization = "Bearer $token"; Accept = 'application/json' }
        MaximumRedirection = 0
        TimeoutSec = 60
    }
    if ($payload) {
        $request.ContentType = 'application/json; charset=utf-8'
        $request.Body = [Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress))
    }
    Invoke-RestMethod @request
}

$projectInfo = Invoke-WikiApi GET "_apis/projects/$([uri]::EscapeDataString($Project))?api-version=7.1"
if (!$projectInfo.id) { throw "Cannot resolve project $Project." }
$wikiRoute = "$($projectInfo.id)/_apis/wiki/wikis"
$result = Invoke-WikiApi GET "${wikiRoute}?api-version=7.1"
if ($null -eq $result.value) { throw 'Missing Wiki list.' }
$wiki = $result.value | Where-Object { $_.type -eq 'projectWiki' }
$existing = @{}
function Record-Paths($node) {
    if (!$node.path) { throw 'Invalid Wiki page response.' }
    $existing[$node.path] = $true
    foreach ($child in $node.subPages) { Record-Paths $child }
}
if (!$wiki) {
    if (!$CreateWiki) { throw 'No project Wiki. Add -CreateWiki to provision it.' }
    $wiki = Invoke-WikiApi POST '_apis/wiki/wikis?api-version=7.1' @{
        type = 'projectWiki'; name = "$($projectInfo.name).wiki"; projectId = $projectInfo.id
    }
} else {
    $tree = Invoke-WikiApi GET "$wikiRoute/$($wiki.id)/pages?path=%2F&recursionLevel=full&api-version=7.1"
    Record-Paths $tree
}
if (!$wiki.id -or $wiki.projectId -ne $projectInfo.id) { throw 'Unexpected Wiki target.' }
$created = 0
foreach ($page in $pages) {
    if ($existing.ContainsKey($page.Path)) { continue }
    Write-Host "Creating $($page.Path)"
    $path = [uri]::EscapeDataString($page.Path)
    # No If-Match version: create only, never edit a page created concurrently.
    $newPage = Invoke-WikiApi PUT "$wikiRoute/$($wiki.id)/pages?path=$path&api-version=7.1" @{
        content = $page.Content
    }
    if (!$newPage.path) { throw "Unconfirmed creation: $($page.Path)" }
    $created++
}

$root = $pages[0].Path
$sections = @($pages.Path | Where-Object { $_ -match '^/[^/]+/\d{2}\. [^/]+$' } | Sort-Object)
$wikiApi = "$wikiRoute/$($wiki.id)"
function Get-Sections {
    $parent = Invoke-WikiApi GET "$wikiApi/pages?path=$([uri]::EscapeDataString($root))&recursionLevel=oneLevel&api-version=7.1"
    $items = @($parent.subPages | Where-Object { $sections -contains $_.path } | Sort-Object { [int]$_.order })
    if ($items.Count -ne $sections.Count -or $null -in $items.order) {
        throw "Cannot verify section order under $root."
    }
    $items
}

# ADO can prepend new pages. Move only numbered siblings, keeping their paths and content.
$ordered = @(Get-Sections)
$moves = 0
for ($i = 0; $i -lt $sections.Count; $i++) {
    if ($ordered[$i].path -eq $sections[$i]) { continue }
    $section = $sections[$i]
    $null = Invoke-WikiApi POST "$wikiApi/pagemoves?api-version=7.1" @{
        path = $section; newPath = $section; newOrder = $ordered[$i].order
    }
    $moves++
    $ordered = @(Get-Sections)
    if ($ordered[$i].path -ne $section) { throw "ADO did not move $section to the requested position." }
}
if (($ordered.path -join "`n") -ne ($sections -join "`n")) { throw "Unexpected section order under $root." }
"$Project / $($wiki.name): created $created, skipped $($pages.Count - $created) existing pages, reordered $moves sections."
