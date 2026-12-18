$ErrorActionPreference = 'Stop'
$demo = @{
    wiki = @{ type = 'projectWiki'; projectId = 'p'; id = 'w'; name = 'Devops.wiki' }
    paths = @{}
    children = @{}
    moves = 0
    posts = 0
    offline = $true
}

function az {
    if ($demo.offline) { throw 'Preview must not authenticate.' }
    $global:LASTEXITCODE = 0
    'mock'
}

function Invoke-RestMethod($Uri, $Method, $Body) {
    if ($demo.offline) { throw 'Preview must not access ADO.' }
    if ($Uri -notlike 'https://dev.azure.com/bardydx/*') { throw "Unexpected organization: $Uri" }
    if ($Uri -like '*/projects/Devops?*') { return @{ id = 'p'; name = 'Devops' } }
    if ($Method -eq 'POST' -and $Uri -like '*/w/pagemoves?*') {
        $move = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
        if ($move.path -ne $move.newPath -or $move.path -notmatch '^(/[^/]+)/\d\d\. [^/]+$') {
            throw "Unexpected move: $($move.path)"
        }
        $siblings = $demo.children[$Matches[1]]
        $siblings.Remove($move.path)
        $siblings.Insert($move.newOrder, $move.path)
        $demo.moves++
        return
    }
    if ($Method -eq 'POST') {
        $demo.posts++
        return $demo.wiki
    }
    if ($Method -eq 'GET' -and $Uri -like '*/w/pages?*') {
        if ($Uri -match 'path=([^&]+)&recursionLevel=oneLevel') {
            $siblings = $demo.children[[uri]::UnescapeDataString($Matches[1])]
            $nodes = foreach ($name in $siblings) {
                [pscustomobject]@{ path = $name; order = $siblings.IndexOf($name) }
            }
            return @{ subPages = $nodes }
        }
        return @{ path = '/'; subPages = @($demo.paths.Values) }
    }
    if ($Method -eq 'GET') {
        if ($demo.posts) { return @{ value = @($demo.wiki) } }
        return @{ value = @() }
    }
    if ($Method -ne 'PUT' -or $Uri -notmatch '/w/pages\?path=([^&]+)') { throw $Uri }
    $key = [uri]::UnescapeDataString($Matches[1])
    $parent = $key.Substring(0, $key.LastIndexOf('/'))
    if (($parent -and !$demo.paths[$parent]) -or $demo.paths[$key]) { throw "Unexpected write: $key" }
    $data = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
    if (!$data.content.Contains('http://127.0.0.1:8080/')) { throw "Missing portal: $key" }
    $demo.paths[$key] = @{ path = $key }
    if (!$demo.children.ContainsKey($parent)) { $demo.children[$parent] = [Collections.ArrayList]::new() }
    $demo.children[$parent].Insert(0, $key)
    return $demo.paths[$key]
}

$mvp = "$PSScriptRoot\..\scripts\New-WikiMvp.ps1"
$full = "$PSScriptRoot\..\scripts\New-WikiFull.ps1"
if ((& $mvp | Where-Object { $_ -match '^/DynamicWiki MVP/\d\d\. [^/]+$' }).Count -ne 9) { throw 'MVP sections' }
if ((& $full | Where-Object { $_ -match '^/DynamicWiki/\d\d\. [^/]+$' }).Count -ne 19) { throw 'Full sections' }
$demo.offline = $false
& $mvp -Apply -CreateWiki 6>$null
& $full -Apply -CreateWiki 6>$null
function Assert-Order($root, $count) {
    $numbers = foreach ($name in $demo.children[$root]) {
        if ($name -match '/(\d\d)\. ') { [int]$Matches[1] }
    }
    if (($numbers -join ',') -ne ((1..$count) -join ',')) { throw "Incorrect order: $numbers" }
}
Assert-Order '/DynamicWiki MVP' 9
Assert-Order '/DynamicWiki' 19
$demo.children['/DynamicWiki MVP'].Reverse()
& $mvp -Apply 6>$null
Assert-Order '/DynamicWiki MVP' 9
$before = $demo.moves
& $mvp -Apply 6>$null
if ($before -ne $demo.moves) { throw 'Already sorted sections were moved.' }
if ($demo.posts -ne 1 -or $demo.paths.Count -ne 334) { throw 'Unexpected Wiki or page count' }
