# 数据集同步脚本：本地 → 服务器 /root/autodl-tmp/snore-web/data/datasets/
# 每个目录最多重试 5 次（应对 AutoDL SSH 传输偶发中断），完成后校验远端文件数。
$ErrorActionPreference = "Continue"

$targets = @(
    @{ Src = "data\datasets\snoring-10s\Snoring";     Dst = "your-server:/root/autodl-tmp/snore-web/data/datasets/snoring-10s/Snoring" },
    @{ Src = "data\datasets\snoring-10s\Non Snoring"; Dst = "your-server:/root/autodl-tmp/snore-web/data/datasets/snoring-10s/Non Snoring" },
    @{ Src = "data\datasets\khan\Snoring-Detection-master\Snoring_Dataset_@16000\snoring";        Dst = "your-server:/root/autodl-tmp/snore-web/data/datasets/khan/snoring" },
    @{ Src = "data\datasets\khan\Snoring-Detection-master\Snoring_Dataset_@16000\no_snoring";     Dst = "your-server:/root/autodl-tmp/snore-web/data/datasets/khan/no_snoring" },
    @{ Src = "data\datasets\khan\Snoring-Detection-master\Snoring_Dataset_@16000\_background_noise_"; Dst = "your-server:/root/autodl-tmp/snore-web/data/datasets/khan/background_noise" }
)

ssh your-server "mkdir -p /root/autodl-tmp/snore-web/data/datasets/snoring-10s /root/autodl-tmp/snore-web/data/datasets/khan"
if ($LASTEXITCODE -ne 0) { "mkdir failed"; exit 1 }

foreach ($t in $targets) {
    $ok = $false
    for ($attempt = 1; $attempt -le 5 -and -not $ok; $attempt++) {
        "attempt ${attempt}: $($t.Src)"
        scp -q -r -o ConnectTimeout=20 $t.Src $t.Dst
        if ($LASTEXITCODE -eq 0) { $ok = $true } else { Start-Sleep -Seconds 5 }
    }
    if (-not $ok) { "FAILED: $($t.Src)" }
}

"--- verify remote ---"
ssh your-server "du -sh /root/autodl-tmp/snore-web/data/datasets/* 2>/dev/null; echo 'file count:'; find /root/autodl-tmp/snore-web/data/datasets -type f | wc -l"
