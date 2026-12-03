using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.Web.WebView2.Core;

namespace StageCue.Desktop.Separation;

/// <summary>
/// Separação de voz pedida pela página (mensagens "stagecue:separate:*"). O áudio vai e volta num
/// buffer compartilhado (CoreWebView2SharedBuffer) com 4 planos de float32 a 44,1 kHz: a página grava
/// a mistura nos planos 0–1 e lê o instrumental (0–1) e a voz (2–3). As contas rodam numa thread de
/// fundo; tudo o que toca no WebView2 fica na thread da janela. Uma separação por vez, e tudo o que
/// chega da página é conferido (id, tamanhos, estado).
/// </summary>
internal sealed class SeparationBridge
{
    public const string Prefix = "stagecue:separate:";

    /// <summary>Limite da página (15 min) com folga de 1 s para o arredondamento da decodificação.</summary>
    public const long MaxFrames = (15L * 60 + 1) * StemSeparator.SampleRate;

    private const int MaxIdLength = 64;

    private readonly Control _ui;
    private readonly Func<CoreWebView2?> _core;
    private Job? _job;

    /// <param name="ui">Janela: as respostas voltam para a thread dela.</param>
    /// <param name="core">WebView2 atual (pode ser recriado se o motor cair).</param>
    public SeparationBridge(Control ui, Func<CoreWebView2?> core)
    {
        _ui = ui;
        _core = core;
    }

    /// <summary>Há separação em andamento (esperando o áudio da página ou separando).</summary>
    public bool Busy => _job is not null;

    private static string ModelPath =>
        Path.Combine(AppContext.BaseDirectory, "ia", SeparationModel.InstHq4.FileName);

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

    /// <summary>Página recarregada, motor reiniciado ou janela fechando: a separação para.</summary>
    public void CancelAll()
    {
        var job = _job;
        if (job is null) return;
        if (job.Worker is null)
        {
            Release(job);
            return;
        }
        job.Cancel.Cancel();
    }

    /// <summary>Espera a thread da separação parar (fechando o app), no máximo <paramref name="timeout"/>.</summary>
    public void WaitForStop(TimeSpan timeout) => _job?.Worker?.Join(timeout);

    private void Start(CoreWebView2 core, JsonElement root, string id)
    {
        if (_job is not null)
        {
            PostError(core, id, "Já há uma separação em andamento.");
            return;
        }
        if (!TryReadLong(root, "frames", out var frames) || frames < 1 || frames > MaxFrames
            || !TryReadLong(root, "sampleRate", out var rate) || rate != StemSeparator.SampleRate
            || !TryReadLong(root, "channels", out var channels) || channels != 2)
        {
            PostError(core, id, "Pedido de separação inválido.");
            return;
        }
        if (!File.Exists(ModelPath))
        {
            PostError(core, id, "O modelo da separação não está instalado (pasta ia do StageCue). Reinstale o StageCue.");
            return;
        }
        CoreWebView2SharedBuffer buffer;
        try
        {
            buffer = core.Environment.CreateSharedBuffer((ulong)frames * UnmanagedPlanarAudio.Planes * sizeof(float));
        }
        catch (Exception)
        {
            PostError(core, id, "Memória insuficiente para separar esta faixa. Feche outros programas e tente de novo.");
            return;
        }
        var job = new Job(id, frames, buffer);
        _job = job;
        try
        {
            var data = JsonSerializer.Serialize(new { type = Prefix + "buffer", id, frames });
            core.PostSharedBufferToScript(buffer, CoreWebView2SharedBufferAccess.ReadWrite, data);
        }
        catch (Exception)
        {
            Release(job);
            PostError(core, id, "Não foi possível passar o áudio para a separação.");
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
            PostError(core, id, "O áudio da separação não está mais disponível.");
            return;
        }
        job.Worker = new Thread(() => Work(job, address, size))
        {
            IsBackground = true,
            Name = "StageCue: separação de voz",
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

    /// <summary>Thread de fundo: carrega o modelo, separa e avisa a janela do resultado.</summary>
    private void Work(Job job, IntPtr address, ulong size)
    {
        string? error = null;
        var canceled = false;
        try
        {
            var audio = new UnmanagedPlanarAudio(address, size, job.Frames);
            job.Cancel.Token.ThrowIfCancellationRequested();
            using var separator = new StemSeparator(ModelPath, SeparationModel.InstHq4, CpuInfo.SeparationThreads());
            separator.Separate(audio, (done, total) => OnUi(() => Progress(job, done, total)), job.Cancel.Token);
        }
        catch (OperationCanceledException)
        {
            canceled = true;
        }
        catch (Exception ex)
        {
            error = Describe(ex);
        }
        OnUi(() => Complete(job, canceled, error));
    }

    private void Progress(Job job, int done, int total)
    {
        if (_job != job || job.Cancel.IsCancellationRequested || Core() is not { } core) return;
        Post(core, new { type = Prefix + "progress", id = job.Id, done, total });
    }

    private void Complete(Job job, bool canceled, string? error)
    {
        if (_job != job) return;
        // Cancelado no fim (depois do último trecho) também conta como cancelado: a página já desistiu.
        canceled |= job.Cancel.IsCancellationRequested;
        Release(job);
        if (Core() is not { } core) return;
        if (error is not null && !canceled) PostError(core, job.Id, error);
        else if (canceled) Post(core, new { type = Prefix + "canceled", id = job.Id });
        else Post(core, new { type = Prefix + "done", id = job.Id, frames = job.Frames });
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

    private static string Describe(Exception ex) => ex switch
    {
        FileNotFoundException => "O modelo da separação não foi encontrado. Reinstale o StageCue.",
        InvalidDataException => "O modelo da separação está danificado. Reinstale o StageCue.",
        DllNotFoundException or TypeInitializationException or BadImageFormatException =>
            "Não foi possível carregar o motor de IA (ONNX Runtime). Reinstale o StageCue.",
        OutOfMemoryException => "Memória insuficiente para separar esta faixa. Feche outros programas e tente de novo.",
        OnnxRuntimeException => $"O motor de IA falhou: {Shorten(ex.Message)}",
        _ => $"A separação falhou: {Shorten(ex.Message)}",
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

    private static void PostError(CoreWebView2 core, string id, string message) =>
        Post(core, new { type = Prefix + "error", id, message });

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

    private sealed class Job
    {
        public Job(string id, long frames, CoreWebView2SharedBuffer buffer)
        {
            Id = id;
            Frames = frames;
            Buffer = buffer;
        }

        public string Id { get; }
        public long Frames { get; }
        public CoreWebView2SharedBuffer Buffer { get; }
        public CancellationTokenSource Cancel { get; } = new();
        /// <summary>Thread da separação; <c>null</c> enquanto espera o áudio da página.</summary>
        public Thread? Worker { get; set; }
    }
}
