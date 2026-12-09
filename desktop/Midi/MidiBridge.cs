using System.Text.Json;

namespace GoStage.Desktop.Midi;

/// <summary>De onde vêm as mensagens MIDI. No app é a winmm (<see cref="WinMidi"/>); nos testes, uma falsa.</summary>
internal interface IMidiSource
{
    /// <summary>Nomes dos aparelhos de entrada, na ordem dos índices do Windows.</summary>
    IReadOnlyList<string> Names();

    /// <summary>Abre o aparelho do índice; onShort recebe cada mensagem curta (dwParam1) fora da thread da janela.</summary>
    bool Open(int index, Action<int> onShort);

    /// <summary>Fecha o aparelho aberto com aquele índice. Pode lançar: quem chama protege.</summary>
    void Close(int index);
}

/// <summary>A página vista pela ponte MIDI. Na janela, tudo passa pela thread dela.</summary>
internal interface IMidiPage
{
    /// <summary>Roda na thread da janela, sem esperar (BeginInvoke).</summary>
    void Invoke(Action action);

    /// <summary>Manda JSON para a página. Só de dentro de <see cref="Invoke"/>.</summary>
    void Post(string json);
}

/// <summary>
/// Lê as controladoras MIDI e repassa à página (mensagens "stagecue:midi:*", midiBridge.ts). Procura
/// aparelhos a cada 2 s numa thread de fundo, abre os novos e avisa quem conectou, desconectou ou está
/// em uso. Cada mensagem curta vira JSON na hora; a página decide o que ela dispara.
/// </summary>
internal sealed class MidiBridge
{
    /// <summary>Interno, não muda com o nome do app: a página usa exatamente este prefixo.</summary>
    public const string Prefix = "stagecue:midi:";

    private const int ScanMs = 2000;

    /// <summary>Fechar o app espera no máximo isto, no total, por leitura em andamento ou fechamento de aparelho (driver travado).</summary>
    private const int StopWaitMs = 2000;

    private readonly IMidiSource _source;
    private readonly IMidiPage _page;
    private readonly Func<bool> _uiAlive;
    private readonly MidiDeviceList _list = new();
    private readonly object _gate = new();

    /// <summary>Nome mostrado de cada aparelho aberto → índice do Windows com que foi aberto e nome cru (sem " (2)").</summary>
    private readonly Dictionary<string, (int Index, string Raw)> _openIndex = new(StringComparer.Ordinal);

    /// <summary>Nomes crus da leitura anterior, para ver se apareceu mais um aparelho de um nome já aberto.</summary>
    private IReadOnlyList<string> _lastRaw = Array.Empty<string>();

    /// <summary>
    /// A página já disse "hello" e ouve os avisos. Antes disso (abertura do app, recarga) os avisos se perderiam:
    /// não saem, e o "hello" entrega os "busy" que ainda valem. 1 = pronta; lido e escrito com Interlocked
    /// (sem a trava da leitura), para a janela nunca esperar um driver travado.
    /// </summary>
    private int _pageReady;

    /// <summary>Aparelhos em uso agora, publicado pela leitura (trocado inteiro) para o "hello" ler sem trava.</summary>
    private IReadOnlyList<string> _busy = Array.Empty<string>();

    private System.Threading.Timer? _timer;
    private volatile bool _stopped;

    /// <summary>Lista atual para o "hello", trocada inteira (sem trava) para a thread da janela ler.</summary>
    private volatile IReadOnlyList<string> _connected = Array.Empty<string>();

    /// <param name="uiAlive">false com a janela fechando: nada mais vai para a página.</param>
    public MidiBridge(IMidiSource source, IMidiPage page, Func<bool> uiAlive)
    {
        _source = source;
        _page = page;
        _uiAlive = uiAlive;
    }

    /// <summary>Começa a procurar aparelhos: a primeira leitura sai já, as outras a cada 2 s, sem sobrepor.</summary>
    public void Start()
    {
        lock (_gate)
        {
            if (_stopped || _timer is not null) return;
            _timer = new System.Threading.Timer(_ => Tick(), null, 0, Timeout.Infinite);
        }
    }

    /// <summary>
    /// Fecha tudo. Um aparelho que falhar ao fechar não impede os outros. O fechamento roda numa thread de fundo
    /// e a janela espera no máximo <see cref="StopWaitMs"/> no total: um driver travado em midiInReset/midiInClose
    /// não segura o fim do app (a thread é de fundo e morre com o processo).
    /// </summary>
    public void Stop()
    {
        _stopped = true;
        var closer = new Thread(CloseAll) { IsBackground = true, Name = "MidiStop" };
        closer.Start();
        closer.Join(StopWaitMs);
    }

    private void CloseAll()
    {
        // Uma leitura em andamento termina antes; se o driver travar, quem espera desiste.
        if (!Monitor.TryEnter(_gate, StopWaitMs)) return;
        try
        {
            _timer?.Dispose();
            _timer = null;
            foreach (var (index, _) in _openIndex.Values) SafeClose(index);
            _openIndex.Clear();
            _connected = Array.Empty<string>();
        }
        finally
        {
            Monitor.Exit(_gate);
        }
    }

