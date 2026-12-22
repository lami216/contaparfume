param(
  [Parameter(Mandatory=$true)][ValidateSet('standard','perfume')][string]$Edition,
  [Parameter(Mandatory=$true)][string]$PreviousSetupPath,
  [Parameter(Mandatory=$true)][string]$CandidateSetupPath,
  [Parameter(Mandatory=$true)][string]$EvidencePath
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Refusing installer test outside a disposable hosted Windows runner' }
$pkg = Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json
if ($Edition -eq 'standard') {
  $repo='lami216/offline-conta'; $baselineVersion='0.1.41'; $expectedVersion='0.1.42'; $priorHash='6BFFA55515EB8E3C41A403961551034635E232B944DD2F4B7DC7EE39165331D9'
  $profileName='الكرنه'; $exeName='الكرنه.exe'; $databaseName='alkarna.sqlite'; $guid=$null; $name='alkarna-desktop'; $appId='mr.alkarna.desktop'
} else {
  $repo='lami216/contaparfume'; $baselineVersion='0.1.43'; $expectedVersion='0.1.44'; $priorHash='E9DF6E7DC9E97A723CE51EFD89D1FB2E70C61ECF3903AF0F5ACD27B1F714DA19'
  $profileName='AlKarna-Perfume'; $exeName='AlKarnaPerfume.exe'; $databaseName='alkarna-perfume.sqlite'; $guid='f49df4d4-747b-4ed4-b7d4-3cb1635b6485'; $name='alkarna-perfume-desktop'; $appId='mr.alkarna.perfume.desktop'
}
if ($env:GITHUB_REPOSITORY -ne $repo -or $pkg.name -ne $name -or $pkg.version -ne $expectedVersion -or $pkg.build.appId -ne $appId) { throw 'Repository or expected release identity drifted' }
if ($guid -and $pkg.build.nsis.guid -ne $guid) { throw 'Perfume NSIS GUID changed' }
$previous=(Resolve-Path -LiteralPath $PreviousSetupPath).Path; $setup=(Resolve-Path -LiteralPath $CandidateSetupPath).Path
if ((Get-FileHash -LiteralPath $previous -Algorithm SHA256).Hash -ne $priorHash) { throw 'Wrong original installer bytes' }
$hashFile = "$previous.sha256"
if (!(Test-Path -LiteralPath $hashFile -PathType Leaf) -or ((Get-Content -LiteralPath $hashFile -Raw).Trim().Split(' ')[0].ToUpperInvariant()) -ne $priorHash) { throw 'Original artifact checksum manifest mismatch' }
$candidateHash=(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
if ($candidateHash -eq $priorHash -or (Get-Item -LiteralPath $setup).Length -le 1MB) { throw 'Candidate is unchanged or truncated' }
$programs = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs'))
$dataRoot = Join-Path $env:APPDATA $profileName
# The exact old 0.1.43 installer diagnostic (run 51178141142) observed
# Programs\AlKarnaPerfume, not package-name Programs\alkarna-perfume-desktop.
$defaultTarget = if($Edition -eq 'perfume'){Join-Path $programs 'AlKarnaPerfume'}else{Join-Path $programs $name}
$displayName = $pkg.build.productName
function Get-Registrations {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  # A genuinely fresh hosted runner may have no per-user uninstall registry root.
  # Before install this means zero registrations; after install exact count/version/GUID still required.
  if (-not (Test-Path -LiteralPath $key)) { return }
  @(Get-ChildItem -LiteralPath $key | Get-ItemProperty | Where-Object { $_.DisplayName -like "$displayName*" })
}
if ((Test-Path -LiteralPath $dataRoot) -or (Test-Path -LiteralPath $defaultTarget) -or @(Get-Registrations).Count -ne 0) { throw 'Expected fresh hosted Windows runner, no existing app/profile' }
[IO.Directory]::CreateDirectory($EvidencePath) | Out-Null
$evidence=(Resolve-Path -LiteralPath $EvidencePath).Path
function Get-PerfumeRegisteredTarget([object]$entry,[string]$expectedTarget) {
  # Exact observed prior registry identity: InstallLocation can be absent;
  # DisplayIcon is the installed EXE and UninstallString is the same directory.
  $icon=[regex]::Match(([string]$entry.DisplayIcon).Trim(),'^(?:"(?<path>[^"]+)"|(?<path>[^",]+)),0$')
  if(!$icon.Success){throw 'Perfume registration lacks exact executable DisplayIcon'}
  $registeredExe=[IO.Path]::GetFullPath($icon.Groups['path'].Value)
  if(![string]::Equals([IO.Path]::GetFileName($registeredExe),'AlKarnaPerfume.exe',[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registered executable name changed'}
  $target=[IO.Path]::GetDirectoryName($registeredExe)
  if(![string]::Equals($target,$expectedTarget,[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registration is outside exact observed prior default directory'}
  if($entry.InstallLocation){
    $declared=[IO.Path]::GetFullPath(([string]$entry.InstallLocation).Trim().Trim('"').TrimEnd('\'))
    if(![string]::Equals($declared,$target,[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registered InstallLocation disagrees with DisplayIcon'}
  }
  $uninstall=[regex]::Match(([string]$entry.UninstallString).Trim(),'^"(?<path>[^"]+)"\s+/currentuser(?:\s.*)?$',[Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if(!$uninstall.Success){throw 'Perfume registry lacks per-user UninstallString'}
  $uninstaller=[IO.Path]::GetFullPath($uninstall.Groups['path'].Value)
  if(![string]::Equals([IO.Path]::GetDirectoryName($uninstaller),$target,[StringComparison]::OrdinalIgnoreCase) -or ![string]::Equals([IO.Path]::GetFileName($uninstaller),'Uninstall AlKarnaPerfume.exe',[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registration uninstaller path disagrees with DisplayIcon'}
  return $target
}
# Old Perfume CI artifact 17447210205 contained exactly these unused build
# fallback files. Diagnostic #582 proved their bytes did not change when
# the actual installed old runtime created and seeded the separate profile DB.
# This precise exception applies ONLY to that immutable old setup + EXE.
# Candidate installations must contain no generated fallback path at any depth.
function Assert-OldPerfumeEmbeddedDevelopmentState([string]$target) {
  $embedded=Join-Path $target 'resources\alkarna-runtime\.dev-data'
  if(!(Test-Path -LiteralPath $embedded -PathType Container)){throw 'Exact historical embedded fallback directory missing'}
  $items=@(Get-ChildItem -LiteralPath $embedded -Recurse -Force)
  if(@($items|Where-Object {($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0}).Count -ne 0){throw 'Unexpected old development reparse point'}
  $expected=@('config','config/session-secret','data','data/alkarna.sqlite')
  $actual=@($items|ForEach-Object {[IO.Path]::GetRelativePath($embedded,$_.FullName).Replace('\','/')} | Sort-Object)
  if($actual.Count -ne $expected.Count -or @(Compare-Object $expected $actual -CaseSensitive).Count -ne 0){throw 'Exact historical embedded directory membership changed'}
  foreach($d in @('config','data')){if(!(Test-Path -LiteralPath (Join-Path $embedded $d) -PathType Container)){throw 'Historical embedded directory type changed'}}
  foreach($item in @(@{path='config/session-secret';size=64;sha='7A8811AEA36285EFF96C62599D97E5D442DEC14C3AA4701C717C860CFD2368D6'},@{path='data/alkarna.sqlite';size=389120;sha='09C9E6F0BA78480831521EC6BED10E8CAB9EF3EFB40F7300669A3EFE970ED932'})){
    $file=Join-Path $embedded $item.path
    if(!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -ne $item.size -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $item.sha){throw 'Historical embedded build fallback bytes changed'}
  }
}
function Assert-NoInstalledDevelopmentState([string]$target) {
  $runtime=Join-Path $target 'resources\alkarna-runtime'
  if(@(Get-ChildItem -LiteralPath $runtime -Recurse -Force | Where-Object {$_.Name -ieq '.dev-data'}).Count -ne 0){throw 'Development state packaged in candidate installer'}
}
function Install-App([string]$file, [string]$version) {
  $job=Start-Process -FilePath $file -ArgumentList '/S','/currentuser' -WindowStyle Hidden -Wait -PassThru
  if($job.ExitCode -ne 0){throw "Installer returned $($job.ExitCode)"}
  $entries=@(Get-Registrations)
  if($entries.Count -ne 1 -or $entries[0].DisplayVersion -ne $version){throw "Expected exactly one uninstall entry for $version"}
  $entry=$entries[0]
  if($Edition -eq 'perfume'){
    $target=Get-PerfumeRegisteredTarget $entry $defaultTarget
  }else{
    $installLocation=if($entry.InstallLocation){$entry.InstallLocation}else{$defaultTarget}
    $target=[IO.Path]::GetFullPath($installLocation.TrimEnd('\'))
  }
  if(!$target.StartsWith($programs.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Installer resolved outside per-user Programs'}
  $exe=Join-Path $target $exeName
  $info=(Get-Item -LiteralPath $exe).VersionInfo
  if($info.ProductVersion -ne $version -and $info.FileVersion -ne $version){throw "Executable version mismatch ($version)"}
  if($info.ProductName -ne $displayName){throw 'Executable product branding changed'}
  if($Edition -eq 'perfume' -and $version -eq $baselineVersion -and (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne 'D2A98B5FCF45EE62444EA9F5298A4C23720FE368133FAC9E073F48C42877EE84'){throw 'Exact old installed Perfume executable hash changed from baseline diagnostic'}
  if($guid -and $entry.PSChildName.Trim([char[]]'{}').ToLowerInvariant() -ne $guid){throw 'Perfume uninstall registration GUID changed'}
  foreach($required in @('resources\app.asar','resources\alkarna-runtime\server.js')){if(!(Test-Path -LiteralPath (Join-Path $target $required) -PathType Leaf)){throw "Missing installed $required"}}
  if(@(Get-ChildItem -LiteralPath $target -File -Filter 'Uninstall*.exe').Count -ne 1){throw 'Missing or duplicate uninstaller'}
  if($Edition -eq 'perfume' -and $version -eq $baselineVersion){Assert-OldPerfumeEmbeddedDevelopmentState $target}else{Assert-NoInstalledDevelopmentState $target}
  return [pscustomobject]@{Key=$entry.PSChildName;Target=$target}
}
$old=Install-App $previous $baselineVersion
$businessProof=Join-Path $evidence 'prior-installed-synthetic-business.json'
node scripts/installer-upgrade-profile.mjs seed $Edition $old.Target $dataRoot $businessProof
if($LASTEXITCODE -ne 0){throw 'Previous exact installed runtime/SQLite seed failed'}
if($Edition -eq 'perfume'){Assert-OldPerfumeEmbeddedDevelopmentState $old.Target; Write-Host 'Exact immutable old embedded fallback bytes unchanged after native profile seed'}
$database=Join-Path $dataRoot "data\$databaseName"
# Real SQLite above; license/identity/print file bytes below are explicitly synthetic
# file-preservation markers, not signed licenses or proof of live activation validity.
$markerId=[Guid]::NewGuid().ToString()
$markers=@('config\license.alkarna-license','config\install-v7.bin','printing-settings.json')
foreach($relative in $markers){$file=Join-Path $dataRoot $relative; if(Test-Path -LiteralPath $file){throw "Unexpected marker collision $relative"};[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null; [IO.File]::WriteAllText($file,$markerId,[Text.UTF8Encoding]::new($false))}
$passes=@()
foreach($pass in 1,2){
  $before=(Get-FileHash -LiteralPath $database -Algorithm SHA256).Hash
  $next=Install-App $setup $expectedVersion
  if($next.Key -ne $old.Key -or $next.Target -ne $old.Target){throw 'Application moved or Windows uninstall identity changed'}
  if((Get-FileHash -LiteralPath $database -Algorithm SHA256).Hash -ne $before){throw 'Installer altered prior SQLite bytes before app launch'}
  foreach($relative in $markers){if([IO.File]::ReadAllText((Join-Path $dataRoot $relative)) -ne $markerId){throw "Installer modified $relative"}}
  node scripts/installer-upgrade-profile.mjs verify $Edition $next.Target $dataRoot $businessProof
  if($LASTEXITCODE -ne 0){throw 'Updated installed runtime/SQLite preservation failed'}
  Assert-NoInstalledDevelopmentState $next.Target
  Write-Host 'Actual installed candidate runtime contains no .dev-data before or after profile startup'
  foreach($relative in $markers){if([IO.File]::ReadAllText((Join-Path $dataRoot $relative)) -ne $markerId){throw "Runtime modified file marker $relative"}}
  $passes+=@{pass=$pass;passed=$true;installerPreservedExactDatabaseBytes=$true;installedSqliteOpenedAndCompared=$true;stableUninstallIdentity=$true;syntheticProfileMarkersPreserved=$true}
  Write-Host "In-place $baselineVersion to $expectedVersion pass $pass verified: real installed SQLite + matching Windows registration."
}
@{schema='alkarna-windows-installer-upgrade-v1';edition=$Edition;sourceHead=$env:GITHUB_SHA;runId=$env:GITHUB_RUN_ID;oldVersion=$baselineVersion;newVersion=$expectedVersion;originalInstallerSha256=$priorHash;candidateInstallerSha256=$candidateHash;passes=$passes;passed=$true;licenseMarkerOnly=$true} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $evidence 'result.json') -Encoding utf8
