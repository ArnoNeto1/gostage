namespace StageCue.Desktop.Separation;

/// <summary>Rascunho de uma FFT (um por thread): nada é alocado durante as contas.</summary>
internal sealed class FftWorkspace
{
    public FftWorkspace(int complexLength)
    {
        Re = new double[complexLength];
        Im = new double[complexLength];
        WorkRe = new double[complexLength];
        WorkIm = new double[complexLength];
    }

    public double[] Re { get; }
    public double[] Im { get; }
    public double[] WorkRe { get; }
    public double[] WorkIm { get; }
}

/// <summary>
/// FFT complexa de raiz mista (Stockham, que já sai na ordem natural), com etapas de raiz 2, 3, 4 e 5
/// e, mais devagar, de qualquer outro primo. O modelo da separação usa n_fft = 5120 (2¹⁰·5), que não é
/// potência de 2. Contas em double. A instância é imutável: várias threads podem usá-la ao mesmo
/// tempo, cada uma com o próprio rascunho.
/// </summary>
internal sealed class ComplexFft
{
    private const double Sin60 = 0.86602540378443864676;
    private const double Cos72 = 0.30901699437494742410;
    private const double Cos144 = -0.80901699437494742410;
    private const double Sin72 = 0.95105651629515357212;
    private const double Sin144 = 0.58778525229247312917;

    private readonly Stage[] _stages;

    public ComplexFft(int length)
    {
        if (length < 1) throw new ArgumentOutOfRangeException(nameof(length));
        Length = length;
        var stages = new List<Stage>();
        int n = length, stride = 1;
        foreach (var radix in Factor(length))
        {
            stages.Add(new Stage(radix, n, stride));
            n /= radix;
            stride *= radix;
        }
        _stages = stages.ToArray();
    }

    public int Length { get; }

    /// <summary>Fatores na ordem das etapas: 4 primeiro (menos etapas), depois 2, 3, 5 e outros primos.</summary>
    internal static List<int> Factor(int n)
    {
        var factors = new List<int>();
        while (n % 4 == 0)
        {
            factors.Add(4);
            n /= 4;
        }
        if (n % 2 == 0)
        {
            factors.Add(2);
            n /= 2;
        }
        var p = 3;
        while (n > 1)
        {
            if (n % p == 0)
            {
                factors.Add(p);
                n /= p;
            }
            else if (p * p > n)
            {
                factors.Add(n); // o que sobrou é primo
                n = 1;
            }
            else
            {
                p += 2;
            }
        }
        return factors;
    }

    /// <summary>
    /// DFT direta, sem escala: X[k] = Σ x[n]·e^(−2πi·kn/N). Entra e sai em (re, im); (workRe, workIm)
    /// são rascunho do mesmo tamanho.
    /// </summary>
    public void Forward(Span<double> re, Span<double> im, Span<double> workRe, Span<double> workIm)
    {
        if (re.Length < Length || im.Length < Length || workRe.Length < Length || workIm.Length < Length)
            throw new ArgumentException("Buffers menores que o tamanho da FFT.");
        Span<double> xr = re, xi = im, yr = workRe, yi = workIm;
        var inWork = false;
        foreach (var stage in _stages)
        {
            Run(stage, xr, xi, yr, yi);
            var tr = xr;
            xr = yr;
            yr = tr;
            var ti = xi;
            xi = yi;
            yi = ti;
            inWork = !inWork;
        }
        if (inWork)
        {
            xr[..Length].CopyTo(re);
            xi[..Length].CopyTo(im);
        }
    }

    private static void Run(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        switch (st.Radix)
        {
            case 2: Radix2(st, xr, xi, yr, yi); break;
            case 3: Radix3(st, xr, xi, yr, yi); break;
            case 4: Radix4(st, xr, xi, yr, yi); break;
            case 5: Radix5(st, xr, xi, yr, yi); break;
            default: Generic(st, xr, xi, yr, yi); break;
        }
    }

    // Em cada etapa (comprimento n, raiz p, m = n/p, passo s): para j < m e q < s, as entradas
    // a_r = x[q + s·(j + r·m)] viram a DFT de p pontos b_k, gravada em y[q + s·(p·j + k)] já
    // multiplicada por e^(−2πi·jk/n).

    private static void Radix2(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        int s = st.Stride, m = st.Count;
        for (var j = 0; j < m; j++)
        {
            double wr = st.TwRe[j], wi = st.TwIm[j];
            int i0 = s * j, i1 = i0 + s * m, o0 = 2 * s * j, o1 = o0 + s;
            for (var q = 0; q < s; q++)
            {
                double ar = xr[i0 + q], ai = xi[i0 + q], br = xr[i1 + q], bi = xi[i1 + q];
                yr[o0 + q] = ar + br;
                yi[o0 + q] = ai + bi;
                double dr = ar - br, di = ai - bi;
                yr[o1 + q] = dr * wr - di * wi;
                yi[o1 + q] = dr * wi + di * wr;
            }
        }
    }

