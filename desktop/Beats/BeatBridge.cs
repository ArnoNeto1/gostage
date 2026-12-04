using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.Web.WebView2.Core;
using GoStage.Desktop.Separation;

namespace GoStage.Desktop.Beats;

/// <summary>
/// Análise das batidas pedida pela página para a "Troca inteligente" (mensagens "stagecue:beats:*"). Os
/// trechos do espectrograma vão e as chances de batida e de tempo forte voltam num buffer compartilhado
/// (CoreWebView2SharedBuffer, com o formato de <see cref="BeatBuffer"/>). O modelo roda numa thread de
/// fundo; tudo o que toca no WebView2 fica na thread da janela. Um pedido por vez, nenhum enquanto a
/// separação de voz estiver ocupada, e tudo o que chega da página é conferido (id, tamanhos, estado).
/// </summary>
internal sealed class BeatBridge
{
    /// <summary>Interno, não muda com o nome do app: a página (beatProtocol.ts) usa exatamente este prefixo.</summary>
    public const string Prefix = "stagecue:beats:";

    /// <summary>Mais trechos que isto a página não pede (beatProtocol.ts): 20 min de áudio dão 41.</summary>
    public const int MaxChunks = 64;

    private const int MaxIdLength = 64;

    private const string BusyMessage = "Outra análise ou separação em andamento.";

    private readonly Control _ui;
    private readonly Func<CoreWebView2?> _core;
    private readonly Func<bool> _separationBusy;
    private Job? _job;

    /// <param name="ui">Janela: as respostas voltam para a thread dela.</param>
    /// <param name="core">WebView2 atual (pode ser recriado se o motor cair).</param>
    /// <param name="separationBusy">A separação de voz está ocupada: nenhuma análise começa enquanto isso.</param>
    public BeatBridge(Control ui, Func<CoreWebView2?> core, Func<bool> separationBusy)
    {
        _ui = ui;
        _core = core;
        _separationBusy = separationBusy;
    }

    /// <summary>Há análise em andamento (esperando os trechos da página, analisando ou parando).</summary>
    public bool Busy => _job is not null;

    private static string ModelPath => Path.Combine(AppContext.BaseDirectory, "ia", BeatModel.FileName);

    /// <summary>Mensagem da página (já conferida a origem). Chamar na thread da janela.</summary>
    public void Handle(CoreWebView2 core, JsonElement root, string type)
    {
        var id = ReadId(root);
        if (id is null) return; // sem id válido não há a quem responder
        switch (type)
        {
            case Prefix + "start":
                Start(core, root, id);
                break;
            case Prefix + "input-ready":
                Run(core, id);
                break;
            case Prefix + "cancel":
                Cancel(core, id);
                break;
        }
    }

    /// <summary>Página recarregada, motor reiniciado ou janela fechando: a análise para.</summary>
    public void CancelAll()
    {
        var job = _job;
        if (job is null) return;
        if (job.Worker is null)
        {
            Release(job);
            return;
        }
        job.Cancel.Cancel(); // a thread para entre um trecho e outro (ou no meio do modelo)
    }

    /// <summary>Espera a thread da análise parar (fechando o app), no máximo <paramref name="timeout"/>.</summary>
    public void WaitForStop(TimeSpan timeout) => _job?.Worker?.Join(timeout);

    /// <summary>Confere o pedido e o modelo, cria o buffer compartilhado e o entrega à página.</summary>
    private void Start(CoreWebView2 core, JsonElement root, string id)
    {
        // Um pedido por vez (o anterior, mesmo cancelado, pode ainda estar parando) e nunca junto da separação.
        // Recusa passageira: vai com "busy" para a página esperar e pedir de novo.
        if (_job is not null || _separationBusy())
        {
            PostBusy(core, id);
            return;
        }
        if (!TryReadLong(root, "chunks", out var chunks) || chunks < 1 || chunks > MaxChunks
            || !TryReadLong(root, "frames", out var frames) || frames != BeatModel.Frames
            || !TryReadLong(root, "bins", out var bins) || bins != BeatModel.Bins)
        {
            PostError(core, id, "Pedido de análise das batidas inválido.");
            return;
        }
        if (ModelProblem() is { } problem)
        {
            PostError(core, id, problem, fatal: true);
            return;
        }
        CoreWebView2SharedBuffer buffer;
        try
        {
            buffer = core.Environment.CreateSharedBuffer(BeatBuffer.Bytes((int)chunks));
        }
        catch (Exception)
        {
            PostError(core, id, "Memória insuficiente para analisar as batidas. Feche outros programas e tente de novo.");
            return;
        }
        var job = new Job(id, (int)chunks, buffer);
        _job = job;
        try
        {
            var data = JsonSerializer.Serialize(new { type = Prefix + "buffer", id, chunks = job.Chunks });
            core.PostSharedBufferToScript(buffer, CoreWebView2SharedBufferAccess.ReadWrite, data);
        }
        catch (Exception)
        {
            Release(job);
            PostError(core, id, "Não foi possível passar os trechos para a análise das batidas.");
        }
    }

