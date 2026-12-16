# 바탕화면에 "항공권 수집 시작 / 정지" 단추를 만든다. 프로젝트 폴더를 옮겼으면 다시 실행한다.
#   npm run desktop-buttons
Add-Type -AssemblyName System.Drawing
$bin = $PSScriptRoot
$root = Split-Path $bin
$node = (Get-Command node).Source
$desktop = [Environment]::GetFolderPath('Desktop')

# 동그라미 안에 세모(시작) / 네모(정지). PNG 한 장을 ICO 껍데기에 넣는다.
function New-ButtonIcon($path, $color, $shape) {
  $bmp = New-Object Drawing.Bitmap 256, 256
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($color))), 8, 8, 240, 240)
  if ($shape -eq 'play') {
    $g.FillPolygon([Drawing.Brushes]::White, [Drawing.Point[]]@((New-Object Drawing.Point 98, 70), (New-Object Drawing.Point 98, 186), (New-Object Drawing.Point 194, 128)))
  } else { $g.FillRectangle([Drawing.Brushes]::White, 80, 80, 96, 96) }
  $g.Dispose()
  $ms = New-Object IO.MemoryStream
  $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
  $png = $ms.ToArray()
  $head = [byte[]](0,0, 1,0, 1,0, 0,0,0,0, 1,0, 32,0) + [BitConverter]::GetBytes([int]$png.Length) + [BitConverter]::GetBytes([int]22)
  [IO.File]::WriteAllBytes($path, [byte[]]($head + $png))
}

$sh = New-Object -ComObject WScript.Shell
foreach ($b in @(
  @{ name = '항공권 수집 시작'; cmd = 'start'; color = '#16a34a'; shape = 'play' },
  @{ name = '항공권 수집 정지'; cmd = 'stop'; color = '#dc2626'; shape = 'stop' })) {
  $ico = Join-Path $bin "$($b.cmd).ico"
  New-ButtonIcon $ico $b.color $b.shape
  $l = $sh.CreateShortcut((Join-Path $desktop "$($b.name).lnk"))
  $l.TargetPath = $node
  $l.Arguments = "bin/server.mjs $($b.cmd) --popup"
  $l.WorkingDirectory = $root
  $l.IconLocation = "$ico,0"
  $l.WindowStyle = 7      # 최소화 - 검은 창이 화면을 가리지 않는다
  $l.Description = $b.name
  $l.Save()
  Write-Output "만들었습니다: $($l.FullName)"
}
