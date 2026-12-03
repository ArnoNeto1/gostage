using System.Runtime.InteropServices;

namespace StageCue.Desktop.Separation;

/// <summary>
/// Áudio da separação em 4 planos de float32 (44,1 kHz), um depois do outro, cada um com
/// <see cref="Frames"/> amostras: 0 e 1 = mistura (esquerdo, direito) na entrada, instrumental na
/// saída; 2 e 3 = voz (esquerdo, direito) na saída. A separação grava cada trecho pronto por cima da
/// mistura que nenhum trecho seguinte lê mais: um buffer só serve de entrada e de saída.
/// </summary>
internal interface IPlanarAudio
{
    long Frames { get; }

    /// <summary>Copia <paramref name="count"/> amostras do plano (a partir de <paramref name="start"/>) para o array.</summary>
    void Read(int plane, long start, float[] destination, int destinationIndex, int count);

    /// <summary>Grava <paramref name="count"/> amostras do array no plano, a partir de <paramref name="start"/>.</summary>
    void Write(int plane, long start, float[] source, int sourceIndex, int count);
}

/// <summary>Os 4 planos numa memória de fora do .NET (o buffer compartilhado com a página).</summary>
internal sealed class UnmanagedPlanarAudio : IPlanarAudio
{
    public const int Planes = 4;

    private readonly IntPtr _address;
    private readonly ulong _bytes;

    public UnmanagedPlanarAudio(IntPtr address, ulong bytes, long frames)
    {
        if (address == IntPtr.Zero) throw new ArgumentException("Endereço nulo.", nameof(address));
        if (frames < 1 || (ulong)frames * Planes * sizeof(float) > bytes)
            throw new ArgumentOutOfRangeException(nameof(frames), "O buffer não cabe os 4 planos.");
        _address = address;
        _bytes = bytes;
        Frames = frames;
    }

    public long Frames { get; }

    public void Read(int plane, long start, float[] destination, int destinationIndex, int count) =>
        Marshal.Copy(At(plane, start, count), destination, destinationIndex, count);

    public void Write(int plane, long start, float[] source, int sourceIndex, int count) =>
        Marshal.Copy(source, sourceIndex, At(plane, start, count), count);

    /// <summary>Endereço conferido: nenhuma cópia passa do plano nem do buffer.</summary>
    private IntPtr At(int plane, long start, int count)
    {
        if (plane is < 0 or >= Planes || start < 0 || count < 0 || start + count > Frames)
            throw new ArgumentOutOfRangeException(nameof(start), "Trecho fora do áudio.");
        var offset = ((ulong)plane * (ulong)Frames + (ulong)start) * sizeof(float);
        if (offset + (ulong)count * sizeof(float) > _bytes) throw new ArgumentOutOfRangeException(nameof(count));
        return (nint)_address + checked((nint)offset);
    }
}

/// <summary>Os 4 planos em arrays do .NET (validação e testes).</summary>
internal sealed class ArrayPlanarAudio : IPlanarAudio
{
    private readonly float[][] _planes;

    public ArrayPlanarAudio(float[] left, float[] right)
    {
        if (left.Length == 0 || left.Length != right.Length) throw new ArgumentException("Canais vazios ou de tamanhos diferentes.");
        _planes = new[] { left, right, new float[left.Length], new float[left.Length] };
    }

    public long Frames => _planes[0].Length;

    public float[] Plane(int plane) => _planes[plane];

    public void Read(int plane, long start, float[] destination, int destinationIndex, int count) =>
        Array.Copy(_planes[plane], start, destination, destinationIndex, count);

    public void Write(int plane, long start, float[] source, int sourceIndex, int count) =>
        Array.Copy(source, sourceIndex, _planes[plane], start, count);
}
