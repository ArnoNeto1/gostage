using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
using GoStage.Desktop.Separation;

namespace GoStage.Desktop.Beats;

/// <summary>
/// Modelo de batidas Beat This! (small0, licença MIT; AVISOS-DE-TERCEIROS.txt), convertido para ONNX por
/// scripts/beat-model/exportar_modelo.py. Entrada "spect" [1, 1500, 128]: o espectrograma log-mel de um
/// trecho (1500 quadros de 20 ms × 128 faixas). Saídas "beat" e "downbeat" [1, 1500]: as chances (logits)
/// de batida e de tempo forte em cada quadro. Roda trecho a trecho na CPU, copiando a entrada do buffer
/// compartilhado e as saídas de volta para ele.
/// </summary>
internal sealed class BeatModel : IDisposable
{
    public const string FileName = "beat_this_small0.onnx";

    /// <summary>Tamanho exato do arquivo convertido: outro tamanho = arquivo danificado ou trocado.</summary>
    public const long FileBytes = 9_917_527;

    /// <summary>Quadros de um trecho (forma fixa do modelo).</summary>
    public const int Frames = 1500;

    /// <summary>Faixas do espectrograma em cada quadro (forma fixa do modelo).</summary>
    public const int Bins = 128;

    private static readonly string[] InputNames = { "spect" };
    private static readonly string[] OutputNames = { "beat", "downbeat" };

    private readonly InferenceSession _session;
    private readonly RunOptions _runOptions = new();
    private readonly float[] _input = new float[Frames * Bins];
    private readonly float[] _beat = new float[Frames];
    private readonly float[] _downbeat = new float[Frames];
    private readonly OrtValue[] _inputValues;
    private readonly OrtValue[] _outputValues;

    /// <summary>Confere o arquivo e carrega o modelo. <paramref name="threads"/> = threads de CPU das contas.</summary>
    public BeatModel(string modelPath, int threads)
    {
        var file = new FileInfo(modelPath);
        if (!file.Exists) throw new FileNotFoundException("Modelo de batidas não encontrado.", modelPath);
        if (file.Length != FileBytes)
            throw new InvalidDataException($"Modelo de batidas com tamanho inesperado ({file.Length} bytes).");

        // O ONNX Runtime oficial para Windows vem com a telemetria ligada (eventos do Windows): desligada
        // antes de criar a sessão. O GoStage não coleta nem envia nada.
        OrtEnv.Instance().DisableTelemetryEvents();

        using (var options = new SessionOptions())
        {
            options.IntraOpNumThreads = Math.Max(1, threads);
            options.InterOpNumThreads = 1;
            options.ExecutionMode = ExecutionMode.ORT_SEQUENTIAL;
            options.GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL;
            // Como na separação: sem arena e sem plano de memória (a memória volta ao Windows a cada
            // trecho) e sem espera ativa (entre um trecho e outro as threads dormem e soltam a CPU).
            options.EnableCpuMemArena = false;
            options.EnableMemoryPattern = false;
            options.AddSessionConfigEntry("session.intra_op.allow_spinning", "0");
            try
            {
                _session = new InferenceSession(modelPath, options);
            }
            catch (OnnxRuntimeException ex)
            {
                // O arquivo tem o tamanho certo, mas o motor não consegue lê-lo: danificado.
                _runOptions.Dispose();
                throw new InvalidDataException("O motor de IA não conseguiu ler o modelo de batidas.", ex);
            }
        }
        try
        {
            CheckShape(_session.InputMetadata, InputNames[0], Frames, Bins);
            CheckShape(_session.OutputMetadata, OutputNames[0], Frames);
            CheckShape(_session.OutputMetadata, OutputNames[1], Frames);
            _inputValues = new[] { OrtValue.CreateTensorValueFromMemory(_input, new long[] { 1, Frames, Bins }) };
            _outputValues = new[]
            {
                OrtValue.CreateTensorValueFromMemory(_beat, new long[] { 1, Frames }),
                OrtValue.CreateTensorValueFromMemory(_downbeat, new long[] { 1, Frames }),
            };
        }
        catch
        {
            _session.Dispose();
            _runOptions.Dispose();
            throw;
        }
    }

    /// <summary>
    /// Threads das contas: metade dos núcleos físicos, de 1 a 4. A análise roda em silêncio, sem pressa
    /// (cerca de 0,6 s por trecho com 2 threads), e deixa CPU livre para o resto.
    /// </summary>
    public static int Threads() => Math.Clamp(CpuInfo.PhysicalCores() / 2, 1, 4);

    /// <summary>
    /// Roda os trechos do buffer, um por vez: lê a entrada de cada um e grava as batidas e os tempos fortes
    /// nos lugares dele. <paramref name="progress"/> recebe (trechos prontos, total) na thread da análise.
    /// Cancelar para entre um trecho e outro (ou no meio do modelo) com <see cref="OperationCanceledException"/>.
    /// </summary>
    public void Run(BeatBuffer buffer, Action<int, int>? progress, CancellationToken token)
    {
        var chunks = buffer.Chunks;
        progress?.Invoke(0, chunks);
        for (var chunk = 0; chunk < chunks; chunk++)
        {
            token.ThrowIfCancellationRequested();
            buffer.ReadInput(chunk, _input);
            RunModel(token);
            buffer.WriteOutputs(chunk, _beat, _downbeat);
            progress?.Invoke(chunk + 1, chunks);
        }
    }

