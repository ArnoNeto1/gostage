# GoStage

Antes se chamava StageCue.

Sonoplastia ao vivo para formaturas, cerimônias e eventos escolares. O GoStage toca o
roteiro de músicas na ordem certa, dispara efeitos na hora e protege o operador contra
erro, tudo **100% local e offline**: nada depende de internet no dia do evento.

## Baixar

- **App de Windows (recomendado):** [GoStageSetup.exe](https://github.com/ArnoNeto1/gostage/releases/latest/download/GoStageSetup.exe), para Windows 10 e 11 de 64 bits. Instala só para o seu usuário, sem pedir senha de administrador. Com o StageCue instalado, ele atualiza por cima, sem perder os eventos.
- **No navegador:** [arnoneto1.github.io/gostage](https://arnoneto1.github.io/gostage/), no Chrome ou no Edge. Dá para instalar como app e usar sem internet depois do primeiro acesso.

As novidades de cada versão estão em [Releases](https://github.com/ArnoNeto1/gostage/releases).

## O que ele faz

**No dia do evento**
- Roteiro com o botão **TOCAR**: toca a faixa selecionada e já seleciona a próxima.
- Transições entre faixas (sobrepor, abaixar as anteriores, transição cruzada) e **Emendar na próxima**.
- **Troca inteligente** (só no app de Windows): numa faixa com Emendar na próxima, a inteligência artificial acha as batidas de cada música, no próprio computador. A que está tocando vai quase até o fim e a próxima entra do começo dela. Quando dá, as batidas se encontram e a próxima acompanha o andamento (até 8%) durante a troca; senão, a troca é um corte curto na batida ou uma passagem suave.
- Mesa com 24 **efeitos** em dois bancos, com teclas de atalho.
- **Entradas ao vivo**: o microfone do notebook e placas de som USB tocam junto com as músicas, até 8 entradas (canal 1 e canal 2 de cada aparelho), cada uma com volume e medidor. Todas começam cortadas, e **Cortar todas as entradas** corta tudo de uma vez.
- **Microfone** (abaixa as trilhas enquanto alguém fala), **Abaixar tudo** e **Parar tudo**. Abaixar tudo e Parar tudo valem para as músicas e os efeitos; as entradas seguem como estão.
- Saída em **Padrão do sistema** fica no aparelho em que o som começou: plugar um microfone ou uma placa USB, que viram a saída padrão do Windows, não leva as músicas embora. O GoStage só avisa. No navegador, isso depende da permissão do microfone (em Ajustes, **Mostrar o nome das saídas**) e vale a partir da próxima vez que o áudio for ativado.
- Modo **ao vivo** travado contra mexidas por engano.
- **Passador de slides** como TOCAR.
- Medidor de nível, limitador e relógio.

**Na preparação**
- Corte de começo e fim com **forma de onda**, fades, volume e repetição sem estalo.
- **Equalizador** de graves, médios e agudos em cada faixa e no Geral (som da sala).
- **Nivelar o volume** das músicas: todas no mesmo volume percebido.
- **Prévia no fone**, sem o público ouvir.
- **Separar voz e instrumental** por inteligência artificial, no próprio computador (só no app de Windows).
- **Vídeos** MP4, M4V e MOV no roteiro e nos efeitos: só o som entra (vídeos de até 20 minutos e 600 MB).
- **Biblioteca de efeitos** com 20 sons prontos, que tocam sem internet: aplausos, ovação, rufar, fanfarra, gongo, contagem, tom de teste e ruído rosa para a passagem de som.
- **Desfazer e refazer**, **roteiro para imprimir** e **checagem antes do evento**.
- **Cópia de segurança**: exportar e importar o evento num arquivo `.gostage.zip` (as cópias `.stagecue.zip` antigas também entram), e cópia automática numa pasta (pendrive, outro disco ou nuvem).

## Requisitos

- Windows 10 ou 11 de 64 bits.
- Microsoft Edge WebView2 Runtime. Já vem no Windows 11 e no Windows 10 atualizado; se faltar, o GoStage avisa.
- Para separar voz: cerca de 1,5 GB de memória livre. Leva alguns minutos por música num notebook comum.

## Primeiros passos

1. Abra o GoStage e clique em **Ativar o áudio**.
2. Em **Ajustes** (engrenagem), escolha a saída de áudio do evento e, se tiver, o fone da prévia.
3. Arraste as músicas para o **roteiro**, na ordem em que vão tocar, e os sons curtos para a **mesa de efeitos**.
4. Vai ter microfone ou instrumento ligado no computador? Em **Entradas**, clique em **+ Entrada** e escolha o aparelho e o canal. A entrada começa cortada: na hora de falar ou tocar, clique em **Cortado** para soltar o som.
5. Ajuste cada faixa no editor (corte, fades, transição) e faça uma cópia de segurança.
6. Antes de começar, clique em **Checar antes do evento** e entre no modo **ao vivo**.

## Atalhos principais

| Tecla | O que faz |
|---|---|
| Espaço | Tocar a faixa selecionada |
| ↑ ↓ | Escolher a próxima faixa, sem tocar |
| 1 a 9, 0, Q, W | Efeitos do banco à mostra |
| D | Microfone (abaixa as trilhas) |
| F | Abaixar tudo |
| Shift + Esc | Parar tudo, na hora |
| PageDown / PageUp | Passador de slides: tocar a próxima / voltar |
| Ctrl + Z / Ctrl + Y | Desfazer / refazer (no modo edição) |
| Ctrl + P | Imprimir roteiro |
| F1 | Guia completo de atalhos |

## Seus dados

Os eventos e os áudios ficam só no seu computador, no armazenamento do próprio app. Para
levar um evento para outro computador ou guardar uma cópia, use **Exportar** na janela
**Eventos** ou ligue a **cópia automática**.

Você é responsável pelos direitos das músicas que tocar, inclusive a licença de execução
pública (ECAD), quando ela for exigida.

## Desenvolvimento

Uso interno do titular. O código não está liberado para cópia nem redistribuição (veja a
[licença](LICENSE)).

- React, TypeScript, Vite, Tailwind e Zustand na interface; Web Audio no motor de áudio; IndexedDB para os dados.
- App de Windows em .NET 8 (WinForms + WebView2). A separação de voz e a análise das batidas usam o ONNX Runtime.

```powershell
npm ci
npm run dev
npm test
npm run lint
npm run build
```

O instalador é gerado por `desktop\Gerar-Instalador.ps1`, que precisa do .NET 8 SDK, do
Inno Setup 6 e do Visual Studio 2022 (17.10 ou mais novo) ou Build Tools. Uma tag `v*`
enviada ao GitHub gera o instalador e o publica na Release; um push na `main` publica o
site.

## Créditos

- Modelo de separação de voz **UVR-MDX-NET-Inst_HQ_4**, da equipe do [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui).
- Modelo de batidas **Beat This!** (small0), de Francesco Foscarin, Jan Schlüter e Gerhard Widmer, da Universidade Johannes Kepler de Linz ([CPJKU/beat_this](https://github.com/CPJKU/beat_this)), licença MIT.
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) e [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/), da Microsoft.
- Biblioteca de efeitos: gravações em domínio público (CC0) de Sandermotions, eXpl0it3r e do [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) (Versilian Studios), e sons gerados com a [ElevenLabs](https://elevenlabs.io).
- As licenças de todos os componentes de terceiros estão em `desktop/AVISOS-DE-TERCEIROS.txt`, que também vai na pasta do app instalado.

## Licença

Código fechado. Copyright (c) 2026 ArnoNeto1. Todos os direitos reservados. O uso do app
é gratuito, inclusive em eventos profissionais; copiar, modificar ou redistribuir o código
depende de autorização. Veja os termos completos em [LICENSE](LICENSE).
