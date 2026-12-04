"""Converte o modelo de batidas Beat This! (small0, licença MIT) para ONNX e confere a conversão.

Uso, na raiz do repositório, com o ambiente de scripts/beat-model/requirements.txt:
  .cache/beat-model/venv/Scripts/python scripts/beat-model/exportar_modelo.py

Entrada: .cache/beat-model/small0.ckpt, o modelo oficial dos autores (JKU Linz), baixado de
  https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/small0.ckpt
Saída: desktop/ia/beat_this_small0.onnx, com os mesmos pesos (só muda o formato). O app de Windows
roda esse arquivo no ONNX Runtime; o espectrograma e a escolha das batidas ficam no TypeScript.
"""

import hashlib
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from beat_this.inference import aggregate_prediction, load_model, split_piece, split_predict_aggregate
from beat_this.model.postprocessor import Postprocessor
from beat_this.preprocessing import LogMelSpect

sys.stdout.reconfigure(encoding="utf-8")

RAIZ = Path(__file__).resolve().parents[2]
CHECKPOINT = RAIZ / ".cache" / "beat-model" / "small0.ckpt"
CHECKPOINT_SHA256 = "6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b"
SAIDA = RAIZ / "desktop" / "ia" / "beat_this_small0.onnx"
TRECHO = 1500  # quadros por trecho (30 s a 50 quadros por segundo), como no código oficial
BINS = 128
BORDA = 6
TAXA = 22050
TOLERANCIA = 1e-3


def sha256(caminho: Path) -> str:
    return hashlib.sha256(caminho.read_bytes()).hexdigest()


def exportar(modelo: torch.nn.Module) -> str:
    """Forma fixa [1, 1500, 128]: peça curta é completada com zeros (silêncio) pelo app."""
    exemplo = (torch.zeros(1, TRECHO, BINS),)
    nomes = {"input_names": ["spect"], "output_names": ["beat", "downbeat"]}
    SAIDA.parent.mkdir(parents=True, exist_ok=True)
    try:
        torch.onnx.export(modelo, exemplo, str(SAIDA), opset_version=17, dynamo=False, **nomes)
        return "torchscript (opset 17)"
    except Exception as erro:  # o caminho antigo pode não existir mais nesta versão do PyTorch
        print(f"exportador antigo indisponível ({erro}); usando o dynamo")
        torch.onnx.export(modelo, exemplo, str(SAIDA), dynamo=True, external_data=False, **nomes)
        return "dynamo"


def cliques(segundos: float) -> np.ndarray:
    """Cliques a 120 BPM (um a cada 0,5 s) com acento a cada 4, mono a 22 050 Hz."""
    n = int(segundos * TAXA)
    sinal = np.zeros(n, dtype=np.float64)
    dur = int(0.03 * TAXA)
    t = np.arange(dur) / TAXA
    for k in range(int(segundos / 0.5)):
        freq, nivel = (800.0, 0.9) if k % 4 == 0 else (1600.0, 0.5)
        inicio = int(k * 0.5 * TAXA)
        fim = min(n, inicio + dur)
        sinal[inicio:fim] += nivel * np.sin(2 * np.pi * freq * t[: fim - inicio]) * np.exp(-t[: fim - inicio] / 0.006)
    return sinal.astype(np.float32)


def rodar_onnx(sessao: ort.InferenceSession, trecho: torch.Tensor) -> dict:
    batida, forte = sessao.run(["beat", "downbeat"], {"spect": trecho.unsqueeze(0).numpy()})
    return {"beat": torch.tensor(batida[0]), "downbeat": torch.tensor(forte[0])}