    private void RunModel(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        _runOptions.Terminate = false;
        // Cancelar no meio do trecho: o ONNX Runtime para entre uma operação e outra.
        using var stop = token.Register(static state => ((RunOptions)state!).Terminate = true, _runOptions);
        try
        {
            _session.Run(_runOptions, InputNames, _inputValues, OutputNames, _outputValues);
        }
        catch (OnnxRuntimeException) when (token.IsCancellationRequested)
        {
            throw new OperationCanceledException(token);
        }
        token.ThrowIfCancellationRequested();
    }

    /// <summary>O tensor existe, é float32 e tem a forma [1, ...<paramref name="expected"/>] (lote 1 ou livre).</summary>
    private static void CheckShape(IReadOnlyDictionary<string, NodeMetadata> nodes, string name, params int[] expected)
    {
        if (!nodes.TryGetValue(name, out var node) || node.ElementType != typeof(float))
            throw new InvalidDataException($"Modelo de batidas sem o tensor \"{name}\".");
        var dims = node.Dimensions;
        if (dims.Length != expected.Length + 1 || dims[0] is not (-1 or 1) || !dims.AsSpan(1).SequenceEqual(expected))
            throw new InvalidDataException($"Modelo de batidas com formato inesperado em \"{name}\".");
    }

    public void Dispose()
    {
        foreach (var value in _inputValues) value.Dispose();
        foreach (var value in _outputValues) value.Dispose();
        _session.Dispose();
        _runOptions.Dispose();
    }
}

/// <summary>
/// O buffer compartilhado com a página (memória de fora do .NET), com chunks·1500·(128 + 2) float32:
/// primeiro as entradas (trecho, quadro, 128 faixas), depois as batidas (trecho, quadro) e por fim os
/// tempos fortes (trecho, quadro). Toda cópia é conferida: nada passa do buffer.
/// </summary>
internal sealed class BeatBuffer
{
    private const int InputLength = BeatModel.Frames * BeatModel.Bins;

    private readonly IntPtr _address;
    private readonly ulong _bytes;

    public BeatBuffer(IntPtr address, ulong bytes, int chunks)
    {
        if (address == IntPtr.Zero) throw new ArgumentException("Endereço nulo.", nameof(address));
        if (chunks < 1 || Bytes(chunks) > bytes)
            throw new ArgumentOutOfRangeException(nameof(chunks), "O buffer não cabe os trechos.");
        _address = address;
        _bytes = bytes;
        Chunks = chunks;
    }

    public int Chunks { get; }

    /// <summary>Bytes do buffer para <paramref name="chunks"/> trechos (o mesmo que a página calcula).</summary>
    public static ulong Bytes(int chunks) => (ulong)chunks * BeatModel.Frames * (BeatModel.Bins + 2) * sizeof(float);

    /// <summary>Copia a entrada do trecho (1500 quadros × 128 faixas) para <paramref name="input"/>.</summary>
    public void ReadInput(int chunk, float[] input)
    {
        Check(chunk, input, InputLength);
        Marshal.Copy(At((long)chunk * InputLength, InputLength), input, 0, InputLength);
    }

    /// <summary>Grava as batidas e os tempos fortes do trecho (1500 quadros cada) nos lugares deles.</summary>
    public void WriteOutputs(int chunk, float[] beat, float[] downbeat)
    {
        Check(chunk, beat, BeatModel.Frames);
        Check(chunk, downbeat, BeatModel.Frames);
        var beats = (long)Chunks * InputLength;
        var downbeats = beats + (long)Chunks * BeatModel.Frames;
        var offset = (long)chunk * BeatModel.Frames;
        Marshal.Copy(beat, 0, At(beats + offset, BeatModel.Frames), BeatModel.Frames);
        Marshal.Copy(downbeat, 0, At(downbeats + offset, BeatModel.Frames), BeatModel.Frames);
    }

    private void Check(int chunk, float[] values, int length)
    {
        if (chunk < 0 || chunk >= Chunks) throw new ArgumentOutOfRangeException(nameof(chunk), "Trecho fora do buffer.");
        if (values.Length != length) throw new ArgumentException("Array de tamanho errado.", nameof(values));
    }

    /// <summary>Endereço do valor <paramref name="first"/> (em float32), conferido: a cópia não passa do buffer.</summary>
    private IntPtr At(long first, int count)
    {
        if (first < 0 || count < 0) throw new ArgumentOutOfRangeException(nameof(first), "Cópia fora do buffer.");
        var offset = (ulong)first * sizeof(float);
        if (offset + (ulong)count * sizeof(float) > _bytes)
            throw new ArgumentOutOfRangeException(nameof(first), "Cópia fora do buffer.");
        return (nint)_address + checked((nint)offset);
    }
}
