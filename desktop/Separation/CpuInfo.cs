using System.Runtime.InteropServices;

namespace StageCue.Desktop.Separation;

/// <summary>Quantas threads a separação usa: núcleos físicos menos um (no mínimo 1).</summary>
internal static class CpuInfo
{
    private const int RelationProcessorCore = 0;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetLogicalProcessorInformationEx(int relationship, IntPtr buffer, ref uint length);

    /// <summary>Um núcleo fica livre para o Windows e a interface; os threads lógicos extras (HT) não entram.</summary>
    public static int SeparationThreads() => Math.Max(1, PhysicalCores() - 1);

    /// <summary>Núcleos físicos. Sem a informação do Windows, metade dos processadores lógicos.</summary>
    public static int PhysicalCores()
    {
        var fallback = Math.Max(1, Environment.ProcessorCount / 2);
        uint length = 0;
        GetLogicalProcessorInformationEx(RelationProcessorCore, IntPtr.Zero, ref length);
        if (length == 0 || length > 1 << 20) return fallback;
        var buffer = Marshal.AllocHGlobal((int)length);
        try
        {
            if (!GetLogicalProcessorInformationEx(RelationProcessorCore, buffer, ref length)) return fallback;
            // Registros de tamanho variável: { Relationship (int), Size (int), ... }, um por núcleo.
            int cores = 0, offset = 0;
            while (offset + 8 <= length)
            {
                var size = Marshal.ReadInt32(buffer, offset + 4);
                if (size <= 0) break;
                if (Marshal.ReadInt32(buffer, offset) == RelationProcessorCore) cores++;
                offset += size;
            }
            return cores > 0 ? cores : fallback;
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }
}
