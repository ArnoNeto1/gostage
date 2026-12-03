using System.Collections.Concurrent;
using Microsoft.ML.OnnxRuntime;

namespace StageCue.Desktop.Separation;

/// <summary>Parâmetros de um modelo MDX-Net do UVR (model_data_new.json, indexado pelo hash do arquivo).</summary>
internal sealed record SeparationModel(string FileName, long FileBytes, int NFft, int Hop, int DimF, int DimT, double Compensate)
{
    /// <summary>
    /// UVR-MDX-NET-Inst_HQ_4, da equipe do Ultimate Vocal Remover (UVR), licença MIT. Hash do UVR (MD5
    /// dos últimos 10 000 KiB do arquivo) 0f2a6bc5b49d87d64728ee40e23bceb1 → compensate 1.019,
    /// mdx_dim_f_set 2560, mdx_dim_t_set 8 (2⁸ = 256 quadros), mdx_n_fft_scale_set 5120. A saída do
    /// modelo é o instrumental.
    /// </summary>
    public static SeparationModel InstHq4 { get; } = new("UVR-MDX-NET-Inst_HQ_4.onnx", 59_074_342, 5120, 1024, 2560, 256, 1.019);
}

/// <summary>
/// Separação de voz e instrumental com um modelo MDX-Net do UVR, na CPU, como o UVR faz: a mistura
/// ganha n_fft/2 zeros no começo (e zeros no fim até fechar os trechos), é cortada em trechos de
/// hop·(dim_t − 1) amostras que avançam (trecho − n_fft) por vez, cada trecho passa por STFT → modelo →
/// iSTFT e é somado com uma janela Hann do tamanho dele; a soma ponderada dividida pela soma das janelas
/// é o instrumental, que sai × compensação. A voz é a mistura menos o instrumental. Cada trecho pronto
/// já vai para o buffer de saída: a memória extra não cresce com a duração.
/// </summary>
internal sealed class StemSeparator : IDisposable
{
    public const int SampleRate = 44100;
    private const int Channels = 2;

    private static readonly string[] InputNames = { "input" };
    private static readonly string[] OutputNames = { "output" };

    private readonly SeparationModel _model;
    private readonly Stft _stft;
    private readonly InferenceSession _session;
    private readonly RunOptions _runOptions = new();
    private readonly float[] _input;
    private readonly float[] _output;
    private readonly OrtValue[] _inputValues;
    private readonly OrtValue[] _outputValues;
    private readonly ParallelOptions _parallel;
    private readonly ConcurrentBag<StftScratch> _scratch = new();

    /// <summary>Carrega o modelo (alguns segundos). <paramref name="threads"/> = threads de CPU das contas.</summary>
    public StemSeparator(string modelPath, SeparationModel model, int threads)
    {
        var file = new FileInfo(modelPath);
        if (!file.Exists) throw new FileNotFoundException("Modelo da separação não encontrado.", modelPath);
        if (file.Length != model.FileBytes)
            throw new InvalidDataException($"Modelo da separação com tamanho inesperado ({file.Length} bytes).");
        _model = model;
        Threads = Math.Max(1, threads);
        _stft = new Stft(model.NFft, model.Hop, model.DimF, model.DimT);
        _parallel = new ParallelOptions { MaxDegreeOfParallelism = Threads };

        // O ONNX Runtime oficial para Windows vem com a telemetria ligada (eventos do Windows): desligada
        // antes de criar a sessão. O StageCue não coleta nem envia nada.
        OrtEnv.Instance().DisableTelemetryEvents();

        using (var options = new SessionOptions())
        {
            options.IntraOpNumThreads = Threads;
            options.InterOpNumThreads = 1;
            options.ExecutionMode = ExecutionMode.ORT_SEQUENTIAL;
            options.GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL;
            // Sem arena e sem plano de memória: o pico das camadas cai de ~2,2 GB para ~1 GB e a memória
            // volta ao Windows ao fim de cada trecho, com a mesma velocidade (medido com este modelo).
            options.EnableCpuMemArena = false;
            options.EnableMemoryPattern = false;
            // Sem espera ativa: entre um trecho e outro as threads do ONNX Runtime dormem e soltam a CPU.
            options.AddSessionConfigEntry("session.intra_op.allow_spinning", "0");
            _session = new InferenceSession(modelPath, options);
        }
        try
        {
            CheckShape(_session.InputMetadata, InputNames[0]);
            CheckShape(_session.OutputMetadata, OutputNames[0]);
            long[] shape = { 1, 2 * Channels, model.DimF, model.DimT };
            _input = new float[2 * Channels * model.DimF * model.DimT];
            _output = new float[_input.Length];
            _inputValues = new[] { OrtValue.CreateTensorValueFromMemory(_input, shape) };
            _outputValues = new[] { OrtValue.CreateTensorValueFromMemory(_output, shape) };
        }
        catch
        {
            _session.Dispose();
            _runOptions.Dispose();
            throw;
        }
    }

