param([string]$Destination="$PSScriptRoot\..\build")
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
New-Item -Path $Destination -ItemType Directory -Force|Out-Null
$blocks=@()
$sizes=@(16,24,32,48,64,96,128,256)
foreach($size in $sizes){
 $bmp=[Drawing.Bitmap]::new($size,$size,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
 $g=[Drawing.Graphics]::FromImage($bmp)
 $g.SmoothingMode='AntiAlias'
 $g.ScaleTransform(($size/256.0),($size/256.0))
 $square=[Drawing.Drawing2D.GraphicsPath]::new()
 foreach($arc in @(@(5,5,180),@(155,5,270),@(155,155,0),@(5,155,90))){$square.AddArc($arc[0],$arc[1],96,96,$arc[2],90)}
 $square.CloseFigure()
 $gradient=[Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Point]::new(37,27),[Drawing.Point]::new(210,223),[Drawing.Color]::FromArgb(55,114,253),[Drawing.Color]::FromArgb(41,54,185))
 $gradient.WrapMode=[Drawing.Drawing2D.WrapMode]::TileFlipXY
 $g.FillPath($gradient,$square)
 $white=[Drawing.SolidBrush]::new([Drawing.Color]::White)
 $aqua=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(105,245,226))
 $ice=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(179,210,255))
 function New-PointSequence([int[]]$pairs){
  [Drawing.Point[]]$list=for($i=0;$i -lt $pairs.Length;$i+=2){[Drawing.Point]::new($pairs[$i],$pairs[$i+1])}
  return ,$list
 }
 $g.FillPolygon($white,(New-PointSequence @(42,81,128,34,214,81,128,128,98,111,155,81,128,66,72,97)))
 $g.FillPolygon($ice,(New-PointSequence @(42,97,71,113,71,155,121,183,121,216,42,172)))
 $g.FillPolygon($aqua,(New-PointSequence @(135,150,214,106,214,139,135,183)))
 $g.FillPolygon($white,(New-PointSequence @(135,195,188,166,188,192,135,221)))
 $g.Dispose();$square.Dispose();$gradient.Dispose();$white.Dispose();$aqua.Dispose();$ice.Dispose()
 $stream=[IO.MemoryStream]::new()
 $bmp.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
 $blocks+= ,$stream.ToArray()
 if($size -eq 256){[IO.File]::WriteAllBytes((Join-Path $Destination 'icon.png'),$stream.ToArray())}
 $bmp.Dispose();$stream.Dispose()
}
$writer=[IO.BinaryWriter]::new([IO.File]::Open((Join-Path $Destination 'icon.ico'),[IO.FileMode]::Create))
try{
 $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]$blocks.Count)
 $offset=6+16*$blocks.Count
 for($i=0;$i -lt $blocks.Count;$i++){
  $writer.Write([byte]($sizes[$i]%256));$writer.Write([byte]($sizes[$i]%256))
  $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]32)
  $writer.Write([int]$blocks[$i].Length);$writer.Write([int]$offset);$offset+=$blocks[$i].Length
 }
 foreach($block in $blocks){$writer.Write([byte[]]$block)}
}finally{$writer.Dispose()}