def conferir(modelo: torch.nn.Module, sessao: ort.InferenceSession) -> None:
    # (a) um trecho aleatório, com valores na faixa de um log-mel de música
    gerador = torch.Generator().manual_seed(7)
    aleatorio = torch.rand(1, TRECHO, BINS, generator=gerador) * 6
    with torch.inference_mode():
        ref = modelo(aleatorio)
    obtido = sessao.run(["beat", "downbeat"], {"spect": aleatorio.numpy()})
    dif = max(float(np.abs(ref["beat"].numpy() - obtido[0]).max()), float(np.abs(ref["downbeat"].numpy() - obtido[1]).max()))
    print(f"(a) trecho aleatório: diferença máxima {dif:.2e}")
    if dif > TOLERANCIA:
        raise SystemExit("A conversão não confere no trecho aleatório.")

    # (b) 70 s de cliques pelo caminho oficial e pelo caminho do app (trechos no ONNX)
    spect = LogMelSpect()(torch.tensor(cliques(70)))
    with torch.inference_mode():
        oficial = split_predict_aggregate(spect, TRECHO, BORDA, "keep_first", modelo)
    trechos, inicios = split_piece(spect, TRECHO, border_size=BORDA, avoid_short_end=True)
    previsoes = [rodar_onnx(sessao, trecho) for trecho in trechos]
    batida, forte = aggregate_prediction(previsoes, inicios, spect.shape[0], TRECHO, BORDA, "keep_first", "cpu")
    dif = max(float((oficial["beat"] - batida).abs().max()), float((oficial["downbeat"] - forte).abs().max()))
    print(f"(b) 70 s de cliques: diferença máxima {dif:.2e} em {len(trechos)} trechos")
    if dif > TOLERANCIA:
        raise SystemExit("A conversão não confere nos cliques.")
    pos = Postprocessor("minimal")
    b1, d1 = pos(oficial["beat"], oficial["downbeat"])
    b2, d2 = pos(batida, forte)
    if not (np.array_equal(b1, b2) and np.array_equal(d1, d2)):
        raise SystemExit("As batidas mudaram depois da conversão.")
    bpm = 60 / float(np.median(np.diff(b2))) if len(b2) > 1 else 0
    print(f"    batidas iguais nos dois caminhos: {len(b2)} batidas, {len(d2)} tempos fortes, ~{bpm:.1f} BPM")


def medir_tempo() -> float:
    opcoes = ort.SessionOptions()
    opcoes.intra_op_num_threads = 2
    sessao = ort.InferenceSession(str(SAIDA), opcoes, providers=["CPUExecutionProvider"])
    entrada = np.random.default_rng(1).random((1, TRECHO, BINS), dtype=np.float32) * 6
    sessao.run(None, {"spect": entrada})  # aquecimento
    inicio = time.perf_counter()
    for _ in range(10):
        sessao.run(None, {"spect": entrada})
    return (time.perf_counter() - inicio) / 10 * 1000


def main() -> None:
    if not CHECKPOINT.exists():
        raise SystemExit(f"Falta o modelo oficial em {CHECKPOINT} (veja o cabeçalho deste script).")
    if sha256(CHECKPOINT) != CHECKPOINT_SHA256:
        raise SystemExit("O small0.ckpt não confere com o SHA-256 esperado.")
    modelo = load_model(str(CHECKPOINT), "cpu")
    print(f"modelo: {sum(p.numel() for p in modelo.parameters()):,} parâmetros")
    caminho = exportar(modelo)
    sessao = ort.InferenceSession(str(SAIDA), providers=["CPUExecutionProvider"])
    entradas = [(i.name, i.shape) for i in sessao.get_inputs()]
    saidas = [(o.name, o.shape) for o in sessao.get_outputs()]
    print(f"exportado ({caminho}): entradas {entradas}, saídas {saidas}")
    conferir(modelo, sessao)
    print(f"tempo por trecho (2 threads): {medir_tempo():.1f} ms")
    print(f"conferido: {SAIDA.relative_to(RAIZ)}, {SAIDA.stat().st_size} bytes, SHA-256 {sha256(SAIDA)}")


if __name__ == "__main__":
    main()