    private static void Radix3(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        int s = st.Stride, m = st.Count;
        for (var j = 0; j < m; j++)
        {
            double w1r = st.TwRe[2 * j], w1i = st.TwIm[2 * j], w2r = st.TwRe[2 * j + 1], w2i = st.TwIm[2 * j + 1];
            int i0 = s * j, i1 = i0 + s * m, i2 = i1 + s * m, o0 = 3 * s * j, o1 = o0 + s, o2 = o1 + s;
            for (var q = 0; q < s; q++)
            {
                double a0r = xr[i0 + q], a0i = xi[i0 + q];
                double sr = xr[i1 + q] + xr[i2 + q], si = xi[i1 + q] + xi[i2 + q];
                double dr = xr[i1 + q] - xr[i2 + q], di = xi[i1 + q] - xi[i2 + q];
                double mr = a0r - 0.5 * sr, mi = a0i - 0.5 * si;
                double b1r = mr + Sin60 * di, b1i = mi - Sin60 * dr;
                double b2r = mr - Sin60 * di, b2i = mi + Sin60 * dr;
                yr[o0 + q] = a0r + sr;
                yi[o0 + q] = a0i + si;
                yr[o1 + q] = b1r * w1r - b1i * w1i;
                yi[o1 + q] = b1r * w1i + b1i * w1r;
                yr[o2 + q] = b2r * w2r - b2i * w2i;
                yi[o2 + q] = b2r * w2i + b2i * w2r;
            }
        }
    }

    private static void Radix4(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        int s = st.Stride, m = st.Count;
        for (var j = 0; j < m; j++)
        {
            double w1r = st.TwRe[3 * j], w1i = st.TwIm[3 * j];
            double w2r = st.TwRe[3 * j + 1], w2i = st.TwIm[3 * j + 1];
            double w3r = st.TwRe[3 * j + 2], w3i = st.TwIm[3 * j + 2];
            int i0 = s * j, i1 = i0 + s * m, i2 = i1 + s * m, i3 = i2 + s * m;
            int o0 = 4 * s * j, o1 = o0 + s, o2 = o1 + s, o3 = o2 + s;
            for (var q = 0; q < s; q++)
            {
                double a0r = xr[i0 + q], a0i = xi[i0 + q], a1r = xr[i1 + q], a1i = xi[i1 + q];
                double a2r = xr[i2 + q], a2i = xi[i2 + q], a3r = xr[i3 + q], a3i = xi[i3 + q];
                double t0r = a0r + a2r, t0i = a0i + a2i, t1r = a0r - a2r, t1i = a0i - a2i;
                double t2r = a1r + a3r, t2i = a1i + a3i, t3r = a1r - a3r, t3i = a1i - a3i;
                double b1r = t1r + t3i, b1i = t1i - t3r;
                double b2r = t0r - t2r, b2i = t0i - t2i;
                double b3r = t1r - t3i, b3i = t1i + t3r;
                yr[o0 + q] = t0r + t2r;
                yi[o0 + q] = t0i + t2i;
                yr[o1 + q] = b1r * w1r - b1i * w1i;
                yi[o1 + q] = b1r * w1i + b1i * w1r;
                yr[o2 + q] = b2r * w2r - b2i * w2i;
                yi[o2 + q] = b2r * w2i + b2i * w2r;
                yr[o3 + q] = b3r * w3r - b3i * w3i;
                yi[o3 + q] = b3r * w3i + b3i * w3r;
            }
        }
    }

