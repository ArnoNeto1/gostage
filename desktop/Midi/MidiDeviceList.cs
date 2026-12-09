namespace GoStage.Desktop.Midi;

/// <summary>Aviso para a página: kind é "busy", "connected" ou "disconnected".</summary>
internal readonly record struct MidiNotice(string Kind, string Name);

/// <summary>Resultado de uma leitura: o que abriu, o que sumiu (já estava aberto) e os avisos.</summary>
internal sealed record MidiScan(IReadOnlyList<string> Opened, IReadOnlyList<string> Closed, IReadOnlyList<MidiNotice> Notices);

/// <summary>
/// Política pura da lista de controladoras, sem winmm: a cada leitura compara os nomes presentes com os
/// abertos, tenta abrir os novos e decide os avisos. "busy" sai uma vez por aparelho enquanto ele
/// falhar; "connected" sai ao abrir, menos na primeira leitura (abertura do app); "disconnected" sai
/// quando um aparelho aberto some.
/// </summary>
internal sealed class MidiDeviceList
{
    private readonly HashSet<string> _open = new(StringComparer.Ordinal);
    private readonly HashSet<string> _warnedBusy = new(StringComparer.Ordinal);
    /// <summary>Nomes da última leitura: só dão a ordem do <see cref="Connected"/>.</summary>
    private IReadOnlyList<string> _order = Array.Empty<string>();
    private bool _first = true;

    /// <summary>Aparelhos abertos agora, na ordem do Windows.</summary>
    public IReadOnlyList<string> Connected { get; private set; } = Array.Empty<string>();

    /// <summary>Aparelhos que falharam ao abrir e continuam presentes (já avisados uma vez).</summary>
    public IReadOnlyList<string> Busy => _order.Where(_warnedBusy.Contains).ToArray();

    /// <summary>Nomes repetidos ganham " (2)", " (3)"... na ordem: dois aparelhos iguais contam pelo índice.</summary>
    public static IReadOnlyList<string> DisplayNames(IReadOnlyList<string> raw)
    {
        var seen = new Dictionary<string, int>(StringComparer.Ordinal);
        var result = new string[raw.Count];
        for (var i = 0; i < raw.Count; i++)
        {
            var count = seen.TryGetValue(raw[i], out var c) ? c + 1 : 1;
            seen[raw[i]] = count;
            result[i] = count == 1 ? raw[i] : $"{raw[i]} ({count})";
        }
        return result;
    }

    /// <param name="present">Nomes já passados por <see cref="DisplayNames"/>.</param>
    /// <param name="tryOpen">Tenta abrir o aparelho daquele nome; false se falhou (em uso por outro programa).</param>
    public MidiScan Next(IReadOnlyList<string> present, Func<string, bool> tryOpen)
    {
        var opened = new List<string>();
        var closed = new List<string>();
        var notices = new List<MidiNotice>();
        var now = new HashSet<string>(present, StringComparer.Ordinal);

        foreach (var name in _open.Where(n => !now.Contains(n)).ToList())
        {
            _open.Remove(name);
            closed.Add(name);
            notices.Add(new MidiNotice("disconnected", name));
        }
        // Em uso e depois tirado: se voltar e falhar de novo, avisa de novo.
        _warnedBusy.RemoveWhere(n => !now.Contains(n));

        foreach (var name in present)
        {
            if (_open.Contains(name)) continue;
            if (tryOpen(name))
            {
                _open.Add(name);
                opened.Add(name);
                _warnedBusy.Remove(name);
                if (!_first) notices.Add(new MidiNotice("connected", name));
            }
            else if (_warnedBusy.Add(name))
            {
                notices.Add(new MidiNotice("busy", name));
            }
        }

        _first = false;
        _order = present;
        Refresh();
        return new MidiScan(opened, closed, notices);
    }

    /// <summary>Aparelho que deixou de funcionar sem sumir: a próxima leitura tenta abrir de novo.</summary>
    public void Forget(string name)
    {
        if (_open.Remove(name)) Refresh();
    }

    private void Refresh() => Connected = _order.Where(_open.Contains).ToArray();
}
