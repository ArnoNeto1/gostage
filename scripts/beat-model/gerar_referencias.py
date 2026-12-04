"""Gera as respostas de referência que os testes do GoStage usam para conferir o porte em TypeScript
do Beat This! (espectrograma, trechos, agregação e escolha das batidas). Usa só o código oficial.

Uso, na raiz do repositório, com o ambiente de scripts/beat-model/requirements.txt:
  .cache/beat-model/venv/Scripts/python scripts/beat-model/gerar_referencias.py

Saída: tests/fixtures/beat-this/*.json (números com 6 casas).
"""

import json
import sys
from pathlib import Path

import numpy as np
import torch
from beat_this.inference import aggregate_prediction, split_piece
from beat_this.model.postprocessor import Postprocessor
from beat_this.preprocessing import LogMelSpect

sys.stdout.reconfigure(encoding="utf-8")

RAIZ = Path(__file__).resolve().parents[2]
DESTINO = RAIZ / "tests" / "fixtures" / "beat-this"
TRECHO = 1500
BORDA = 6


def arredonda(valores, casas: int = 6) -> list:
    return [round(float(v), casas) for v in np.asarray(valores).ravel()]


def gravar(nome: str, dados: dict) -> None:
    caminho = DESTINO / nome
    caminho.write_text(json.dumps(dados, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{caminho.relative_to(RAIZ)}: {caminho.stat().st_size} bytes")


def espectrograma() -> None:
    """0,5 s a 22 050 Hz: 0,5·sen(440 Hz) + 0,25·sen(3000 Hz), mais 0,9 na amostra 5000.
    A conta é em float64 e o resultado vira float32 (o teste gera o mesmo sinal do mesmo jeito)."""
    n = 11025
    t = np.arange(n, dtype=np.float64) / 22050
    sinal = 0.5 * np.sin(2 * np.pi * 440 * t) + 0.25 * np.sin(2 * np.pi * 3000 * t)
    sinal[5000] += 0.9
    spect = LogMelSpect()(torch.tensor(sinal.astype(np.float32)))
    gravar("espectrograma.json", {"frames": int(spect.shape[0]), "bins": int(spect.shape[1]), "valores": arredonda(spect.numpy())})


def trechos() -> None:
    casos = []
    for frames in [1, 100, 1488, 1489, 1494, 1500, 2976, 2977, 4471]:
        _, inicios = split_piece(torch.zeros(frames, 128), TRECHO, border_size=BORDA, avoid_short_end=True)
        casos.append({"frames": frames, "starts": [int(s) for s in inicios]})
    gravar("trechos.json", {"casos": casos})


def picos() -> None:
    pos = Postprocessor("minimal")
    rng = np.random.default_rng(3)
    aleatorio = (rng.normal(-3, 3, 300).astype(np.float32), rng.normal(-5, 3, 300).astype(np.float32))

    plato_b = np.full(300, -5, dtype=np.float32)
    plato_d = np.full(300, -5, dtype=np.float32)
    plato_b[[50, 51]] = 4  # platô de 2 quadros
    plato_b[100], plato_b[101] = 3, 3.5  # vizinhos
    plato_b[150:153] = 2  # platô de 3 quadros
    plato_b[200] = 0  # logit 0 não conta
    plato_b[250] = 0.1
    plato_d[50], plato_d[151] = 2, 1

    entre_b = np.full(300, -6, dtype=np.float32)
    entre_d = np.full(300, -6, dtype=np.float32)
    entre_b[np.arange(25, 300, 25)] = 5
    entre_b[[174, 175]] = 5  # batida fracionária (174,5)
    entre_d[[37, 62, 98, 102, 187]] = 4  # tempos fortes entre batidas (98 e 102 caem na mesma)

    casos = []
    for nome, (batida, forte) in {"aleatorio": aleatorio, "plato": (plato_b, plato_d), "entre": (entre_b, entre_d)}.items():
        b, d = pos(torch.tensor(batida), torch.tensor(forte))
        casos.append({"nome": nome, "beat": arredonda(batida), "downbeat": arredonda(forte), "beats": arredonda(b, 9), "downbeats": arredonda(d, 9)})
    gravar("picos.json", {"casos": casos})


def agregado() -> None:
    """3100 quadros; a saída do trecho c no quadro t é c·10 + t/1000 (batida) e o negativo (tempo forte)."""
    frames = 3100
    _, inicios = split_piece(torch.zeros(frames, 128), TRECHO, border_size=BORDA, avoid_short_end=True)
    previsoes = []
    for c in range(len(inicios)):
        valor = (c * 10 + torch.arange(TRECHO, dtype=torch.float32) / 1000).float()
        previsoes.append({"beat": valor, "downbeat": -valor})
    batida, forte = aggregate_prediction(previsoes, inicios, frames, TRECHO, BORDA, "keep_first", "cpu")
    gravar("agregado.json", {"frames": frames, "starts": [int(s) for s in inicios], "beat": arredonda(batida, 4), "downbeat": arredonda(forte, 4)})


def main() -> None:
    DESTINO.mkdir(parents=True, exist_ok=True)
    espectrograma()
    trechos()
    picos()
    agregado()


if __name__ == "__main__":
    main()
