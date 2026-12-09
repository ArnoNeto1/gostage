using System.Collections.Concurrent;
using System.Runtime.InteropServices;

namespace GoStage.Desktop.Midi;

/// <summary>
/// Entradas MIDI pela API do próprio Windows (winmm), sem biblioteca. O MIDI do navegador (Web MIDI) é
/// negado pelo WebView2 sem perguntar, por isso o host lê aqui. O callback roda numa thread do Windows:
/// só repassa, sem travar e sem lançar.
/// </summary>
internal sealed class WinMidi : IMidiSource
{
    private const uint CallbackFunction = 0x00030000;
    private const uint MimData = 0x3C3;
    private const int MmSysErrNoError = 0;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct MidiInCaps
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwSupport;
    }

    private delegate void MidiInProc(IntPtr hMidiIn, uint wMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2);

    [DllImport("winmm.dll")]
    private static extern uint midiInGetNumDevs();

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern int midiInGetDevCapsW(UIntPtr uDeviceId, ref MidiInCaps caps, uint cbMidiInCaps);

    [DllImport("winmm.dll")]
    private static extern int midiInOpen(out IntPtr handle, uint uDeviceId, MidiInProc callback, IntPtr instance, uint flags);

    [DllImport("winmm.dll")]
    private static extern int midiInStart(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern int midiInStop(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern int midiInReset(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern int midiInClose(IntPtr handle);

    /// <summary>Guardado num campo: sem isto o coletor de lixo libera o delegate e o Windows chama memória solta.</summary>
    private readonly MidiInProc _proc;

    /// <summary>Número de cada abertura (dwInstance) → quem recebe. Lido pela thread da winmm sem trava.</summary>
    private readonly ConcurrentDictionary<long, Action<int>> _receivers = new();

    /// <summary>Índice com que o aparelho foi aberto → (alça, número da abertura).</summary>
    private readonly ConcurrentDictionary<int, (IntPtr Handle, long Id)> _open = new();

    private long _nextId;

    public WinMidi() => _proc = OnMidi;

    public IReadOnlyList<string> Names()
    {
        var count = (int)midiInGetNumDevs();
        var names = new string[count];
        for (var i = 0; i < count; i++)
        {
            var caps = new MidiInCaps();
            var ok = midiInGetDevCapsW((UIntPtr)(uint)i, ref caps, (uint)Marshal.SizeOf<MidiInCaps>()) == MmSysErrNoError;
            names[i] = ok && !string.IsNullOrWhiteSpace(caps.szPname) ? caps.szPname.Trim() : $"Controladora MIDI {i + 1}";
        }
        return names;
    }

    public bool Open(int index, Action<int> onShort)
    {
        if (_open.ContainsKey(index)) return false;
        var id = Interlocked.Increment(ref _nextId);
        _receivers[id] = onShort;
        if (midiInOpen(out var handle, (uint)index, _proc, (IntPtr)id, CallbackFunction) != MmSysErrNoError)
        {
            // Em uso por outro programa (ou sumiu no meio).
            _receivers.TryRemove(id, out _);
            return false;
        }
        if (midiInStart(handle) != MmSysErrNoError)
        {
            midiInClose(handle);
            _receivers.TryRemove(id, out _);
            return false;
        }
        _open[index] = (handle, id);
        return true;
    }

    public void Close(int index)
    {
        if (!_open.TryRemove(index, out var entry)) return;
        // Para de repassar antes: mensagem atrasada de aparelho fechando não vai para a página.
        _receivers.TryRemove(entry.Id, out _);
        // Aparelho arrancado devolve código de erro em vez de travar ou lançar: cada passo segue mesmo se o
        // anterior falhar, e o erro é ignorado de propósito (não há o que fazer com uma alça de aparelho que sumiu).
        _ = midiInStop(entry.Handle);
        _ = midiInReset(entry.Handle);
        _ = midiInClose(entry.Handle);
    }

    /// <summary>Thread da winmm: nada aqui pode lançar nem chamar outra função midiIn.</summary>
    private void OnMidi(IntPtr hMidiIn, uint wMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2)
    {
        try
        {
            if (wMsg != MimData) return;
            if (_receivers.TryGetValue(dwInstance.ToInt64(), out var receiver)) receiver(unchecked((int)dwParam1.ToInt64()));
        }
        catch
        {
            // Nunca volta exceção para o Windows.
        }
    }
}
