param([string]$SdkDirectory = "")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$version = "1.0.4443.33"
if (-not $SdkDirectory) {
    $work = Join-Path ([System.IO.Path]::GetTempPath()) "hack-code-webview2-$version"
    $SdkDirectory = Join-Path $work "sdk"
    if (-not (Test-Path (Join-Path $SdkDirectory "lib\net462\Microsoft.Web.WebView2.Core.dll"))) {
        New-Item -ItemType Directory -Force $work | Out-Null
        $archive = Join-Path $work "sdk.zip"
        Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $archive
        Expand-Archive $archive -DestinationPath $SdkDirectory -Force
    }
}
$lib = Join-Path $SdkDirectory "lib\net462"
$loader = Join-Path $SdkDirectory "runtimes\win-x64\native\WebView2Loader.dll"
$core = Join-Path $lib "Microsoft.Web.WebView2.Core.dll"
$forms = Join-Path $lib "Microsoft.Web.WebView2.WinForms.dll"
$compiler = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$output = Join-Path $root "downloads\HackCode-Windows.exe"
$icon = Join-Path $root "native\icons\hack-code.ico"
$manifest = Join-Path $root "native\windows\HackCode.manifest"
New-Item -ItemType Directory -Force (Split-Path -Parent $output) | Out-Null
& $compiler /nologo /target:winexe /platform:x64 "/out:$output" "/win32icon:$icon" "/win32manifest:$manifest" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$core" "/reference:$forms" "/resource:$core,Microsoft.Web.WebView2.Core.dll" "/resource:$forms,Microsoft.Web.WebView2.WinForms.dll" "/resource:$loader,WebView2Loader.dll" "/resource:$icon,HackCode.ico" (Join-Path $root "native\windows\HackCode.cs")
if ($LASTEXITCODE -ne 0) { throw "Windows build failed." }
Write-Output "Built $output"