    public int Threads { get; }

    /// <summary>Quantos trechos (passos de progresso) um áudio de <paramref name="frames"/> amostras leva.</summary>
    public int SegmentCount(long frames)
    {
        var step = _stft.ChunkSize - _model.NFft;
        return (int)((frames + _model.NFft / 2 + step - 1) / step);
    }

    /// <summary>
    /// Separa o áudio dos planos 0–1 (mistura): o instrumental fica nos planos 0–1 e a voz nos 2–3.
    /// <paramref name="progress"/> recebe (trechos prontos, total) na thread da separação. Cancelar
    /// interrompe o modelo no meio do trecho e lança <see cref="OperationCanceledException"/>.
    /// </summary>
    public void Separate(IPlanarAudio audio, Action<int, int>? progress, CancellationToken token)
    {
        var frames = audio.Frames;
        if (frames < 1) throw new ArgumentOutOfRangeException(nameof(audio), "Áudio vazio.");
        int nFft = _model.NFft, trim = nFft / 2, chunk = _stft.ChunkSize, step = chunk - nFft;
        var generated = chunk - 2 * trim; // o UVR completa a mistura até um múltiplo disto (+ borda)
        var total = trim + frames + (generated + trim - frames % generated);
        var outputEnd = trim + frames;
        var segments = SegmentCount(frames);

        var mix = new[] { new float[chunk], new float[chunk] };
        var synthesized = new[] { new double[_stft.Frames * nFft], new double[_stft.Frames * nFft] };
        var overlap = new double[_stft.OverlapLength];
        var restored = new[] { new double[chunk], new double[chunk] };
        var sum = new[] { new double[chunk], new double[chunk] };
        var weight = new double[chunk];
        var block = new EmitBuffers(step);
        var fullWindow = SymmetricHann(chunk);

        progress?.Invoke(0, segments);
        for (var index = 0; index < segments; index++)
        {
            token.ThrowIfCancellationRequested();
            var start = (long)index * step;
            var actual = (int)Math.Min(chunk, total - start);
            var window = actual == chunk ? fullWindow : SymmetricHann(actual);

            ReadChunk(audio, start - trim, actual, mix);
            Analyze(mix);
            RunModel(token);
            Synthesize(synthesized, overlap, restored);
            for (var c = 0; c < Channels; c++)
            {
                double[] target = sum[c], source = restored[c];
                for (var i = 0; i < actual; i++) target[i] += source[i] * window[i];
            }
            for (var i = 0; i < actual; i++) weight[i] += window[i];

            // Nenhum trecho seguinte alcança antes de start + step: esta parte já é a saída final.
            long from = Math.Max(start, trim), to = Math.Min(start + step, outputEnd);
            if (to > from) Emit(audio, sum, weight, (int)(from - start), from - trim, (int)(to - from), block);
            Shift(sum, weight, step);
            progress?.Invoke(index + 1, segments);
        }
    }

    /// <summary>Trecho da mistura com o deslocamento do UVR: zeros antes do começo e depois do fim.</summary>
    private static void ReadChunk(IPlanarAudio audio, long firstFrame, int actual, float[][] mix)
    {
        var low = (int)Math.Max(0, -firstFrame);
        var high = (int)Math.Min(actual, audio.Frames - firstFrame);
        for (var c = 0; c < Channels; c++)
        {
            Array.Clear(mix[c]);
            if (high > low) audio.Read(c, firstFrame + low, mix[c], low, high - low);
        }
    }