    private static void Radix5(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        int s = st.Stride, m = st.Count;
        for (var j = 0; j < m; j++)
        {
            var w = 4 * j;
            double w1r = st.TwRe[w], w1i = st.TwIm[w], w2r = st.TwRe[w + 1], w2i = st.TwIm[w + 1];
            double w3r = st.TwRe[w + 2], w3i = st.TwIm[w + 2], w4r = st.TwRe[w + 3], w4i = st.TwIm[w + 3];
            int i0 = s * j, i1 = i0 + s * m, i2 = i1 + s * m, i3 = i2 + s * m, i4 = i3 + s * m;
            int o0 = 5 * s * j, o1 = o0 + s, o2 = o1 + s, o3 = o2 + s, o4 = o3 + s;
            for (var q = 0; q < s; q++)
            {
                double a0r = xr[i0 + q], a0i = xi[i0 + q];
                double t1r = xr[i1 + q] + xr[i4 + q], t1i = xi[i1 + q] + xi[i4 + q];
                double t2r = xr[i2 + q] + xr[i3 + q], t2i = xi[i2 + q] + xi[i3 + q];
                double t3r = xr[i1 + q] - xr[i4 + q], t3i = xi[i1 + q] - xi[i4 + q];
                double t4r = xr[i2 + q] - xr[i3 + q], t4i = xi[i2 + q] - xi[i3 + q];
                double m1r = a0r + Cos72 * t1r + Cos144 * t2r, m1i = a0i + Cos72 * t1i + Cos144 * t2i;
                double m2r = a0r + Cos144 * t1r + Cos72 * t2r, m2i = a0i + Cos144 * t1i + Cos72 * t2i;
                double n1r = Sin72 * t3r + Sin144 * t4r, n1i = Sin72 * t3i + Sin144 * t4i;
                double n2r = Sin144 * t3r - Sin72 * t4r, n2i = Sin144 * t3i - Sin72 * t4i;
                double b1r = m1r + n1i, b1i = m1i - n1r; // m1 − i·n1
                double b4r = m1r - n1i, b4i = m1i + n1r; // m1 + i·n1
                double b2r = m2r + n2i, b2i = m2i - n2r; // m2 − i·n2
                double b3r = m2r - n2i, b3i = m2i + n2r; // m2 + i·n2
                yr[o0 + q] = a0r + t1r + t2r;
                yi[o0 + q] = a0i + t1i + t2i;
                yr[o1 + q] = b1r * w1r - b1i * w1i;
                yi[o1 + q] = b1r * w1i + b1i * w1r;
                yr[o2 + q] = b2r * w2r - b2i * w2i;
                yi[o2 + q] = b2r * w2i + b2i * w2r;
                yr[o3 + q] = b3r * w3r - b3i * w3i;
                yi[o3 + q] = b3r * w3i + b3i * w3r;
                yr[o4 + q] = b4r * w4r - b4i * w4i;
                yi[o4 + q] = b4r * w4i + b4i * w4r;
            }
        }
    }

    /// <summary>Raiz prima qualquer (p > 5): DFT direta de p pontos, O(p²) — correta, só mais lenta.</summary>
    private static void Generic(Stage st, ReadOnlySpan<double> xr, ReadOnlySpan<double> xi, Span<double> yr, Span<double> yi)
    {
        int p = st.Radix, s = st.Stride, m = st.Count;
        var rootRe = st.RootRe!;
        var rootIm = st.RootIm!;
        Span<double> ar = p <= 64 ? stackalloc double[p] : new double[p];
        Span<double> ai = p <= 64 ? stackalloc double[p] : new double[p];
        for (var j = 0; j < m; j++)
        {
            for (var q = 0; q < s; q++)
            {
                for (var r = 0; r < p; r++)
                {
                    ar[r] = xr[q + s * (j + r * m)];
                    ai[r] = xi[q + s * (j + r * m)];
                }
                for (var k = 0; k < p; k++)
                {
                    double br = 0, bi = 0;
                    for (var r = 0; r < p; r++)
                    {
                        var e = r * k % p;
                        br += ar[r] * rootRe[e] - ai[r] * rootIm[e];
                        bi += ar[r] * rootIm[e] + ai[r] * rootRe[e];
                    }
                    var o = q + s * (p * j + k);
                    if (k == 0)
                    {
                        yr[o] = br;
                        yi[o] = bi;
                    }
                    else
                    {
                        double wr = st.TwRe[j * (p - 1) + k - 1], wi = st.TwIm[j * (p - 1) + k - 1];
                        yr[o] = br * wr - bi * wi;
                        yi[o] = br * wi + bi * wr;
                    }
                }
            }
        }
    }

    private sealed class Stage
    {
        public Stage(int radix, int length, int stride)
        {
            Radix = radix;
            Stride = stride;
            Count = length / radix;
            TwRe = new double[Count * (radix - 1)];
            TwIm = new double[Count * (radix - 1)];
            for (var j = 0; j < Count; j++)
            {
                for (var k = 1; k < radix; k++)
                {
                    // Ângulo reduzido (j·k mod n) antes do seno/cosseno: mais precisão nos índices altos.
                    var angle = -2.0 * Math.PI * ((long)j * k % length) / length;
                    TwRe[j * (radix - 1) + k - 1] = Math.Cos(angle);
                    TwIm[j * (radix - 1) + k - 1] = Math.Sin(angle);
                }
            }
            if (radix is 2 or 3 or 4 or 5) return;
            RootRe = new double[radix];
            RootIm = new double[radix];
            for (var e = 0; e < radix; e++)
            {
                var angle = -2.0 * Math.PI * e / radix;
                RootRe[e] = Math.Cos(angle);
                RootIm[e] = Math.Sin(angle);
            }
        }