    private void Run(CoreWebView2 core, string id)
    {
        var job = _job;
        if (job is null || job.Id != id || job.Worker is not null) return;
        IntPtr address;
        ulong size;
        try
        {
            address = job.Buffer.Buffer;
            size = job.Buffer.Size;
        }
        catch (Exception)
        {
            Release(job);
            PostError(core, id, "Os trechos da análise das batidas não estão mais disponíveis.");
            return;
        }
        job.Worker = new Thread(() => Work(job, address, size))
        {
            IsBackground = true,
            Name = "GoStage: análise das batidas",
            Priority = ThreadPriority.BelowNormal,
        };
        job.Worker.Start();
    }

    private void Cancel(CoreWebView2 core, string id)
    {
        var job = _job;
        if (job is null || job.Id != id) return;
        if (job.Worker is not null)
        {
            job.Cancel.Cancel(); // a thread avisa a página quando parar
            return;
        }
        Release(job);
        Post(core, new { type = Prefix + "canceled", id });
    }

    /// <summary>Thread de fundo: carrega o modelo, roda os trechos e avisa a janela do resultado.</summary>
    private void Work(Job job, IntPtr address, ulong size)
    {
        Failure? failure = null;
        var canceled = false;
        // O processo todo abaixo do normal enquanto analisa (as threads do ONNX Runtime também), como na separação.
        var priority = SystemResources.LowerProcessPriority();
        try
        {
            var buffer = new BeatBuffer(address, size, job.Chunks);
            job.Cancel.Token.ThrowIfCancellationRequested();
            using var model = new BeatModel(ModelPath, BeatModel.Threads());
            model.Run(buffer, (done, total) => OnUi(() => Progress(job, done, total)), job.Cancel.Token);
        }
        catch (OperationCanceledException)
        {
            canceled = true;
        }
        catch (Exception ex)
        {
            failure = Describe(ex);
        }
        finally
        {
            SystemResources.RestoreProcessPriority(priority); // sucesso, erro ou cancelamento
        }
        OnUi(() => Complete(job, canceled, failure));
    }

    private void Progress(Job job, int done, int total)
    {
        if (_job != job || job.Cancel.IsCancellationRequested || Core() is not { } core) return;
        Post(core, new { type = Prefix + "progress", id = job.Id, done, total });
    }

    private void Complete(Job job, bool canceled, Failure? failure)
    {
        if (_job != job) return;
        // Cancelado no fim (depois do último trecho) também conta como cancelado: a página já desistiu.
        canceled |= job.Cancel.IsCancellationRequested;
        Release(job);
        if (Core() is not { } core) return;
        if (canceled) Post(core, new { type = Prefix + "canceled", id = job.Id });
        else if (failure is not null) PostError(core, job.Id, failure.Message, failure.Fatal);
        else Post(core, new { type = Prefix + "done", id = job.Id, chunks = job.Chunks });
    }

    /// <summary>Solta a parte do app no buffer (a página solta a dela com releaseBuffer).</summary>
    private void Release(Job job)
    {
        if (_job == job) _job = null;
        try
        {
            job.Buffer.Dispose();
        }
        catch (Exception)
        {
            // Motor do WebView2 já fechado: nada a soltar.
        }
        job.Cancel.Dispose();
    }