    private void Analyze(float[][] mix)
    {
        var frames = _stft.Frames;
        Parallel.For(0, Channels * frames, _parallel, RentScratch, (job, _, scratch) =>
        {
            _stft.Analyze(mix[job / frames], job / frames, job % frames, _input, scratch);
            return scratch;
        }, ReturnScratch);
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

    private void Synthesize(double[][] synthesized, double[] overlap, double[][] restored)
    {
        int frames = _stft.Frames, nFft = _model.NFft;
        Parallel.For(0, Channels * frames, _parallel, RentScratch, (job, _, scratch) =>
        {
            int c = job / frames, t = job % frames;
            _stft.Synthesize(_output, c, t, synthesized[c].AsSpan(t * nFft, nFft), scratch);
            return scratch;
        }, ReturnScratch);
        for (var c = 0; c < Channels; c++) _stft.OverlapAdd(synthesized[c], overlap, restored[c]);
    }

    /// <summary>
    /// Grava a parte pronta: instrumental = soma ponderada ÷ soma das janelas × compensação (planos 0–1,
    /// por cima da mistura) e voz = mistura − instrumental (planos 2–3).
    /// </summary>
    private void Emit(IPlanarAudio audio, double[][] sum, double[] weight, int offset, long firstFrame, int count, EmitBuffers b)
    {
        audio.Read(0, firstFrame, b.MixLeft, 0, count);
        audio.Read(1, firstFrame, b.MixRight, 0, count);
        var compensate = _model.Compensate;
        double[] left = sum[0], right = sum[1];
        for (var i = 0; i < count; i++)
        {
            var w = weight[offset + i];
            var scale = w > 0 ? compensate / w : 0;
            double l = left[offset + i] * scale, r = right[offset + i] * scale;
            b.InstrumentalLeft[i] = (float)l;
            b.InstrumentalRight[i] = (float)r;
            b.VocalLeft[i] = (float)(b.MixLeft[i] - l);
            b.VocalRight[i] = (float)(b.MixRight[i] - r);
        }
        audio.Write(0, firstFrame, b.InstrumentalLeft, 0, count);
        audio.Write(1, firstFrame, b.InstrumentalRight, 0, count);
        audio.Write(2, firstFrame, b.VocalLeft, 0, count);
        audio.Write(3, firstFrame, b.VocalRight, 0, count);
    }

    /// <summary>Anda os acumuladores um passo: o que sobra (a sobreposição com o próximo trecho) vai para o começo.</summary>
    private static void Shift(double[][] sum, double[] weight, int step)
    {
        foreach (var array in new[] { sum[0], sum[1], weight })
        {
            var keep = array.Length - step;
            Array.Copy(array, step, array, 0, keep);
            Array.Clear(array, keep, step);
        }
    }

    /// <summary>Janela Hann simétrica (np.hanning), a mesma que o UVR usa para somar os trechos.</summary>
    private static double[] SymmetricHann(int length)
    {
        var window = new double[length];
        if (length == 1)
        {
            window[0] = 1;
            return window;
        }
        for (var n = 0; n < length; n++) window[n] = 0.5 - 0.5 * Math.Cos(2.0 * Math.PI * n / (length - 1));
        return window;
    }

    private void CheckShape(IReadOnlyDictionary<string, NodeMetadata> nodes, string name)
    {
        if (!nodes.TryGetValue(name, out var node) || node.ElementType != typeof(float))
            throw new InvalidDataException($"Modelo da separação sem o tensor \"{name}\".");
        var dims = node.Dimensions;
        var expected = new[] { 2 * Channels, _model.DimF, _model.DimT };
        if (dims.Length != 4 || dims[0] is not (-1 or 1) || !dims.AsSpan(1).SequenceEqual(expected))
            throw new InvalidDataException($"Modelo da separação com formato inesperado em \"{name}\".");
    }

    private StftScratch RentScratch() => _scratch.TryTake(out var scratch) ? scratch : _stft.CreateScratch();

    private void ReturnScratch(StftScratch scratch) => _scratch.Add(scratch);

    public void Dispose()
    {
        foreach (var value in _inputValues) value.Dispose();
        foreach (var value in _outputValues) value.Dispose();
        _session.Dispose();
        _runOptions.Dispose();
    }

    private sealed class EmitBuffers
    {
        public EmitBuffers(int length)
        {
            MixLeft = new float[length];
            MixRight = new float[length];
            InstrumentalLeft = new float[length];
            InstrumentalRight = new float[length];
            VocalLeft = new float[length];
            VocalRight = new float[length];
        }

        public float[] MixLeft { get; }
        public float[] MixRight { get; }
        public float[] InstrumentalLeft { get; }
        public float[] InstrumentalRight { get; }
        public float[] VocalLeft { get; }
        public float[] VocalRight { get; }
    }
}