        public int Radix { get; }
        public int Stride { get; }
        /// <summary>m = n/p: quantas DFTs de p pontos cada posição q faz nesta etapa.</summary>
        public int Count { get; }
        /// <summary>[j·(p−1) + k−1] = e^(−2πi·jk/n), para j &lt; m e 1 ≤ k &lt; p.</summary>
        public double[] TwRe { get; }
        public double[] TwIm { get; }
        public double[]? RootRe { get; }
        public double[]? RootIm { get; }
    }
}

/// <summary>
/// FFT de sinal real de tamanho N par, por uma FFT complexa de N/2 pontos (as amostras pares e ímpares
/// viram a parte real e a imaginária). Mesmas convenções do numpy/PyTorch: rfft sem escala e irfft com
/// 1/N, ignorando a parte imaginária dos bins 0 e N/2.
/// </summary>
internal sealed class RealFft
{
    private readonly ComplexFft _fft;
    private readonly double[] _wRe;
    private readonly double[] _wIm;

    public RealFft(int length)
    {
        if (length < 2 || length % 2 != 0) throw new ArgumentOutOfRangeException(nameof(length), "A FFT real precisa de tamanho par.");
        Length = length;
        _fft = new ComplexFft(length / 2);
        _wRe = new double[length / 2 + 1];
        _wIm = new double[length / 2 + 1];
        for (var k = 0; k <= length / 2; k++)
        {
            var angle = -2.0 * Math.PI * k / length;
            _wRe[k] = Math.Cos(angle);
            _wIm[k] = Math.Sin(angle);
        }
    }

    /// <summary>N, o tamanho do sinal.</summary>
    public int Length { get; }

    /// <summary>Bins de 0 a N/2.</summary>
    public int Bins => Length / 2 + 1;

    public FftWorkspace CreateWorkspace() => new(Length / 2);

    /// <summary>x (N amostras) → bins 0..N/2 em (re, im).</summary>
    public void Forward(ReadOnlySpan<double> x, Span<double> re, Span<double> im, FftWorkspace ws)
    {
        var m = Length / 2;
        double[] zr = ws.Re, zi = ws.Im;
        for (var n = 0; n < m; n++)
        {
            zr[n] = x[2 * n];
            zi[n] = x[2 * n + 1];
        }
        _fft.Forward(zr, zi, ws.WorkRe, ws.WorkIm);
        re[0] = zr[0] + zi[0];
        im[0] = 0;
        re[m] = zr[0] - zi[0];
        im[m] = 0;
        for (var k = 1; k < m; k++)
        {
            // Z[k] e conj(Z[m−k]) separam as transformadas das amostras pares (Xe) e ímpares (Xo).
            double ar = zr[k], ai = zi[k], br = zr[m - k], bi = -zi[m - k];
            double er = 0.5 * (ar + br), ei = 0.5 * (ai + bi);
            double cr = 0.5 * (ai - bi), ci = -0.5 * (ar - br); // Xo = −i·(a − b)/2
            double wr = _wRe[k], wi = _wIm[k];
            re[k] = er + cr * wr - ci * wi;
            im[k] = ei + cr * wi + ci * wr;
        }
    }

    /// <summary>Bins 0..N/2 → x (N amostras), com a escala 1/N (ida e volta devolvem o sinal).</summary>
    public void Inverse(ReadOnlySpan<double> re, ReadOnlySpan<double> im, Span<double> x, FftWorkspace ws)
    {
        var m = Length / 2;
        double[] zr = ws.Re, zi = ws.Im;
        // Bin 0 e bin N/2 entram só com a parte real (como o irfft).
        zr[0] = 0.5 * (re[0] + re[m]);
        zi[0] = -0.5 * (re[0] - re[m]); // já conjugado para a volta (ver abaixo)
        for (var k = 1; k < m; k++)
        {
            double ar = re[k], ai = im[k], br = re[m - k], bi = -im[m - k];
            double er = 0.5 * (ar + br), ei = 0.5 * (ai + bi);
            double dr = 0.5 * (ar - br), di = 0.5 * (ai - bi);
            double wr = _wRe[k], wi = -_wIm[k]; // e^(+2πi·k/N)
            double cr = dr * wr - di * wi, ci = dr * wi + di * wr;
            // Z = Xe + i·Xo, conjugado: a volta é conj(FFT(conj(Z)))/m.
            zr[k] = er - ci;
            zi[k] = -(ei + cr);
        }
        _fft.Forward(zr, zi, ws.WorkRe, ws.WorkIm);
        var scale = 1.0 / m;
        for (var n = 0; n < m; n++)
        {
            x[2 * n] = zr[n] * scale;
            x[2 * n + 1] = -zi[n] * scale;
        }
    }
}
