$ErrorActionPreference = "Stop"

$Instalacao = Join-Path $env:LOCALAPPDATA "DFAgent"
$AtalhoNome = "DF Agent.lnk"

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  DF Agent - Desinstalador" -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Isto remove o agente, a configuracao (incluindo o token) e os atalhos."
Write-Host "Os arquivos da pasta de trabalho NAO sao apagados."
Write-Host ""

if ($env:DFAGENT_SEM_CONFIRMAR -ne "1") {
    $resposta = Read-Host "Digite S para desinstalar"
    if ($resposta.Trim().ToUpper() -ne "S") {
        Write-Host "Cancelado. Nada foi removido."
        exit 0
    }
}

Get-Process -Name "DFAgent" -ErrorAction SilentlyContinue | ForEach-Object {
    try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { }
}
Start-Sleep -Milliseconds 500

$pastasAtalho = @([Environment]::GetFolderPath("Startup"), [Environment]::GetFolderPath("Desktop"))
foreach ($pasta in $pastasAtalho) {
    if ([string]::IsNullOrWhiteSpace($pasta)) { continue }
    $atalho = Join-Path $pasta $AtalhoNome
    if (Test-Path -LiteralPath $atalho) {
        try {
            Remove-Item -LiteralPath $atalho -Force -ErrorAction Stop
            Write-Host "Atalho removido: $atalho"
        } catch {
            Write-Host "Aviso: nao consegui remover o atalho $atalho. Detalhe: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

if (Test-Path -LiteralPath $Instalacao) {
    try {
        Remove-Item -LiteralPath $Instalacao -Recurse -Force -ErrorAction Stop
        Write-Host "Pasta removida: $Instalacao"
    } catch {
        Write-Host "ERRO: nao consegui remover $Instalacao. Feche o DF Agent e tente de novo. Detalhe: $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "A pasta $Instalacao ja nao existia."
}

Write-Host ""
Write-Host "DF Agent desinstalado deste usuario." -ForegroundColor Green
Write-Host "Sua pasta de trabalho e seus arquivos continuam onde estavam."
Write-Host ""

if ($env:DFAGENT_SEM_PAUSA -ne "1") {
    [void](Read-Host "Pressione Enter para fechar")
}
