param(
    [string]$Servidor = "",
    [string]$Token = "",
    [string]$PastaTrabalho = ""
)

$ErrorActionPreference = "Stop"

$Origem = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExeOrigem = Join-Path $Origem "DFAgent.exe"
$Instalacao = Join-Path $env:LOCALAPPDATA "DFAgent"
$ExeDestino = Join-Path $Instalacao "DFAgent.exe"
$CaminhoConfig = Join-Path $Instalacao "config.json"
$AtalhoNome = "DF Agent.lnk"

function Falhar([string]$Mensagem) {
    Write-Host ""
    Write-Host "ERRO: $Mensagem" -ForegroundColor Red
    exit 1
}

function Normalizar-Servidor([string]$Valor) {
    if ([string]::IsNullOrWhiteSpace($Valor)) { return $null }
    $v = $Valor.Trim().TrimEnd("/")
    $uri = $null
    if (-not [Uri]::TryCreate($v, [UriKind]::Absolute, [ref]$uri)) { return $null }
    if ($uri.Scheme -ne "http" -and $uri.Scheme -ne "https") { return $null }
    if ([string]::IsNullOrWhiteSpace($uri.Host)) { return $null }
    return $v
}

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  DF Agent - Instalador do agente (Windows)" -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Este instalador vai:"
Write-Host "  - copiar o agente para $Instalacao"
Write-Host "  - salvar a configuracao (endereco do servidor e token)"
Write-Host "  - criar atalhos na Area de Trabalho e na pasta Inicializar"
Write-Host "  - iniciar o agente agora e em todo login do Windows"
Write-Host ""

if (-not (Test-Path -LiteralPath $ExeOrigem)) {
    Falhar "DFAgent.exe nao foi encontrado na mesma pasta do instalar.bat. Extraia o pacote completo antes de instalar."
}

$Existente = $null
if (Test-Path -LiteralPath $CaminhoConfig) {
    try {
        $Existente = Get-Content -LiteralPath $CaminhoConfig -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        $Existente = $null
    }
}

$AgentId = [guid]::NewGuid().ToString()
if ($Existente -and $Existente.agentId) {
    $AgentId = [string]$Existente.agentId
}

if ([string]::IsNullOrWhiteSpace($Servidor) -and $Existente -and $Existente.servidorUrl) {
    $Servidor = [string]$Existente.servidorUrl
}
if ([string]::IsNullOrWhiteSpace($PastaTrabalho) -and $Existente -and $Existente.pastaTrabalho) {
    $PastaTrabalho = [string]$Existente.pastaTrabalho
}

# ------------------------------------------------------------ servidor
$servidorOk = Normalizar-Servidor $Servidor
while (-not $servidorOk) {
    if (-not [string]::IsNullOrWhiteSpace($Servidor)) {
        Write-Host "Endereco invalido. Use http:// ou https:// e o endereco completo do servidor." -ForegroundColor Yellow
    }
    $Servidor = Read-Host "Endereco do servidor (ex.: https://df-agent.onrender.com)"
    $servidorOk = Normalizar-Servidor $Servidor
}
$Servidor = $servidorOk

