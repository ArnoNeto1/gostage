using System.Diagnostics;
using System.Runtime.InteropServices;

namespace StageCue.Desktop.Separation;

/// <summary>
/// O que a separação pergunta e muda no Windows: a memória física livre e a prioridade do processo.
/// Nada aqui lança exceção: sem a informação ou sem permissão, a separação segue como estava.
/// </summary>
internal static class SystemResources
{
    /// <summary>Memória física disponível agora (bytes); <c>null</c> se o Windows não informar.</summary>
    public static ulong? AvailablePhysicalMemory()
    {
        var status = new MemoryStatusEx { Length = (uint)Marshal.SizeOf<MemoryStatusEx>() };
        return GlobalMemoryStatusEx(ref status) ? status.AvailPhys : null;
    }

    /// <summary>
    /// Durante a separação, o processo todo fica com prioridade abaixo do normal: as threads do ONNX
    /// Runtime e do Parallel.For nascem com a prioridade do processo (baixar só a da thread da separação
    /// não bastava). O som toca nos processos do WebView2, que continuam com a prioridade deles. Devolve
    /// a prioridade de antes, para voltar a ela no fim; <c>null</c> = nada mudou.
    /// </summary>
    public static ProcessPriorityClass? LowerProcessPriority()
    {
        try
        {
            using var process = Process.GetCurrentProcess();
            var before = process.PriorityClass;
            if (before is ProcessPriorityClass.BelowNormal or ProcessPriorityClass.Idle) return null;
            process.PriorityClass = ProcessPriorityClass.BelowNormal;
            return before;
        }
        catch (Exception)
        {
            return null; // sem permissão para mudar (raro): separa assim mesmo
        }
    }

    /// <summary>Fim da separação: o processo volta à prioridade de antes (a normal).</summary>
    public static void RestoreProcessPriority(ProcessPriorityClass? before)
    {
        if (before is null) return;
        try
        {
            using var process = Process.GetCurrentProcess();
            process.PriorityClass = before.Value;
        }
        catch (Exception)
        {
            // Sem permissão para mudar (raro): o WebView2 recriado ainda passa pelo EnsureNormalPriority.
        }
    }

    /// <summary>
    /// Antes de recriar o WebView2: o processo volta pelo menos à prioridade normal. Os processos novos
    /// do WebView2 (onde o som toca) herdam a prioridade deste ao nascer; se o motor cair no meio de uma
    /// separação, eles não podem nascer com a prioridade baixa dela.
    /// </summary>
    public static void EnsureNormalPriority()
    {
        try
        {
            using var process = Process.GetCurrentProcess();
            if (process.PriorityClass is ProcessPriorityClass.BelowNormal or ProcessPriorityClass.Idle)
                process.PriorityClass = ProcessPriorityClass.Normal;
        }
        catch (Exception)
        {
            // Sem permissão para mudar (raro): segue com a que estiver.
        }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx status);

    /// <summary>MEMORYSTATUSEX do Windows (GlobalMemoryStatusEx).</summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatusEx
    {
        public uint Length;
        public uint MemoryLoad;
        public ulong TotalPhys;
        public ulong AvailPhys;
        public ulong TotalPageFile;
        public ulong AvailPageFile;
        public ulong TotalVirtual;
        public ulong AvailVirtual;
        public ulong AvailExtendedVirtual;
    }
}
