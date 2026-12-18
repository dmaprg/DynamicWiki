param(
    [string]$Organization = 'bardydx',
    [string]$Project = 'Devops',
    [string]$PortalUrl = 'http://127.0.0.1:8080/',
    [switch]$Apply,
    [switch]$CreateWiki
)

& "$PSScriptRoot\WikiDemo.ps1" -Layout FULL -Organization $Organization -Project $Project `
    -PortalUrl $PortalUrl -Apply:$Apply -CreateWiki:$CreateWiki