# --------------------------------------------------------------- token
if ([string]::IsNullOrWhiteSpace($Token)) {
    $Token = ""
}
while ($Token.Trim().Length -lt 16) {
    if ($Token -ne "") {
        Write-Host "Token curto demais. Ele precisa ter pelo menos 16 caracteres (use o AGENT_TOKEN do servidor)." -ForegroundColor Yellow
    }
    $seguro = Read-Host "Cole o AGENT_TOKEN do servidor (nao aparece na tela)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
    try {
        $Token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}
$Token = $Token.Trim()

# ------------------------------------------------------ pasta de trabalho
$PastaPadrao = Join-Path $env:USERPROFILE "DFAgentWorkspace"
if ([string]::IsNullOrWhiteSpace($PastaTrabalho)) {
    $PastaTrabalho = $PastaPadrao
}
if (-not $PSBoundParameters.ContainsKey("PastaTrabalho")) {
    $entrada = Read-Host "Pasta de trabalho [$PastaTrabalho] (Enter para aceitar)"
    if (-not [string]::IsNullOrWhiteSpace($entrada)) {
        $PastaTrabalho = $entrada.Trim().Trim('"')
    }
}
while ($true) {
    $p = $PastaTrabalho.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($p)) {
        $p = $PastaPadrao
    }
    if (-not [IO.Path]::IsPathRooted($p)) {
        $p = Join-Path $env:USERPROFILE $p
    }
    try {
        $p = [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($p))
    } catch {
        $p = ""
    }
    if ([string]::IsNullOrWhiteSpace($p)) {
        Write-Host "Caminho invalido. Tente de novo." -ForegroundColor Yellow
        $PastaTrabalho = Read-Host "Pasta de trabalho [$PastaPadrao]"
        if ([string]::IsNullOrWhiteSpace($PastaTrabalho)) { $PastaTrabalho = $PastaPadrao }
        continue
    }
    $raiz = [IO.Path]::GetPathRoot($p)
    if ($p.TrimEnd('\') -ieq $raiz.TrimEnd('\')) {
        Write-Host "A pasta de trabalho nao pode ser a raiz de uma unidade (ex.: C:\). Escolha uma pasta propria." -ForegroundColor Yellow
        $PastaTrabalho = Read-Host "Pasta de trabalho [$PastaPadrao]"
        if ([string]::IsNullOrWhiteSpace($PastaTrabalho)) { $PastaTrabalho = $PastaPadrao }
        continue
    }
    $PastaTrabalho = $p
    break
}

try {
    New-Item -ItemType Directory -Force -Path $PastaTrabalho | Out-Null
    $teste = Join-Path $PastaTrabalho (".df-agent-teste-" + [guid]::NewGuid().ToString("N") + ".tmp")
    [IO.File]::WriteAllText($teste, "ok")
    Remove-Item -LiteralPath $teste -Force
} catch {
    Falhar "Nao consegui escrever na pasta de trabalho $PastaTrabalho. Escolha outra pasta ou verifique as permissoes."
}

# ----------------------------------------------------------- instalacao
try {
    New-Item -ItemType Directory -Force -Path $Instalacao | Out-Null
} catch {
    Falhar "Nao consegui criar a pasta $Instalacao."
}

Get-Process -Name "DFAgent" -ErrorAction SilentlyContinue | ForEach-Object {
    try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { }
}
Start-Sleep -Milliseconds 600

try {
    $origemFull = [IO.Path]::GetFullPath($ExeOrigem)
    $destinoFull = [IO.Path]::GetFullPath($ExeDestino)
    if (-not $origemFull.Equals($destinoFull, [StringComparison]::OrdinalIgnoreCase)) {
        Copy-Item -LiteralPath $ExeOrigem -Destination $ExeDestino -Force
    }
    foreach ($arquivo in @("desinstalar.bat", "desinstalar.ps1", "LEIA-ME.txt")) {
        $de = Join-Path $Origem $arquivo
        $para = Join-Path $Instalacao $arquivo
        if (Test-Path -LiteralPath $de) {
            if (-not ([IO.Path]::GetFullPath($de)).Equals([IO.Path]::GetFullPath($para), [StringComparison]::OrdinalIgnoreCase)) {
                Copy-Item -LiteralPath $de -Destination $para -Force
            }
        }
    }
} catch {
    Falhar "Nao consegui copiar os arquivos do agente. Feche o DF Agent e tente de novo. Detalhe: $($_.Exception.Message)"
}

$config = [ordered]@{
    servidorUrl                = $Servidor
    token                      = $Token
    agentId                    = $AgentId
    pastaTrabalho              = $PastaTrabalho
    nome                       = $env:COMPUTERNAME
    arquivoLog                 = (Join-Path $Instalacao "agent.log")
    tempoLimiteComandoSegundos = 120
}
try {
    $json = $config | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($CaminhoConfig, $json, (New-Object System.Text.UTF8Encoding($false)))
} catch {
    Falhar "Nao consegui gravar $CaminhoConfig. Detalhe: $($_.Exception.Message)"
}

# ------------------------------------------------------------ atalhos
$shell = New-Object -ComObject WScript.Shell

function Criar-Atalho([string]$Pasta, [string]$Nome) {
    if ([string]::IsNullOrWhiteSpace($Pasta)) { return $false }
    if (-not (Test-Path -LiteralPath $Pasta)) { return $false }
    $atalho = Join-Path $Pasta $Nome
    $sc = $shell.CreateShortcut($atalho)
    $sc.TargetPath = $ExeDestino
    $sc.Arguments = ""
    $sc.WorkingDirectory = $PastaTrabalho
    $sc.Description = "DF Agent - agente de execucao no PC"
    $sc.WindowStyle = 7
    $sc.Save()
    return $true
}

$okInicio = $false
$okDesktop = $false
$pastaInicio = [Environment]::GetFolderPath("Startup")
$pastaDesktop = [Environment]::GetFolderPath("Desktop")

try {
    $okInicio = Criar-Atalho $pastaInicio $AtalhoNome
} catch {
    Write-Host "Aviso: nao consegui criar o atalho de inicio automatico: $($_.Exception.Message)" -ForegroundColor Yellow
}
try {
    $okDesktop = Criar-Atalho $pastaDesktop $AtalhoNome
} catch {
    Write-Host "Aviso: nao consegui criar o atalho na Area de Trabalho: $($_.Exception.Message)" -ForegroundColor Yellow
}

# ------------------------------------------------------------- iniciar
$iniciou = $false
try {
    Start-Process -FilePath $ExeDestino -WorkingDirectory $PastaTrabalho -WindowStyle Hidden
    Start-Sleep -Seconds 2
    $proc = Get-Process -Name "DFAgent" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($proc) { $iniciou = $true }
} catch {
    Write-Host "Aviso: nao consegui iniciar o agente agora: $($_.Exception.Message)" -ForegroundColor Yellow
}

# ---------------------------------------------------- conferir servidor
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $saude = Invoke-RestMethod -Uri ($Servidor + "/api/health") -Method Get -TimeoutSec 12 -UseBasicParsing
    if ($saude.ok) {
        Write-Host "Servidor respondeu: $($saude.app) versao $($saude.versao)." -ForegroundColor Green
    }
} catch {
    Write-Host "Aviso: nao consegui consultar $Servidor/api/health agora." -ForegroundColor Yellow
    Write-Host "       Se o servidor estiver dormindo (plano gratis), ele acorda no primeiro acesso. O agente tenta conectar sozinho."
}

