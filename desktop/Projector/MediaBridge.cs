using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace GoStage.Desktop.Projector;

/// <summary>A página vista pelas pontes do telão. Na janela, tudo passa pela thread dela.</summary>
internal interface IProjectorPage
{
    /// <summary>Roda na thread da janela, sem esperar (BeginInvoke).</summary>
    void Invoke(Action action);

    /// <summary>Manda JSON para a página. Só de dentro de <see cref="Invoke"/>.</summary>
    void Post(string json);
}

/// <summary>
/// Vídeos do telão na pasta <c>midia</c> (mensagens "stagecue:projector:import|media-list|cleanup",
/// src/projector/mediaBridge.ts). A cópia roda numa tarefa de fundo e avisa o progresso; a janela nunca
/// espera o disco.
/// </summary>
internal sealed class MediaBridge
{
    public const string ImportType = "stagecue:projector:import";
    public const string ListType = "stagecue:projector:media-list";
    public const string CleanupType = "stagecue:projector:cleanup";

    /// <summary>Vídeo sem linha em nenhum evento só sai depois disto (o Desfazer ainda pode trazê-lo).</summary>
    private static readonly TimeSpan CleanupGrace = TimeSpan.FromMinutes(2);

    private readonly MediaStore _store;
    private readonly IProjectorPage _page;
    private readonly object _gate = new();
    private CancellationTokenSource _imports = new();

    public MediaBridge(MediaStore store, IProjectorPage page)
    {
        _store = store;
        _page = page;
    }

    /// <summary>Mensagem desta ponte?</summary>
    public static bool Handles(string type) => type is ImportType or ListType or CleanupType;

    /// <summary>Caminho do arquivo mandado junto (postMessageWithAdditionalObjects), ou <c>null</c>.</summary>
    public static string? AttachedFilePath(CoreWebView2WebMessageReceivedEventArgs e)
    {
        var objects = e.AdditionalObjects;
        if (objects is null || objects.Count == 0) return null;
        return objects[0] is CoreWebView2File file && !string.IsNullOrEmpty(file.Path) ? file.Path : null;
    }

    /// <summary>
    /// Mensagem da página (origem já conferida), na thread da janela. A tarefa devolvida termina quando
    /// a cópia ou a limpeza acabam (a janela não espera; os testes, sim).
    /// </summary>
    public Task Handle(string type, JsonElement root, string? filePath)
    {
        switch (type)
        {
            case ImportType:
                return Import(root, filePath);
            case ListType:
                Post(new { type = "stagecue:projector:media", files = _store.List() });
                return Task.CompletedTask;
            case CleanupType:
                return Cleanup(root);
            default:
                return Task.CompletedTask;
        }
    }

    /// <summary>A página vai ser trocada: as cópias em andamento param (o vídeo pela metade é apagado).</summary>
    public void PageReloading()
    {
        lock (_gate)
        {
            // Sem Dispose: uma cópia em andamento ainda lê o token cancelado.
            _imports.Cancel();
            _imports = new CancellationTokenSource();
        }
    }

    /// <summary>App fechando: para as cópias.</summary>
    public void CancelAll() => PageReloading();

    private Task Import(JsonElement root, string? filePath)
    {
        var id = Text(root, "id");
        if (id is null || id.Length > 100) return Task.CompletedTask;
        var fileName = Text(root, "fileName");
        if (!MediaStore.IsValidName(fileName))
        {
            Error(id, "Nome de arquivo de vídeo inválido.");
            return Task.CompletedTask;
        }
        if (filePath is null)
        {
            Error(id, "O vídeo não chegou ao GoStage. Tente importar de novo.");
            return Task.CompletedTask;
        }

        CancellationToken ct;
        lock (_gate) ct = _imports.Token;
        var progress = new PageProgress(this, id);
        return Task.Run(async () =>
        {
            try
            {
                var size = await _store.CopyAsync(filePath, fileName!, progress, ct);
                Post(new { type = "stagecue:projector:import-done", id, fileName, size });
            }
            catch (OperationCanceledException)
            {
                // Página trocando ou app fechando: ninguém espera a resposta.
            }
            catch (MediaStoreException e)
            {
                Error(id, e.Message);
            }
            catch (Exception e)
            {
                // Disco, permissão ou arquivo sumido: a página sempre recebe uma resposta.
                Error(id, $"Não foi possível copiar o vídeo: {e.Message}");
            }
        });
    }

    private Task Cleanup(JsonElement root)
    {
        // Sem a lista do que fica, nada é apagado: uma mensagem incompleta nunca esvazia a pasta.
        if (!root.TryGetProperty("keep", out var keepValue) || keepValue.ValueKind != JsonValueKind.Array)
            return Task.CompletedTask;
        var keep = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in keepValue.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String && item.GetString() is { } name) keep.Add(name);
        }
        return Task.Run(() => _store.Cleanup(keep, CleanupGrace));
    }

    private void Error(string id, string message) =>
        Post(new { type = "stagecue:projector:import-error", id, message });

    private void Post(object message)
    {
        var json = JsonSerializer.Serialize(message);
        _page.Invoke(() => _page.Post(json));
    }

    /// <summary>Progresso da cópia, mandado à página.</summary>
    private sealed class PageProgress : IProgress<double>
    {
        private readonly MediaBridge _bridge;
        private readonly string _id;

        public PageProgress(MediaBridge bridge, string id)
        {
            _bridge = bridge;
            _id = id;
        }

        public void Report(double value) =>
            _bridge.Post(new { type = "stagecue:projector:import-progress", id = _id, fraction = value });
    }

    private static string? Text(JsonElement root, string name) =>
        root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