    /// <summary>Modelo ausente ou com o tamanho errado: a frase para a página (erro fatal); <c>null</c> = ok.</summary>
    private static string? ModelProblem()
    {
        try
        {
            var file = new FileInfo(ModelPath);
            if (!file.Exists) return "O modelo de batidas não está instalado (pasta ia do GoStage). Reinstale o GoStage.";
            return file.Length == BeatModel.FileBytes ? null : "O modelo de batidas está danificado. Reinstale o GoStage.";
        }
        catch (Exception)
        {
            return "Não foi possível ler o modelo de batidas. Reinstale o GoStage.";
        }
    }

    /// <summary>
    /// Frase do erro para a página. Fatal (não adianta tentar de novo nesta sessão): modelo ausente ou
    /// danificado, ou motor de IA que não carrega.
    /// </summary>
    private static Failure Describe(Exception ex) => ex switch
    {
        FileNotFoundException => new("O modelo de batidas não foi encontrado. Reinstale o GoStage.", true),
        InvalidDataException => new("O modelo de batidas está danificado. Reinstale o GoStage.", true),
        DllNotFoundException or EntryPointNotFoundException or TypeInitializationException or BadImageFormatException =>
            new("Não foi possível carregar o motor de IA (ONNX Runtime). Reinstale o GoStage.", true),
        OutOfMemoryException => new("Memória insuficiente para analisar as batidas. Feche outros programas e tente de novo.", false),
        OnnxRuntimeException => new($"O motor de IA falhou: {Shorten(ex.Message)}", false),
        _ => new($"A análise das batidas falhou: {Shorten(ex.Message)}", false),
    };

    private static string Shorten(string text) => text.Length <= 200 ? text : text[..200] + "…";

    private CoreWebView2? Core()
    {
        try
        {
            return _ui.IsDisposed ? null : _core();
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>Da thread de fundo para a da janela (janela fechando: o aviso se perde, sem problema).</summary>
    private void OnUi(Action action)
    {
        try
        {
            if (!_ui.IsDisposed) _ui.BeginInvoke(action);
        }
        catch (InvalidOperationException)
        {
            // Janela sem handle (fechando).
        }
    }

    private static void PostError(CoreWebView2 core, string id, string message, bool fatal = false)
    {
        if (fatal) Post(core, new { type = Prefix + "error", id, message, fatal = true });
        else Post(core, new { type = Prefix + "error", id, message });
    }

    /// <summary>Recusa passageira (outra análise rodando ou parando, ou a separação ocupada): a página tenta de novo depois.</summary>
    private static void PostBusy(CoreWebView2 core, string id) =>
        Post(core, new { type = Prefix + "error", id, message = BusyMessage, busy = true });

    private static void Post(CoreWebView2 core, object message)
    {
        try
        {
            core.PostWebMessageAsJson(JsonSerializer.Serialize(message));
        }
        catch (Exception)
        {
            // Página fechando ou recarregando: ela não espera mais a resposta.
        }
    }

    /// <summary>Id da página: 1 a 64 caracteres, só letras, números, "-" e "_".</summary>
    private static string? ReadId(JsonElement root)
    {
        if (!root.TryGetProperty("id", out var value) || value.ValueKind != JsonValueKind.String) return null;
        var id = value.GetString();
        if (string.IsNullOrEmpty(id) || id.Length > MaxIdLength) return null;
        foreach (var c in id)
        {
            if (!(char.IsAsciiLetterOrDigit(c) || c is '-' or '_')) return null;
        }
        return id;
    }

    private static bool TryReadLong(JsonElement root, string name, out long value)
    {
        value = 0;
        return root.TryGetProperty(name, out var element) && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt64(out value);
    }

    /// <summary>Erro de uma análise: a frase e se é fatal.</summary>
    private sealed record Failure(string Message, bool Fatal);

    private sealed class Job
    {
        public Job(string id, int chunks, CoreWebView2SharedBuffer buffer)
        {
            Id = id;
            Chunks = chunks;
            Buffer = buffer;
        }

        public string Id { get; }
        public int Chunks { get; }
        public CoreWebView2SharedBuffer Buffer { get; }
        public CancellationTokenSource Cancel { get; } = new();
        /// <summary>Thread da análise; <c>null</c> enquanto espera os trechos da página.</summary>
        public Thread? Worker { get; set; }
    }
}