Write-Host ""
Write-Host "==============================================" -ForegroundColor Cyan
if ($iniciou) {
    Write-Host "  DF Agent instalado e iniciado." -ForegroundColor Green
} else {
    Write-Host "  DF Agent instalado, mas o processo nao iniciou." -ForegroundColor Yellow
    Write-Host "  Veja o log em: $(Join-Path $Instalacao 'agent.log')" -ForegroundColor Yellow
}
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  Agente:      $ExeDestino"
Write-Host "  Config:      $CaminhoConfig"
Write-Host "  Pasta:       $PastaTrabalho"
Write-Host "  Log:         $(Join-Path $Instalacao 'agent.log')"
if ($okInicio) { Write-Host "  Inicio auto: SIM (pasta Inicializar do Windows)" } else { Write-Host "  Inicio auto: NAO criado (veja aviso acima)" -ForegroundColor Yellow }
if ($okDesktop) { Write-Host "  Atalho:      Area de Trabalho\DF Agent.lnk" } else { Write-Host "  Atalho:      NAO criado (veja aviso acima)" -ForegroundColor Yellow }
Write-Host ""
Write-Host "Como testar:"
Write-Host "  1. Abra o chat do DF Agent no navegador e faca login."
Write-Host "  2. No topo deve aparecer 'Agente online' (pode levar alguns segundos)."
Write-Host "  3. Peca por exemplo: 'Liste os arquivos da pasta de trabalho'."
Write-Host ""
Write-Host "O token do agente fica em config.json. Nao compartilhe esse arquivo."
Write-Host "Para desinstalar, rode desinstalar.bat dentro de $Instalacao (ou rode de novo o pacote)."
Write-Host ""

if ($env:DFAGENT_SEM_PAUSA -ne "1") {
    [void](Read-Host "Pressione Enter para fechar")
}
