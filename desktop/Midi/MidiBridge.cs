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

    /// <summary>Fechar o app espera no máximo isto por uma leitura em andamento (driver travado).</summary>
    private const int StopWaitMs = 2000;

    private readonly IMidiSource _source;
    private readonly IMidiPage _page;
    private readonly Func<bool> _uiAlive;
    private readonly MidiDeviceList _list = new();
    private readonly object _gate = new();

    /// <summary>Nome mostrado de cada aparelho aberto → índice do Windows com que foi aberto.</summary>
    private readonly Dictionary<string, int> _openIndex = new(StringComparer.Ordinal);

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

    /// <summary>Fecha tudo. Um aparelho que falhar ao fechar não impede os outros.</summary>
    public void Stop()
    {
        _stopped = true;
        // Uma leitura em andamento termina antes; se o driver travar, o app fecha mesmo assim.
        if (!Monitor.TryEnter(_gate, StopWaitMs)) return;
        try
        {
            _timer?.Dispose();
            _timer = null;
            foreach (var index in _openIndex.Values) SafeClose(index);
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
        // Página nova (ou recarregada): manda a lista de novo.
        if (type == Prefix + "hello") Send(DevicesJson(_connected));
    }

    /// <summary>Uma leitura da lista de aparelhos. O timer chama; os testes chamam direto.</summary>
    internal void Scan()
    {
        lock (_gate)
        {
            if (_stopped) return;
            var display = MidiDeviceList.DisplayNames(_source.Names());
            var current = new Dictionary<string, int>(StringComparer.Ordinal);
            for (var i = 0; i < display.Count; i++) current[display[i]] = i;

            // Sumiu, ou mudou de índice porque outro antes dele saiu: fecha pelo índice velho. O que só
            // mudou de índice é reaberto no novo, sem aviso (continua conectado para o operador).
            var moved = new List<string>();
            foreach (var (name, index) in _openIndex.ToList())
            {
                if (current.TryGetValue(name, out var now) && now == index) continue;
                SafeClose(index);
                _openIndex.Remove(name);
                if (current.ContainsKey(name)) moved.Add(name);
            }

            var before = _list.Connected;
            var scan = _list.Next(display, name => TryOpen(name, current[name]));
            foreach (var name in moved)
            {
                if (!TryOpen(name, current[name])) _list.Forget(name);
            }

            foreach (var notice in scan.Notices) Send(NoticeJson(notice));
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

    private bool TryOpen(string name, int index)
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
        if (ok) _openIndex[name] = index;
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
