namespace GoStage.Desktop.Midi;

/// <summary>Mensagem MIDI curta já separada: status (com o canal no nibble baixo) e dois bytes de dados.</summary>
internal readonly record struct MidiShort(byte Status, byte Data1, byte Data2);

/// <summary>Decodifica o dwParam1 do winmm (byte baixo = status, depois data1 e data2).</summary>
internal static class MidiMessage
{
    /// <summary>Só note-off (0x8n), note-on (0x9n) e CC (0xBn); o resto (sistema, clock, SysEx, pitch bend...) dá null.</summary>
    public static MidiShort? FromWinmm(int dwParam1)
    {
        var status = (byte)(dwParam1 & 0xFF);
        if (status < 0x80 || status >= 0xF0) return null;
        var tipo = status & 0xF0;
        if (tipo != 0x80 && tipo != 0x90 && tipo != 0xB0) return null;
        return new MidiShort(status, (byte)((dwParam1 >> 8) & 0xFF), (byte)((dwParam1 >> 16) & 0xFF));
    }
}
