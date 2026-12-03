namespace StageCue.Desktop.Separation;

/// <summary>Rascunho da STFT (um por thread).</summary>
internal sealed class StftScratch
{
    public StftScratch(RealFft fft)
    {
        Frame = new double[fft.Length];
        Re = new double[fft.Bins];
        Im = new double[fft.Bins];
        Fft = fft.CreateWorkspace();
    }

    public double[] Frame { get; }
    public double[] Re { get; }
    public double[] Im { get; }
    public FftWorkspace Fft { get; }
}

/// <summary>
/// STFT e iSTFT fora do modelo, como o UVR faz (torch.stft/istft com center=True): janela Hann
/// periódica, borda espelhada (reflect) de n_fft/2 dos dois lados e rfft sem escala; na volta, a soma
/// sobreposta dos quadros janelados dividida pela soma das janelas ao quadrado, sem as bordas.
/// O espectro fica no formato do modelo: [canal·2 + (0 = real, 1 = imaginária)][bin][quadro].
/// </summary>
internal sealed class Stft
{
    /// <summary>O UVR zera os 3 primeiros bins (abaixo de ~25 Hz) antes de entregar ao modelo.</summary>
    public const int ZeroedBins = 3;

    private readonly RealFft _fft;
    private readonly double[] _window;
    private readonly double[] _invEnvelope;

    public Stft(int nFft, int hop, int dimF, int frames)
    {
        if (nFft < 2 || nFft % 2 != 0) throw new ArgumentOutOfRangeException(nameof(nFft));
        if (hop < 1 || hop > nFft) throw new ArgumentOutOfRangeException(nameof(hop));
        if (dimF < 1 || dimF > nFft / 2 + 1) throw new ArgumentOutOfRangeException(nameof(dimF));
        if (frames < 2) throw new ArgumentOutOfRangeException(nameof(frames));
        NFft = nFft;
        Hop = hop;
        DimF = dimF;
        Frames = frames;
        ChunkSize = hop * (frames - 1);
        if (ChunkSize <= nFft / 2) throw new ArgumentException("Trecho curto demais para a borda espelhada.");
        _fft = new RealFft(nFft);
        _window = new double[nFft];
        for (var n = 0; n < nFft; n++) _window[n] = 0.5 - 0.5 * Math.Cos(2.0 * Math.PI * n / nFft);
        _invEnvelope = new double[ChunkSize];
        for (var m = 0; m < ChunkSize; m++)
        {
            // Posição na versão com borda: quadros t com t·hop ≤ p < t·hop + n_fft.
            var p = m + nFft / 2;
            var first = Math.Max(0, (p - nFft + hop) / hop);
            var last = Math.Min(frames - 1, p / hop);
            double sum = 0;
            for (var t = first; t <= last; t++)
            {
                var w = _window[p - t * hop];
                sum += w * w;
            }
            if (sum < 1e-11) throw new ArgumentException("Janelas sem sobreposição suficiente para a volta (NOLA).");
            _invEnvelope[m] = 1.0 / sum;
        }
    }

    public int NFft { get; }
    public int Hop { get; }
    public int DimF { get; }
    /// <summary>Quadros por trecho (dim_t do modelo).</summary>
    public int Frames { get; }
    /// <summary>Amostras por trecho: hop·(quadros − 1).</summary>
    public int ChunkSize { get; }
    /// <summary>Tamanho da soma sobreposta antes de tirar as bordas.</summary>
    public int OverlapLength => NFft + Hop * (Frames - 1);

    public StftScratch CreateScratch() => new(_fft);

    /// <summary>
    /// Quadro <paramref name="t"/> de um canal do trecho (<see cref="ChunkSize"/> amostras): janela sobre a
    /// borda espelhada, rfft e os bins [0, DimF) no tensor — os 3 primeiros zerados, como o UVR.
    /// </summary>
    public void Analyze(ReadOnlySpan<float> chunk, int channel, int t, Span<float> tensor, StftScratch scratch)
    {
        int start = t * Hop - NFft / 2, last = ChunkSize - 1;
        var frame = scratch.Frame;
        for (var n = 0; n < NFft; n++)
        {
            var i = start + n;
            if (i < 0) i = -i;
            else if (i > last) i = 2 * last - i;
            frame[n] = chunk[i] * _window[n];
        }
        _fft.Forward(frame, scratch.Re, scratch.Im, scratch.Fft);
        int reBase = 2 * channel * DimF * Frames, imBase = reBase + DimF * Frames;
        for (var f = 0; f < DimF; f++)
        {
            var keep = f >= ZeroedBins;
            tensor[reBase + f * Frames + t] = keep ? (float)scratch.Re[f] : 0f;
            tensor[imBase + f * Frames + t] = keep ? (float)scratch.Im[f] : 0f;
        }
    }

    /// <summary>
    /// Quadro <paramref name="t"/> de um canal de volta ao tempo: bins [0, DimF) do tensor (os de cima
    /// em zero), irfft e janela. Grava <see cref="NFft"/> amostras em <paramref name="frameOut"/>.
    /// </summary>
    public void Synthesize(ReadOnlySpan<float> tensor, int channel, int t, Span<double> frameOut, StftScratch scratch)
    {
        int reBase = 2 * channel * DimF * Frames, imBase = reBase + DimF * Frames;
        double[] re = scratch.Re, im = scratch.Im;
        for (var f = 0; f < DimF; f++)
        {
            re[f] = tensor[reBase + f * Frames + t];
            im[f] = tensor[imBase + f * Frames + t];
        }
        for (var f = DimF; f < re.Length; f++)
        {
            re[f] = 0;
            im[f] = 0;
        }
        _fft.Inverse(re, im, frameOut, scratch.Fft);
        for (var n = 0; n < NFft; n++) frameOut[n] *= _window[n];
    }

    /// <summary>
    /// Soma sobreposta dos quadros sintetizados de um canal (quadro t em [t·NFft, (t+1)·NFft)), dividida
    /// pelo envelope das janelas e sem as bordas: <see cref="ChunkSize"/> amostras em <paramref name="output"/>.
    /// <paramref name="sum"/> é rascunho com <see cref="OverlapLength"/> posições.
    /// </summary>
    public void OverlapAdd(ReadOnlySpan<double> frames, Span<double> sum, Span<double> output)
    {
        sum[..OverlapLength].Clear();
        for (var t = 0; t < Frames; t++)
        {
            var source = frames.Slice(t * NFft, NFft);
            var target = sum.Slice(t * Hop, NFft);
            for (var n = 0; n < NFft; n++) target[n] += source[n];
        }
        var half = NFft / 2;
        for (var m = 0; m < ChunkSize; m++) output[m] = sum[half + m] * _invEnvelope[m];
    }
}