    /// <summary>Mensagem da página (origem já conferida). Chamar na thread da janela.</summary>
    public void HandlePageMessage(string type)
    {
        if (type != Prefix + "hello") return;
        // Página nova (ou recarregada): manda a lista de novo e os aparelhos ainda em uso por outro programa.
        // Sem a trava da leitura: roda na thread da janela, que não pode esperar um driver travado.
        // Marca pronta antes de ler os "busy" (barreira completa); a leitura publica os "busy" antes de olhar se
        // a página está pronta. Assim um aviso nunca se perde; no pior caso sai duas vezes.
        Interlocked.Exchange(ref _pageReady, 1);
        Send(DevicesJson(_connected));
        foreach (var name in Volatile.Read(ref _busy)) Send(NoticeJson(new MidiNotice("busy", name)));
    }

    /// <summary>A página vai ser trocada: os avisos esperam o "hello" da nova.</summary>
    public void PageReloading()
    {
        Interlocked.Exchange(ref _pageReady, 0);
    }

    /// <summary>Uma leitura da lista de aparelhos. O timer chama; os testes chamam direto.</summary>
    internal void Scan()
    {
        lock (_gate)
        {
            if (_stopped) return;
            var raw = _source.Names();
            var display = MidiDeviceList.DisplayNames(raw);
            var current = new Dictionary<string, int>(StringComparer.Ordinal);
            for (var i = 0; i < display.Count; i++) current[display[i]] = i;
            var rawOf = new Dictionary<string, string>(_openIndex.Count, StringComparer.Ordinal);
            foreach (var (name, entry) in _openIndex) rawOf[name] = entry.Raw;

            // O Windows identifica o aparelho só pelo índice, e os índices se deslocam quando um sai. Com nomes
            // repetidos nem o nome diz qual saiu. Então, se um aberto sumiu, mudou de índice, ou chegou ou saiu
            // um de um nome já aberto, fecha todos os abertos e reabre em silêncio os que continuam: cada alça
            // volta a apontar para o aparelho certo.
            var moved = new List<string>();
            if (NeedsReopen(raw, current))
            {
                foreach (var (name, entry) in _openIndex)
                {
                    SafeClose(entry.Index);
                    if (current.ContainsKey(name)) moved.Add(name);
                }
                _openIndex.Clear();
            }

            var before = _list.Connected;
            var scan = _list.Next(display, name => TryOpen(name, current[name], raw[current[name]]));
            foreach (var name in moved)
            {
                if (!TryOpen(name, current[name], raw[current[name]])) _list.Forget(name);
            }
            _lastRaw = raw;

            Interlocked.Exchange(ref _busy, _list.Busy);
            if (Volatile.Read(ref _pageReady) == 1)
            {
                foreach (var notice in scan.Notices)
                {
                    // Aparelho que saiu é avisado pelo nome dele, sem o " (2)": com dois iguais não se sabe qual foi.
                    var shown = notice.Kind == "disconnected" && rawOf.TryGetValue(notice.Name, out var r) ? r : notice.Name;
                    Send(NoticeJson(notice with { Name = shown }));
                }
            }
            var after = _list.Connected;
            _connected = after;
            if (!before.SequenceEqual(after)) Send(DevicesJson(after));
        }
    }

    private void Tick()
    {
        try
        {
            Scan();
        }
        catch
        {
            // Erro inesperado de driver: tenta de novo na próxima volta.
        }
        lock (_gate)
        {
            if (_stopped) return;
            try
            {
                _timer?.Change(ScanMs, Timeout.Infinite);
            }
            catch (ObjectDisposedException)
            {
                // Fechando.
            }
        }
    }

    private bool NeedsReopen(IReadOnlyList<string> raw, Dictionary<string, int> current)
    {
        foreach (var (name, entry) in _openIndex)
        {
            if (!current.TryGetValue(name, out var now) || now != entry.Index) return true;
        }
        var openRaw = new HashSet<string>(_openIndex.Values.Select(e => e.Raw), StringComparer.Ordinal);
        foreach (var name in openRaw)
        {
            // Mudou a quantidade de um nome aberto: o índice pode ser o mesmo e o aparelho, outro.
            if (raw.Count(n => n == name) != _lastRaw.Count(n => n == name)) return true;
        }
        return false;
    }

    private bool TryOpen(string name, int index, string raw)
    {
        bool ok;
        try
        {
            ok = _source.Open(index, OnShort);
        }
        catch
        {
            ok = false;
        }
        if (ok) _openIndex[name] = (index, raw);
        return ok;
    }

    private void SafeClose(int index)
    {
        try
        {
            _source.Close(index);
        }
        catch
        {
            // Aparelho arrancado ou driver confuso: os outros continuam.
        }
    }

    /// <summary>Roda na thread da winmm: nunca lança nem espera a janela.</summary>
    private void OnShort(int dwParam1)
    {
        try
        {
            if (MidiMessage.FromWinmm(dwParam1) is not { } m) return;
            Send(JsonSerializer.Serialize(new { type = Prefix + "message", status = m.Status, data1 = m.Data1, data2 = m.Data2 }));
        }
        catch
        {
            // Nada pode voltar para o Windows.
        }
    }

    private void Send(string json)
    {
        try
        {
            if (!_uiAlive()) return;
            _page.Invoke(() =>
            {
                try
                {
                    _page.Post(json);
                }
                catch
                {
                    // Página trocando: o "hello" da nova pede a lista de novo.
                }
            });
        }
        catch
        {
            // Janela fechando.
        }
    }

    private static string DevicesJson(IReadOnlyList<string> names) =>
        JsonSerializer.Serialize(new { type = Prefix + "devices", names });

    private static string NoticeJson(MidiNotice notice) =>
        JsonSerializer.Serialize(new { type = Prefix + "notice", kind = notice.Kind, name = notice.Name });
}
